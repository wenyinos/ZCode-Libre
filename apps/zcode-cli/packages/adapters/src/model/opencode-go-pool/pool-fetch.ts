/**
 * OpenCode Go 增强渠道的请求级账号选择层。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/llm/failover.ts 与 accounts/load.ts（MIT）。
 * 每个物理请求（含 runner 重试）都经过本层选号：冷却中的账号自动跳过，
 * 429/401/403 触发对应冷却并在当前请求内立即切换下一个可用账号。
 * 鉴权头按协议只由本层写入，覆盖 SDK 静态 Key，避免多账号串用。
 */
import type {
  OpencodeGoAccountPool,
  OpencodeGoPoolConfig,
  OpencodeGoPoolFailureReason,
} from "./account-pool.js";

type ProviderFetch = typeof globalThis.fetch;

const MAX_ERROR_BODY_BYTES = 16 * 1024;

export interface OpencodeGoPoolCooldownEvent {
  readonly accountId: string;
  readonly reason: OpencodeGoPoolFailureReason;
  readonly cooldownMs: number;
}

export interface OpencodeGoPoolFetchOptions {
  readonly fetch: ProviderFetch;
  readonly providerId: string;
  readonly providerKind?: "openai" | "openai-compatible" | "anthropic" | "google";
  readonly config: OpencodeGoPoolConfig;
  readonly pool: OpencodeGoAccountPool;
  readonly onCooldown?: (event: OpencodeGoPoolCooldownEvent) => void;
}

/** 从 Retry-After（秒数或 HTTP 日期）解析毫秒；空白或无效值返回 undefined。 */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * HTTP 失败映射为账号冷却原因：
 * - 429：响应体含额度类表述视为额度和耗尽，否则按限流；
 * - 401/403：凭据被拒。
 * 其他状态不冷却（属于请求/服务端问题，换号无意义）。
 */
export function classifyPoolFailure(
  status: number,
  bodyText?: string,
): OpencodeGoPoolFailureReason | undefined {
  if (status === 429) {
    return /quota|insufficient|balance|exhaust|额度/i.test(bodyText ?? "") ? "quota" : "rate-limit";
  }
  if (status === 401 || status === 403) return "credential";
  return undefined;
}

async function readBoundedErrorText(response: Response): Promise<string | undefined> {
  try {
    const clone = response.clone();
    if (!clone.body) {
      return (await clone.text()).slice(0, MAX_ERROR_BODY_BYTES);
    }
    const reader = clone.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const slice = value.subarray(0, MAX_ERROR_BODY_BYTES - total);
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= MAX_ERROR_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  } catch {
    return undefined;
  }
}

function applyAccountAuthHeader(
  headers: Headers,
  apiKey: string,
  providerKind: OpencodeGoPoolFetchOptions["providerKind"],
): void {
  const hasAnthropicHeader = headers.has("x-api-key");
  const hasGoogleHeader = headers.has("x-goog-api-key");
  // 先清除可能来自 SDK 初始化的静态鉴权头，再按当前协议写唯一账号凭据。
  headers.delete("authorization");
  headers.delete("x-api-key");
  headers.delete("x-goog-api-key");
  if (providerKind === "anthropic" || (!providerKind && hasAnthropicHeader)) {
    headers.set("x-api-key", apiKey);
    return;
  }
  if (providerKind === "google" || (!providerKind && hasGoogleHeader)) {
    headers.set("x-goog-api-key", apiKey);
    return;
  }
  headers.set("authorization", `Bearer ${apiKey}`);
}

function isBodyReplayable(body: BodyInit | null | undefined): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === "string") return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  if (typeof FormData !== "undefined" && body instanceof FormData) return true;
  // ReadableStream 请求体不可安全重放，避免二次发送得到空体或抛错。
  return false;
}

export function createOpencodeGoPoolFetch(options: OpencodeGoPoolFetchOptions): ProviderFetch {
  const { fetch, providerId, providerKind, config, pool } = options;
  return async (input, init) => {
    const usableCount = Math.max(1, options.config.accounts?.length ?? 1);
    const replayable = isBodyReplayable(init?.body);
    const attemptedAccountIds = new Set<string>();
    let lastResponse: Response | undefined;

    for (let attempt = 0; attempt < usableCount; attempt += 1) {
      const account = pool.pick(providerId, config);
      if (account === undefined) {
        if (lastResponse) return lastResponse;
        const cooldowns = pool.describeCooldowns(providerId);
        throw new Error(
          cooldowns.length > 0
            ? `OpenCode Go 账号池没有可用账号：${cooldowns.join("；")}。请稍后重试或在设置中补充账号。`
            : "OpenCode Go 账号池没有可用账号：所有账号均被禁用或缺少 API Key，请在设置中补充账号。",
        );
      }
      if (attemptedAccountIds.has(account.id)) {
        return lastResponse!;
      }
      attemptedAccountIds.add(account.id);

      const headers = new Headers(init?.headers);
      applyAccountAuthHeader(headers, account.apiKey, providerKind);
      const response = await fetch(input, { ...init, headers });
      if (response.ok) {
        pool.reportSuccess(providerId, account.id);
        return response;
      }

      const bodyText = response.status === 429 ? await readBoundedErrorText(response) : undefined;
      const reason = classifyPoolFailure(response.status, bodyText);
      if (reason === undefined) {
        return response;
      }
      const cooldownMs = pool.reportFailure(
        providerId,
        account.id,
        reason,
        parseRetryAfterMs(response.headers.get("retry-after")),
      );
      options.onCooldown?.({ accountId: account.id, reason, cooldownMs });
      lastResponse = response;

      if (!replayable || init?.signal?.aborted) {
        return response;
      }
    }

    return lastResponse!;
  };
}
