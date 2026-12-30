/**
 * OpenCode Go 增强渠道的模型目录服务。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/llm/catalog.ts 与 directory.ts（MIT）。
 * 职责：拉取 {baseUrl}/models、解析模型元数据与价格、按 URL 缓存并做代际校验。
 * 目录只服务 opencode-go-pool 渠道；其他渠道继续使用静态 builtin/personal 配置。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAppConfigDir } from "../paths.js";
import { withOpencodeGoProxyFetch } from "./opencodeGoProxyFetch.js";

export interface OpencodeGoCatalogPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

export interface OpencodeGoCatalogModel {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly deprecated?: boolean;
  readonly releaseDate?: string;
  readonly inputModalities?: readonly string[];
  readonly price?: OpencodeGoCatalogPrice;
  /** 价格全为 0（或缓存写全为 0 且读写为 0）时标记免费。 */
  readonly free: boolean;
  /** Go 月额度折算依据（目录端点字段）。 */
  readonly goMonthlyUsage?: number;
}

export interface OpencodeGoCatalogSnapshot {
  readonly models: readonly OpencodeGoCatalogModel[];
  /** 本次结果是否来自在线刷新（false 表示缓存/失败保留）。 */
  readonly live: boolean;
  readonly fetchedAt: string;
  readonly error?: string;
}

export interface OpencodeGoConnectionProbeInput {
  readonly baseUrl: string;
  readonly proxyUrl?: string | null;
}

export interface OpencodeGoConnectionProbeResult {
  readonly ok: boolean;
  readonly latencyMs: number;
  readonly modelCount?: number;
  readonly status?: number;
  readonly error?: string;
}

export interface OpencodeGoCatalogService {
  getCatalog(input: {
    readonly providerId: string;
    readonly baseUrl: string;
    readonly force?: boolean;
    /** 目录缓存时长（分钟，1–10080），缺省 60。 */
    readonly refreshMinutes?: number;
    /** 渠道级代理；缺省沿用调用方/全局网络策略。 */
    readonly proxyUrl?: string | null;
  }): Promise<OpencodeGoCatalogSnapshot>;
}

interface CatalogCacheFile {
  readonly version: 1;
  readonly sourceUrl: string;
  readonly models: readonly OpencodeGoCatalogModel[];
  readonly fetchedAtMs: number;
}

interface CatalogState {
  snapshot?: OpencodeGoCatalogSnapshot;
  freshUntil: number;
  retryAfter: number;
  pending?: Promise<OpencodeGoCatalogSnapshot>;
  pendingProxyUrl?: string;
  generation: number;
}

const DEFAULT_REFRESH_MINUTES = 60;
const FAILURE_RETRY_MS = 15_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;

function resolveFreshMs(refreshMinutes: number | undefined): number {
  if (refreshMinutes === undefined || !Number.isFinite(refreshMinutes) || refreshMinutes <= 0) {
    return DEFAULT_REFRESH_MINUTES * 60_000;
  }
  return Math.max(1, Math.min(10_080, Math.floor(refreshMinutes))) * 60_000;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function rate(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function parseInputModalities(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const declared = new Set(
    value
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim().toLowerCase())
      .map((item) =>
        item.startsWith("image/")
          ? "image"
          : item.startsWith("audio/")
            ? "audio"
            : item.startsWith("video/")
              ? "video"
              : item === "application/pdf"
                ? "pdf"
                : item.startsWith("text/") || item === "text"
                  ? "text"
                  : item,
      ),
  );
  const ordered = ["text", "image", "audio", "video", "pdf"].filter((modality) =>
    declared.has(modality),
  );
  return ordered.length > 0 ? ordered : undefined;
}

/** cache.write 可能是数字或 TTL→价格映射；映射取最短 TTL 档（保守估计）。 */
function cacheWriteRate(value: unknown): number | undefined {
  const flat = rate(value);
  if (flat !== undefined) return flat;
  const map = record(value);
  const entries = Object.entries(map);
  let best: { seconds: number; rate: number } | undefined;
  const unit: Record<string, number> = { s: 1, m: 60, h: 3_600, d: 86_400 };
  for (const [key, raw] of entries) {
    const match = /^(\d+)([smhd])$/.exec(key);
    const value = rate(raw);
    if (!match || value === undefined) continue;
    const seconds = Number(match[1]) * (unit[match[2]!] ?? 0);
    if (best === undefined || seconds < best.seconds) best = { seconds, rate: value };
  }
  return best?.rate;
}

function parseCatalogPrice(value: unknown): OpencodeGoCatalogPrice | undefined {
  const cost = record(record(value).text);
  const input = record(cost.input);
  const output = record(cost.output);
  const inputPrice = rate(input.price);
  const outputPrice = rate(output.price);
  if (inputPrice === undefined || outputPrice === undefined) return undefined;
  const cache = record(input.cache);
  const cacheRead = rate(cache.read);
  const cacheWrite = cacheWriteRate(cache.write);
  return {
    input: inputPrice,
    output: outputPrice,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  };
}

function isFreePrice(price: OpencodeGoCatalogPrice): boolean {
  return [price.input, price.output, price.cacheRead ?? 0, price.cacheWrite ?? 0].every(
    (rate) => rate === 0,
  );
}

/**
 * 解析 `/models` 响应为模型目录。只接受 type=chat 且有有效 id 的行；
 * 单行解析失败跳过而不整体失败（目录端点偶尔混入草稿条目）。
 */
export function parseOpencodeGoCatalog(body: unknown): OpencodeGoCatalogModel[] {
  const data = record(body).data;
  if (!Array.isArray(data)) throw new Error("模型目录缺少 data 数组");
  const models: OpencodeGoCatalogModel[] = [];
  const seen = new Set<string>();
  for (const entry of data) {
    const row = record(entry);
    if (row.type !== "chat") continue;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const limit = record(row.limit);
    const price = parseCatalogPrice(row.cost);
    const goMonthlyUsage = positiveInteger(record(record(row.go).monthly_usage).go);
    models.push({
      id,
      ...(typeof row.name === "string" && row.name.trim() ? { name: row.name.trim() } : {}),
      ...(positiveInteger(limit.context) === undefined
        ? {}
        : { contextWindow: positiveInteger(limit.context) }),
      ...(positiveInteger(limit.output) === undefined
        ? {}
        : { maxTokens: positiveInteger(limit.output) }),
      ...(row.status === "deprecated" || row.deprecated === true ? { deprecated: true } : {}),
      ...(typeof row.release_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.release_date)
        ? { releaseDate: row.release_date }
        : {}),
      ...(parseInputModalities(record(row.modalities).input) === undefined
        ? {}
        : {
            inputModalities: parseInputModalities(record(row.modalities).input),
          }),
      ...(price === undefined ? {} : { price }),
      free: price === undefined ? false : isFreePrice(price),
      ...(goMonthlyUsage === undefined ? {} : { goMonthlyUsage }),
    });
  }
  return models;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  if (!trimmed) throw new Error("缺少模型目录 Base URL");
  return trimmed;
}

function defaultCacheFilePath(): string {
  return join(getAppConfigDir(), "opencode-go-catalog.json");
}

async function readCache(path: string, sourceUrl: string): Promise<CatalogCacheFile | undefined> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as Partial<CatalogCacheFile> | null;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.sourceUrl !== sourceUrl ||
      !Array.isArray(parsed.models) ||
      typeof parsed.fetchedAtMs !== "number"
    ) {
      return undefined;
    }
    return parsed as CatalogCacheFile;
  } catch {
    return undefined;
  }
}

async function writeCache(path: string, file: CatalogCacheFile): Promise<void> {
  try {
    await mkdir(join(path, ".."), { recursive: true });
    // 先写临时文件再原子替换，避免并发读取拿到半截 JSON。
    const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmpPath, JSON.stringify(file), "utf8");
    await rename(tmpPath, path);
  } catch {
    // 缓存写入失败不影响查询结果。
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("模型目录响应超过 1 MiB 限制");
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("模型目录响应超过 1 MiB 限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export function createOpencodeGoCatalogService(
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly now?: () => number;
    /** 覆盖缓存文件路径，主要供测试注入。 */
    readonly cacheFilePath?: string;
  } = {},
): OpencodeGoCatalogService {
  const now = options.now ?? Date.now;
  const cachePath = options.cacheFilePath ?? defaultCacheFilePath();
  const states = new Map<string, CatalogState>();

  async function fetchCatalog(
    state: CatalogState,
    sourceUrl: string,
    signal: AbortSignal,
    refreshMinutes: number | undefined,
    proxyUrl: string | null | undefined,
  ): Promise<OpencodeGoCatalogSnapshot> {
    const generation = ++state.generation;
    try {
      const snapshot = await withOpencodeGoProxyFetch(
        proxyUrl,
        async (effectiveFetch) => {
          const response = await effectiveFetch(`${sourceUrl}/models`, {
            method: "GET",
            headers: { accept: "application/json", "accept-encoding": "gzip" },
            redirect: "error",
            signal,
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const text = await readBoundedResponseText(response, MAX_BYTES);
          const models = parseOpencodeGoCatalog(JSON.parse(text) as unknown);
          if (generation !== state.generation) throw new Error("模型目录请求已被更新的刷新取代");
          const fetchedAtMs = now();
          const next: OpencodeGoCatalogSnapshot = {
            models,
            live: true,
            fetchedAt: new Date(fetchedAtMs).toISOString(),
          };
          state.snapshot = next;
          state.freshUntil = fetchedAtMs + resolveFreshMs(refreshMinutes);
          state.retryAfter = 0;
          await writeCache(cachePath, {
            version: 1,
            sourceUrl,
            models,
            fetchedAtMs,
          });
          return next;
        },
        options.fetchImpl,
      );
      return snapshot;
    } catch (error) {
      if (state.snapshot && generation === state.generation) {
        state.retryAfter = now() + FAILURE_RETRY_MS;
        return {
          ...state.snapshot,
          live: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      throw error;
    }
  }

  return {
    async getCatalog(input) {
      const sourceUrl = normalizeBaseUrl(input.baseUrl);
      const key = `${input.providerId}\u0000${sourceUrl}`;
      let state = states.get(key);
      if (state === undefined) {
        state = { freshUntil: 0, retryAfter: 0, generation: 0 };
        states.set(key, state);
      }
      const current = now();
      if (
        !input.force &&
        state.snapshot &&
        (state.freshUntil > current || state.retryAfter > current)
      ) {
        return state.snapshot;
      }
      if (state.snapshot === undefined) {
        const cached = await readCache(cachePath, sourceUrl);
        if (cached !== undefined) {
          const freshUntil = cached.fetchedAtMs + resolveFreshMs(input.refreshMinutes);
          state.snapshot = {
            models: cached.models,
            live: false,
            fetchedAt: new Date(cached.fetchedAtMs).toISOString(),
          };
          state.freshUntil = freshUntil;
          // 仅在磁盘缓存仍处于新鲜期且未强制刷新时直接返回；过期缓存允许继续触发在线刷新。
          if (!input.force && freshUntil > current) {
            return state.snapshot;
          }
        }
      }
      // 代理配置变化或强制刷新时不能复用不同的在飞请求。
      const normalizedProxy = input.proxyUrl?.trim() ?? "";
      if (state.pending !== undefined && !input.force && state.pendingProxyUrl === normalizedProxy) {
        return state.pending;
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      const pending = fetchCatalog(
        state,
        sourceUrl,
        controller.signal,
        input.refreshMinutes,
        input.proxyUrl,
      ).finally(() => {
        clearTimeout(timer);
        if (state.pending === pending) {
          state.pending = undefined;
          state.pendingProxyUrl = undefined;
        }
      });
      state.pending = pending;
      state.pendingProxyUrl = normalizedProxy;
      return pending;
    },
  };
}

/** 探测 Go 网关连通性（只 GET /models，不发送 API Key）。 */
export async function probeOpencodeGoGateway(
  input: OpencodeGoConnectionProbeInput,
  options: {
    readonly fetchImpl?: typeof fetch;
    readonly now?: () => number;
  } = {},
): Promise<OpencodeGoConnectionProbeResult> {
  const now = options.now ?? Date.now;
  const started = now();
  let sourceUrl: string;
  try {
    sourceUrl = normalizeBaseUrl(input.baseUrl);
    if (!sourceUrl) throw new Error("缺少网关地址");
  } catch (error) {
    return {
      ok: false,
      latencyMs: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  try {
    const runProbe = async (fetchImpl: typeof fetch): Promise<OpencodeGoConnectionProbeResult> => {
      const response = await fetchImpl(`${sourceUrl}/models`, {
        method: "GET",
        headers: { accept: "application/json", "accept-encoding": "gzip" },
        redirect: "error",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const latencyMs = Math.max(0, now() - started);
      if (!response.ok) {
        return {
          ok: false,
          latencyMs,
          status: response.status,
          error: `HTTP ${response.status}`,
        };
      }
      const text = await readBoundedResponseText(response, MAX_BYTES);
      const models = parseOpencodeGoCatalog(JSON.parse(text) as unknown);
      return { ok: true, latencyMs, modelCount: models.length };
    };
    return await withOpencodeGoProxyFetch(input.proxyUrl, runProbe, options.fetchImpl);
  } catch (error) {
    const latencyMs = Math.max(0, now() - started);
    const message =
      error instanceof Error
        ? error.name === "TimeoutError" || error.name === "AbortError"
          ? "请求超时"
          : error.message
        : String(error);
    return { ok: false, latencyMs, error: message };
  }
}
