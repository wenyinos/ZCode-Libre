import { useSyncExternalStore } from "react";
import type { GenerationRateFinal } from "./generationRateTracker.js";
import type { GenerationRateStore } from "./generationRateStore.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

const EMPTY_HISTORY: readonly GenerationRateFinal[] = [];

/** 轮尾的当前会话 TPS 历史：每个主轮模型请求一条准确值，仅内存态。 */
export function ConversationTurnGenerationRate({
  store,
  sessionId,
  turnKey,
}: {
  store: GenerationRateStore | null | undefined;
  sessionId: string | null;
  turnKey: string;
}) {
  const { intl } = useZCodeIntl();
  const history = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    () =>
      (sessionId
        ? store?.getState().sessions[sessionId]?.historyByTurn[turnKey]
        : undefined) ?? EMPTY_HISTORY,
    () => EMPTY_HISTORY,
  );
  if (!store || !sessionId || history.length === 0) return null;
  return (
    <div
      data-generation-rate-history={turnKey}
      className="flex flex-wrap items-center gap-1.5 text-ui-sm text-foreground-subtle"
    >
      <span className="font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "chat.generationRate.historyLabel" })}
      </span>
      {history.map((entry, index) => {
        const tps =
          entry.tps >= 100
            ? String(Math.round(entry.tps))
            : entry.tps.toFixed(1);
        const title = formatHistoryTooltip(intl, entry, tps);
        return (
          <span
            key={entry.requestId}
            data-generation-rate-entry={entry.requestId}
            data-generation-rate-tps={tps}
            className="inline-flex h-5 items-center rounded-full border border-border bg-surface px-1.5 text-ui-xs tabular-nums"
            title={title}
            aria-label={title}
          >
            {index > 0 ? (
              <span
                aria-hidden="true"
                className="mr-1 text-foreground-subtlest"
              >
                ·
              </span>
            ) : null}
            {tps} tok/s
          </span>
        );
      })}
    </div>
  );
}

function formatHistoryTooltip(
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  entry: GenerationRateFinal,
  tps: string,
): string {
  const parts: string[] = [`${tps} tok/s`];
  if (entry.outputTokens !== undefined) {
    parts.push(
      intl.formatMessage(
        { id: "chat.generationRate.outputTokens" },
        { tokens: entry.outputTokens.toLocaleString() },
      ),
    );
  }
  if (entry.timeToFirstTokenMs !== undefined) {
    parts.push(
      intl.formatMessage(
        { id: "chat.generationRate.timeToFirstToken" },
        { seconds: (entry.timeToFirstTokenMs / 1000).toFixed(2) },
      ),
    );
  }
  return parts.join(" · ");
}

function noopSubscribe(): () => void {
  return () => undefined;
}
