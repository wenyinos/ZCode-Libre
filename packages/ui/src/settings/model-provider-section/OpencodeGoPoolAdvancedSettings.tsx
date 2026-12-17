import { useEffect, useRef, useState } from "react";
import { LockKeyholeIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { TECHNICAL_INPUT_ATTRIBUTES } from "@/lib/technicalInputAttributes.js";

const DEFAULT_CATALOG_REFRESH_MINUTES = 60;
const MIN_CATALOG_REFRESH_MINUTES = 1;
const MAX_CATALOG_REFRESH_MINUTES = 10_080;

function normalizeProxyUrl(value: string): string | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "socks5:") {
      return undefined;
    }
    if (!url.hostname) return undefined;
    return trimmed;
  } catch {
    return undefined;
  }
}

function parseRefreshMinutes(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return DEFAULT_CATALOG_REFRESH_MINUTES;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return undefined;
  if (parsed < MIN_CATALOG_REFRESH_MINUTES || parsed > MAX_CATALOG_REFRESH_MINUTES) {
    return undefined;
  }
  return parsed;
}

/**
 * OpenCode Go 增强渠道的内嵌高级设置区块（直接渲染在渠道卡片内）。
 *
 * 只管理渠道级配置：代理地址、目录缓存分钟、连接测试，以及只读的传输协议/增量能力
 * 说明（WebSocket 增量不移植，探索结果见 docs/model-provider-opencode-go-plus-plan.md）。
 * 流空闲超时与重试策略属于全局 agent runner，这里只展示当前口径，不提供渠道级覆盖。
 */
export function OpencodeGoPoolAdvancedSettings({
  baseUrl,
  proxyUrl,
  catalogRefreshMinutes,
  readOnly,
  onSave,
}: {
  baseUrl?: string | null;
  proxyUrl?: string | null;
  catalogRefreshMinutes?: number | null;
  readOnly?: boolean;
  onSave: (patch: {
    proxyUrl: string | null;
    catalogRefreshMinutes: number | null;
  }) => void | Promise<void>;
}) {
  const { intl } = useZCodeIntl();
  const { opencodeGoCatalogService } = useServices();
  const [proxyDraft, setProxyDraft] = useState(proxyUrl ?? "");
  const [refreshDraft, setRefreshDraft] = useState(
    String(catalogRefreshMinutes ?? DEFAULT_CATALOG_REFRESH_MINUTES),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    ok: boolean;
    latencyMs: number;
    modelCount?: number;
    error?: string;
    status?: number;
  } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const probeEpoch = useRef(0);

  useEffect(() => {
    if (!dirty) {
      setProxyDraft(proxyUrl ?? "");
      setRefreshDraft(String(catalogRefreshMinutes ?? DEFAULT_CATALOG_REFRESH_MINUTES));
    }
  }, [proxyUrl, catalogRefreshMinutes, dirty]);

  useEffect(() => {
    return () => {
      probeEpoch.current += 1;
    };
  }, []);

  const normalizedProxy = normalizeProxyUrl(proxyDraft);
  const proxyInvalid = normalizedProxy === undefined;
  const parsedRefresh = parseRefreshMinutes(refreshDraft);
  const refreshInvalid = parsedRefresh === undefined;
  const canSave = !readOnly && !saving && !proxyInvalid && !refreshInvalid && dirty;

  const handleSave = async () => {
    if (!canSave || parsedRefresh === undefined || normalizedProxy === undefined) return;
    setSaving(true);
    try {
      await onSave({
        proxyUrl: normalizedProxy,
        catalogRefreshMinutes:
          parsedRefresh === DEFAULT_CATALOG_REFRESH_MINUTES ? null : parsedRefresh,
      });
      setDirty(false);
    } finally {
      setSaving(false);
    }
  };

  const runProbe = async () => {
    if (probing || proxyInvalid) return;
    const epoch = ++probeEpoch.current;
    setProbing(true);
    setProbeResult(null);
    setProbeError(null);
    try {
      const result = await opencodeGoCatalogService.probeConnection({
        ...(baseUrl?.trim() ? { baseUrl: baseUrl.trim() } : {}),
        proxyUrl: normalizedProxy ?? null,
      });
      if (epoch !== probeEpoch.current) return;
      setProbeResult(result);
    } catch (caught) {
      if (epoch !== probeEpoch.current) return;
      setProbeError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (epoch === probeEpoch.current) setProbing(false);
    }
  };

  const readOnlyRow = (label: string, value: string, hint?: string) => (
    <div className="space-y-1">
      <div className="text-ui-sm text-foreground-subtle">{label}</div>
      <div className="flex min-h-8 items-center gap-2 rounded-lg border border-input-border bg-input px-3 py-1.5 text-ui-base text-foreground">
        <span className="min-w-0 flex-1 break-all">{value}</span>
        <span
          role="img"
          aria-label={intl.formatMessage(
            { id: "settings.modelProvider.readOnlyField" },
            { field: label },
          )}
          className="shrink-0 text-foreground-subtle"
        >
          <LockKeyholeIcon className="size-3.5" aria-hidden="true" />
        </span>
      </div>
      {hint ? <p className="text-ui-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );

  return (
    <div className="space-y-3" data-testid="opencode-go-pool-advanced">
      <label className="block text-ui-base text-foreground-subtle">
        {intl.formatMessage({
          id: "settings.modelProvider.opencodeGoPool.advanced",
        })}
      </label>
      <div>
        <label className="mb-1 block text-ui-sm text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.proxyUrl",
          })}
        </label>
        <Input
          {...TECHNICAL_INPUT_ATTRIBUTES}
          type="text"
          size="lg"
          value={proxyDraft}
          placeholder="http://127.0.0.1:7890"
          readOnly={readOnly}
          disabled={readOnly}
          onChange={(event) => {
            setProxyDraft(event.target.value);
            setDirty(true);
          }}
        />
        <p className="mt-1 text-ui-xs text-muted-foreground">
          {intl.formatMessage({
            id: proxyInvalid
              ? "settings.modelProvider.opencodeGoPool.proxyUrlInvalid"
              : "settings.modelProvider.opencodeGoPool.proxyUrlHint",
          })}
        </p>
      </div>
      <div>
        <label className="mb-1 block text-ui-sm text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.catalogRefreshMinutes",
          })}
        </label>
        <Input
          {...TECHNICAL_INPUT_ATTRIBUTES}
          type="number"
          size="lg"
          min={MIN_CATALOG_REFRESH_MINUTES}
          max={MAX_CATALOG_REFRESH_MINUTES}
          value={refreshDraft}
          readOnly={readOnly}
          disabled={readOnly}
          onChange={(event) => {
            setRefreshDraft(event.target.value);
            setDirty(true);
          }}
        />
        <p className="mt-1 text-ui-xs text-muted-foreground">
          {intl.formatMessage({
            id: refreshInvalid
              ? "settings.modelProvider.opencodeGoPool.catalogRefreshMinutesInvalid"
              : "settings.modelProvider.opencodeGoPool.catalogRefreshMinutesHint",
          })}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={readOnly === true || probing || proxyInvalid}
          onClick={() => void runProbe()}
        >
          <RefreshCwIcon className={probing ? "size-4 animate-spin" : "size-4"} />
          {intl.formatMessage({
            id: probing
              ? "settings.modelProvider.opencodeGoPool.probeTesting"
              : "settings.modelProvider.opencodeGoPool.probeConnection",
          })}
        </Button>
        <Button type="button" size="sm" disabled={!canSave} onClick={() => void handleSave()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        <span className="text-ui-xs text-muted-foreground">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.probeHint",
          })}
        </span>
      </div>
      {probeError ? (
        <p className="text-ui-sm text-destructive" role="alert">
          {intl.formatMessage(
            { id: "settings.modelProvider.opencodeGoPool.probeFailed" },
            { error: probeError },
          )}
        </p>
      ) : null}
      {probeResult ? (
        <p
          className={probeResult.ok ? "text-ui-sm text-success" : "text-ui-sm text-destructive"}
          role="status"
        >
          {probeResult.ok
            ? intl.formatMessage(
                { id: "settings.modelProvider.opencodeGoPool.probeOk" },
                {
                  latency: probeResult.latencyMs,
                  count: probeResult.modelCount ?? 0,
                },
              )
            : intl.formatMessage(
                { id: "settings.modelProvider.opencodeGoPool.probeFailed" },
                {
                  error: probeResult.error ?? `HTTP ${probeResult.status ?? "?"}`,
                },
              )}
        </p>
      ) : null}
      <div className="space-y-2 rounded-md border border-border/60 p-2">
        {readOnlyRow(
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.transport",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.transportValue",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.transportHint",
          }),
        )}
        {readOnlyRow(
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.incremental",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.incrementalValue",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.incrementalHint",
          }),
        )}
        {readOnlyRow(
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.streamIdleTimeout",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.streamIdleTimeoutValue",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.streamIdleTimeoutHint",
          }),
        )}
        {readOnlyRow(
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.retryPolicy",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.retryPolicyValue",
          }),
          intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.retryPolicyHint",
          }),
        )}
      </div>
    </div>
  );
}
