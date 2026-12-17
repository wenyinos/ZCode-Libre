/**
 * OpenCode Go 增强渠道的模型目录服务实现（Node 端）。
 *
 * 目录实现（拉取/解析/缓存/代际）在 opencodeGoCatalogService.ts；
 * 本文件负责把 providerId 解析为配置里的 baseUrl，并返回可注册的实现。
 * 只允许桌面 node 装配（node.ts）引用：这里依赖 provider-node 与文件系统，
 * 不能出现在 Web 构建（/remote/v4）的静态导出图里（见 opencodeGoCatalog.ts 注释）。
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PERSONAL_PROVIDER_CONFIG_FILE_NAME, decodeProviderConfigFile } from "@zcode/provider-node";
import { getAppConfigDir } from "../paths.js";
import { createOpencodeGoCatalogService } from "./opencodeGoCatalogService.js";
import type { IOpencodeGoCatalogService } from "./opencodeGoCatalog.js";

export interface OpencodeGoCatalogRelayOptions {
  /** 覆盖配置文件路径，主要供测试注入。 */
  readonly configFilePath?: string;
  readonly readFileImpl?: typeof readFile;
  /** 覆盖目录缓存的读写实现（透传给目录服务）。 */
  readonly catalog?: Parameters<typeof createOpencodeGoCatalogService>[0];
}

function resolveConfigFilePath(options: OpencodeGoCatalogRelayOptions): string {
  const override = options.configFilePath?.trim();
  if (override) return override;
  const fromEnv = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE?.trim();
  return fromEnv || join(getAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME);
}

async function resolveProviderBaseUrl(
  providerId: string,
  options: OpencodeGoCatalogRelayOptions,
): Promise<string> {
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
  const baseUrl = rule.config.api?.baseUrl?.trim();
  if (!baseUrl) throw new Error("该服务商未配置 API 地址");
  return baseUrl;
}

export function createOpencodeGoCatalogRelayService(
  options: OpencodeGoCatalogRelayOptions = {},
): IOpencodeGoCatalogService {
  const catalog = createOpencodeGoCatalogService(options.catalog);
  return {
    async getCatalog(input) {
      const baseUrl = await resolveProviderBaseUrl(input.providerId, options);
      return catalog.getCatalog({
        providerId: input.providerId,
        baseUrl,
        ...(input.force === undefined ? {} : { force: input.force }),
      });
    },
  };
}