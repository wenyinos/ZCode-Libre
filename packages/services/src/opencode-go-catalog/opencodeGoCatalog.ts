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
import type { OpencodeGoCatalogSnapshot } from "./opencodeGoCatalogService.js";

export interface IOpencodeGoCatalogService {
  /** 按 providerId 读取该 OpenCode Go 增强渠道的目录快照；force 跳过新鲜期。 */
  getCatalog(input: { providerId: string; force?: boolean }): Promise<OpencodeGoCatalogSnapshot>;
}

export const IOpencodeGoCatalogService = createServiceDescriptor<IOpencodeGoCatalogService>(
  ServiceChannels.OpencodeGoCatalog,
);