import { useCallback, useEffect, useRef, useState } from "react";
import type { OpencodeGoCatalogSnapshot } from "@zcode/services";
import { logger } from "@/logger.js";
import { useServices } from "@/hooks/useServices.js";

/**
 * 读取 OpenCode Go 增强渠道的模型目录。
 *
 * 目录服务只在桌面本机注册；Web / 手机端会得到 unsupported 错误，
 * 由调用方按 error 状态隐藏区块，不影响其他 Provider。
 */
export function useOpencodeGoCatalog(
  providerId: string | null,
  enabled = true,
) {
  const { opencodeGoCatalogService } = useServices();
  const [snapshot, setSnapshot] = useState<OpencodeGoCatalogSnapshot | null>(
    null,
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (force = false) => {
      if (!providerId) return;
      setLoading(true);
      try {
        const next = await opencodeGoCatalogService.getCatalog({
          providerId,
          force,
        });
        if (mountedRef.current) {
          setSnapshot(next);
          setError(null);
        }
      } catch (caught) {
        logger.warn("[opencode-go-catalog] 读取模型目录失败", caught);
        if (mountedRef.current) {
          setError(caught instanceof Error ? caught.message : String(caught));
        }
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [opencodeGoCatalogService, providerId],
  );

  useEffect(() => {
    if (enabled && providerId) void refresh(false);
  }, [enabled, providerId, refresh]);

  return { snapshot, loading, error, refresh } as const;
}
