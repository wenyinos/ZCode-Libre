/**
 * OpenCode Go 增强渠道的模型目录服务描述符（纯契约模块）。
 *
 * 这里只放接口与 services 描述符，不 import provider-node / 文件系统模块：
 * Web 构建（/remote/v4）会静态解析 `@zcode/services` 的导出图，若本模块引入
 * Node 端依赖（provider-node → @napi-rs/keyring 原生模块），vite/rolldown
 * 会尝试加载跨平台 .node 文件并导致构建失败。实现见 opencodeGoCatalogRelay.ts
 * （仅桌面 node 装配使用）。
 */
import { ServiceChannels } from "@zcode/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type {
  OpencodeGoCatalogSnapshot,
  OpencodeGoConnectionProbeInput,
  OpencodeGoConnectionProbeResult,
} from "./opencodeGoCatalogService.js";

export interface IOpencodeGoCatalogService {
  /**
   * 读取该 OpenCode Go 增强渠道的目录快照。
   * - `baseUrl`：调用方持有的生效地址（模板继承后的值），优先使用；
   * - `force`：跳过新鲜期强制刷新；
   * - `refreshMinutes`：目录缓存时长（分钟），缺省 60；
   * - `proxyUrl`：渠道级代理，缺省时用个人配置里的 proxyUrl。
   */
  getCatalog(input: {
    providerId: string;
    baseUrl?: string;
    force?: boolean;
    refreshMinutes?: number;
    proxyUrl?: string | null;
  }): Promise<OpencodeGoCatalogSnapshot>;

  /**
   * 探测 Go 网关连通性（GET {baseUrl}/models，不发送 API Key）。
   * 可与目录读取独立调用，测试尚未保存的网关地址与代理草稿。
   */
  probeConnection(input: {
    providerId?: string;
    baseUrl?: string;
    proxyUrl?: string | null;
  }): Promise<OpencodeGoConnectionProbeResult>;
}

export type { OpencodeGoConnectionProbeInput, OpencodeGoConnectionProbeResult };

export const IOpencodeGoCatalogService = createServiceDescriptor<IOpencodeGoCatalogService>(
  ServiceChannels.OpencodeGoCatalog,
);
