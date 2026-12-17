import { useMemo } from "react";
import { useProviderBalance } from "@/hooks/useProviderBalance.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { cn } from "@/components/lib/utils.js";

const WINDOW_LABELS: Record<string, string> = {
  "5h": "5h",
  weekly: "周",
  monthly: "月",
};

/**
 * 输入栏旁的 OpenCode Go 额度胶囊。
 *
 * 数据来自 Provider Balance 快照（opencode-go 厂商、账号池逐账号展开）；
 * 只在用户配置了 OpenCode Go（普通 api-key 或增强渠道）时显示。
 * 显示所有账号中"剩余比例最低"的窗口，点击/hover 查看逐账号明细。
 */
export function OpencodeGoQuotaBadge({ className }: { className?: string }) {
  const { intl } = useZCodeIntl();
  const { snapshot } = useProviderBalance();
  const summary = useMemo(() => {
    const entries =
      snapshot?.entries.filter(
        (entry) =>
          entry.vendor === "opencode-go" && (entry.windows?.length ?? 0) > 0,
      ) ?? [];
    if (entries.length === 0) return null;
    let lowest:
      | {
          accountName: string;
          window: string;
          remainingPercent: number;
          resetInSec?: number;
        }
      | undefined;
    for (const entry of entries) {
      for (const window of entry.windows ?? []) {
        const remainingPercent = Math.max(
          0,
          Math.min(100, 100 - window.usedPercent),
        );
        if (
          lowest === undefined ||
          remainingPercent < lowest.remainingPercent
        ) {
          lowest = {
            accountName: entry.providerName,
            window: window.name,
            remainingPercent,
            ...(window.resetInSec === undefined
              ? {}
              : { resetInSec: window.resetInSec }),
          };
        }
      }
    }
    if (lowest === undefined) return null;
    return { entries, lowest };
  }, [snapshot]);

  if (summary === null) return null;
  const { lowest, entries } = summary;
  const label = `${WINDOW_LABELS[lowest.window] ?? lowest.window} ${Math.round(lowest.remainingPercent)}%`;
  const detail = entries
    .map((entry) => {
      const windows = (entry.windows ?? [])
        .map(
          (window) =>
            `${WINDOW_LABELS[window.name] ?? window.name} 剩余 ${Math.round(100 - window.usedPercent)}%`,
        )
        .join(" · ");
      return `${entry.providerName}: ${windows}`;
    })
    .join("\n");
  return (
    <ControlHintTooltip title={detail} side="bottom">
      <span
        className={cn(
          "inline-flex h-6 items-center rounded-full border border-border/60 bg-surface/60 px-2",
          "text-ui-xs tabular-nums text-muted-foreground",
          lowest.remainingPercent <= 10 &&
            "border-destructive/40 text-destructive",
          className,
        )}
        data-testid="opencode-go-quota-badge"
        aria-label={intl.formatMessage(
          { id: "chat.opencodeGoQuota.aria" },
          { value: label },
        )}
      >
        {label}
      </span>
    </ControlHintTooltip>
  );
}
