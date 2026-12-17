import { useCallback } from "react";
import { RefreshCcw } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useProviderBalance } from "@/hooks/useProviderBalance.js";
import { useSettings } from "@/hooks/useSettingService.js";

const WINDOW_LABELS: Record<string, string> = {
  "5h": "5h",
  weekly: "周",
  monthly: "月",
};

function formatPercent(usedPercent: number): number {
  return Math.round(Math.max(0, Math.min(100, 100 - usedPercent)));
}

/**
 * OpenCode Go 增强渠道的逐账号额度只读列表。
 *
 * 复用 Provider Balance 快照（opencode-go 厂商、账号池按账号逐行展开）；
 * 只显示 providerId 与该渠道匹配的账号，不在这里发起任何额度请求。
 * 同区块提供输入栏额度胶囊的应用级开关（设置写入本机 settingService）。
 */
export function OpencodeGoPoolQuotaList({
  providerId,
  readOnly,
}: {
  providerId: string;
  readOnly?: boolean;
}) {
  const { intl } = useZCodeIntl();
  const { snapshot, loading, refresh } = useProviderBalance();
  const { settings, update } = useSettings();
  const badgeEnabled = settings?.opencodeGoQuotaBadgeEnabled !== false;
  const entries = (snapshot?.entries ?? []).filter(
    (entry) => entry.vendor === "opencode-go" && entry.providerId === providerId,
  );
  const handleRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);
  const handleBadgeToggle = useCallback(
    (checked: boolean) => {
      void update({ opencodeGoQuotaBadgeEnabled: checked }).catch(() => undefined);
    },
    [update],
  );

  return (
    <div className="space-y-2" data-testid="opencode-go-pool-quota">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.quotaTitle",
          })}
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={handleRefresh}
        >
          <RefreshCcw className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.quotaRefresh",
          })}
        </Button>
      </div>
      {entries.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.quotaEmpty",
          })}
        </p>
      ) : (
        <div className="space-y-1.5 rounded-md border border-border/60 p-2">
          {entries.map((entry) => (
            <div key={`${entry.providerId}:${entry.providerName}`} className="space-y-1">
              <div className="text-ui-sm text-foreground">{entry.providerName}</div>
              {entry.error ? (
                <div className="text-ui-xs text-destructive">
                  {intl.formatMessage({
                    id: "settings.usage.balance.queryFailed",
                  })}
                </div>
              ) : (
                <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-ui-xs text-muted-foreground">
                  {(entry.windows ?? []).map((window) => (
                    <span key={window.name} className="tabular-nums">
                      {WINDOW_LABELS[window.name] ?? window.name}{" "}
                      {intl.formatMessage(
                        { id: "settings.modelProvider.opencodeGoPool.quotaRemaining" },
                        { percent: formatPercent(window.usedPercent) },
                      )}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Switch
          checked={badgeEnabled}
          disabled={readOnly}
          aria-label={intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.quotaBadgeToggle",
          })}
          onCheckedChange={handleBadgeToggle}
        />
        <span className="text-ui-sm text-foreground">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.quotaBadgeToggle",
          })}
        </span>
      </div>
    </div>
  );
}
