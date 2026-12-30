/**
 * OpenCode Go 增强渠道的模型目录服务实现（Node 端）。
 *
 * 目录实现（拉取/解析/缓存/代际）在 opencodeGoCatalogService.ts；
 * 本文件负责把 providerId 解析为配置里的 baseUrl / proxyUrl / 缓存分钟，并返回可注册的实现。
 * 只允许桌面 node 装配（node.ts）引用：这里依赖 provider-node 与文件系统，
 * 不能出现在 Web 构建（/remote/v4）的静态导出图里（见 opencodeGoCatalog.ts 注释）。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
  decodeProviderConfigFile,
  decodeZCodeBuiltinRelease,
} from "@zcode/provider-node";
import { getAppConfigDir } from "../paths.js";
import {
  createOpencodeGoCatalogService,
  probeOpencodeGoGateway,
  type OpencodeGoConnectionProbeResult,
} from "./opencodeGoCatalogService.js";
import type { IOpencodeGoCatalogService } from "./opencodeGoCatalog.js";

export interface OpencodeGoCatalogRelayOptions {
  /** 覆盖配置文件路径，主要供测试注入。 */
  readonly configFilePath?: string;
  readonly readFileImpl?: typeof readFile;
  /** 内置 Provider 配置路径：个人规则只引用 templateId 时，从这里解析模板的 baseUrl。 */
  readonly zcodeBuiltinFilePath?: string;
  /** 覆盖目录缓存的读写实现（透传给目录服务）。 */
  readonly catalog?: Parameters<typeof createOpencodeGoCatalogService>[0];
}

interface ResolvedProviderConfig {
  readonly baseUrl?: string;
  readonly proxyUrl?: string;
  readonly catalogRefreshMinutes?: number;
}

function resolveConfigFilePath(options: OpencodeGoCatalogRelayOptions): string {
  const override = options.configFilePath?.trim();
  if (override) return override;
  const fromEnv = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim();
  return fromEnv || join(getAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME);
}

interface ProviderAccessFields {
  readonly proxyUrl?: string | null;
  readonly catalogRefreshMinutes?: number | null;
}

function readPoolAccessFields(access: unknown): ProviderAccessFields {
  if (
    access === null ||
    typeof access !== "object" ||
    (access as { type?: unknown }).type !== "opencode-go-pool"
  ) {
    return {};
  }
  const pool = access as {
    proxyUrl?: unknown;
    catalogRefreshMinutes?: unknown;
  };
  return {
    ...(typeof pool.proxyUrl === "string" ? { proxyUrl: pool.proxyUrl } : {}),
    ...(typeof pool.catalogRefreshMinutes === "number"
      ? { catalogRefreshMinutes: pool.catalogRefreshMinutes }
      : {}),
  };
}

async function resolveProviderConfig(
  providerId: string,
  options: OpencodeGoCatalogRelayOptions,
): Promise<ResolvedProviderConfig> {
  const read = options.readFileImpl ?? readFile;
  let content: string;
  try {
    content = await read(resolveConfigFilePath(options), "utf8");
  } catch {
    throw new Error("模型服务商配置不存在，请先在设置中创建 OpenCode Go 增强渠道");
  }
  let rules: ReturnType<typeof decodeProviderConfigFile>["providers"];
  try {
    rules = decodeProviderConfigFile(JSON.parse(content)).providers;
  } catch {
    throw new Error("模型服务商配置无法解析");
  }
  const rule = rules.rules().find((candidate) => candidate.providerId === providerId);
  if (!rule) throw new Error(`未找到模型服务商 ${providerId}`);
  const personalFields = readPoolAccessFields(rule.config.access);
  const personalBaseUrl = rule.config.api?.baseUrl?.trim();
  let templateFields: ProviderAccessFields = {};
  let templateBaseUrl: string | undefined;
  const templateId = rule.templateId?.trim();
  if (templateId && options.zcodeBuiltinFilePath) {
    try {
      const builtinContent = await read(options.zcodeBuiltinFilePath, "utf8");
      const release = decodeZCodeBuiltinRelease(JSON.parse(builtinContent));
      const template = release.config.providerTemplates.get(templateId);
      templateBaseUrl = template?.config.api?.baseUrl?.trim();
      templateFields = readPoolAccessFields(template?.config.access);
    } catch {
      // 内置配置不可读/不兼容时继续走明确的错误提示。
    }
  }
  return {
    ...(personalBaseUrl || templateBaseUrl ? { baseUrl: personalBaseUrl || templateBaseUrl } : {}),
    ...(personalFields.proxyUrl || templateFields.proxyUrl
      ? { proxyUrl: personalFields.proxyUrl || templateFields.proxyUrl || undefined }
      : {}),
    ...((personalFields.catalogRefreshMinutes ?? templateFields.catalogRefreshMinutes)
      ? {
          catalogRefreshMinutes:
            personalFields.catalogRefreshMinutes ??
            templateFields.catalogRefreshMinutes ??
            undefined,
        }
      : {}),
  };
}

export function createOpencodeGoCatalogRelayService(
  options: OpencodeGoCatalogRelayOptions = {},
): IOpencodeGoCatalogService {
  const catalog = createOpencodeGoCatalogService(options.catalog);
  return {
    async getCatalog(input) {
      const resolved = await resolveProviderConfig(input.providerId, options);
      const baseUrl = input.baseUrl?.trim() || resolved.baseUrl;
      if (!baseUrl) {
        throw new Error("该服务商未配置 API 地址，请在渠道设置里填写 Base URL");
      }
      return catalog.getCatalog({
        providerId: input.providerId,
        baseUrl,
        ...(input.force === undefined ? {} : { force: input.force }),
        ...(input.refreshMinutes !== undefined
          ? { refreshMinutes: input.refreshMinutes }
          : resolved.catalogRefreshMinutes !== undefined
            ? { refreshMinutes: resolved.catalogRefreshMinutes }
            : {}),
        proxyUrl:
          input.proxyUrl !== undefined
            ? (input.proxyUrl?.trim() ? input.proxyUrl.trim() : null)
            : (resolved.proxyUrl ?? null),
      });
    },
    async probeConnection(input): Promise<OpencodeGoConnectionProbeResult> {
      let resolved: ResolvedProviderConfig = {};
      if (input.providerId) {
        try {
          resolved = await resolveProviderConfig(input.providerId, options);
        } catch {
          // providerId 尚未落盘（新建草稿）时使用调用方传入的 baseUrl/proxyUrl。
        }
      }
      const baseUrl = input.baseUrl?.trim() || resolved.baseUrl;
      if (!baseUrl) {
        return {
          ok: false,
          latencyMs: 0,
          error: "未填写 API 地址",
        };
      }
      return probeOpencodeGoGateway({
        baseUrl,
        proxyUrl:
          input.proxyUrl !== undefined
            ? (input.proxyUrl?.trim() ? input.proxyUrl.trim() : null)
            : (resolved.proxyUrl ?? null),
      });
    },
  };
}
