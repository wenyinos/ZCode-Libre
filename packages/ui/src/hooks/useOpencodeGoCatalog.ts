import { useCallback, useEffect, useRef, useState } from "react";
import type { OpencodeGoCatalogSnapshot } from "@zcode/services";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";

/**
 * 读取 OpenCode Go 增强渠道的模型目录。
 *
 * - `baseUrl` 是调用方持有的生效地址（模板继承后的值），服务端优先使用它；
 * - `refreshMinutes` 是渠道的目录缓存时长（缺省 60 分钟）；
 * - `proxyUrl` 是渠道级代理，缺省沿用服务端解析的配置；
 * - 目录服务只在桌面本机注册；Web / 手机端会得到 unsupported 错误，
 *   由调用方按 error 状态隐藏区块，不影响其他 Provider。
 */
export function useOpencodeGoCatalog(
  providerId: string | null,
  baseUrl: string | null | undefined,
  options: {
    enabled?: boolean;
    refreshMinutes?: number;
    proxyUrl?: string | null;
  } = {},
) {
  const { enabled = true, refreshMinutes, proxyUrl } = options;
  const { opencodeGoCatalogService } = useServices();
  const [snapshot, setSnapshot] = useState<OpencodeGoCatalogSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (force = false) => {
      if (!providerId) return;
      const requestSeq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const next = await opencodeGoCatalogService.getCatalog({
          providerId,
          ...(baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : {}),
          ...(refreshMinutes !== undefined ? { refreshMinutes } : {}),
          ...(proxyUrl !== undefined ? { proxyUrl } : {}),
          force,
        });
        if (mountedRef.current && requestSeq === requestSeqRef.current) {
          setSnapshot(next);
          setError(null);
        }
      } catch (caught) {
        logger.warn("[opencode-go-catalog] 读取模型目录失败", caught);
        if (mountedRef.current && requestSeq === requestSeqRef.current) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      } finally {
        if (mountedRef.current && requestSeq === requestSeqRef.current) setLoading(false);
      }
    },
    [opencodeGoCatalogService, providerId, baseUrl, refreshMinutes, proxyUrl],
  );

  useEffect(() => {
    if (enabled && providerId) void refresh(false);
  }, [enabled, providerId, refresh]);

  return { snapshot, loading, error, refresh } as const;
}
