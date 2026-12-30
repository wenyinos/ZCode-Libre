import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  resolveTurnGenerationRateAverage,
  type GenerationRateSessionState,
} from "./generationRateTracker.js";
import type { GenerationRateStore } from "./generationRateStore.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

const EMPTY_SESSION: GenerationRateSessionState | undefined = undefined;
const getEmptySession = () => EMPTY_SESSION;

function formatTps(tps: number): string {
  return tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
}

/**
 * 轮尾的当前会话实时平均 TPS：已完成请求按 `outputTokens / generationDurationMs` 加权汇总，
 * 正在输出时并入当前请求的流式估算。仅内存态，不落盘。
 */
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
  const subscribe = store?.subscribe ?? noopSubscribe;
  const getSnapshot = useCallback(
    () => (sessionId ? store?.getState().sessions[sessionId] : undefined),
    [store, sessionId],
  );
  const session = useSyncExternalStore(subscribe, getSnapshot, getEmptySession);
  const average = useMemo(
    () => resolveTurnGenerationRateAverage(session, turnKey),
    [session, turnKey],
  );
  if (!store || !sessionId || !average) return null;
  const tps = formatTps(average.tps);
  const displayTps = average.includesStreaming ? `~${tps}` : tps;
  const tooltip = formatAverageTooltip(intl, average, displayTps);
  return (
    <div
      data-generation-rate-average={turnKey}
      data-generation-rate-tps={tps}
      data-generation-rate-requests={average.requestCount}
      data-generation-rate-streaming={
        average.includesStreaming ? "true" : "false"
      }
      className="flex flex-wrap items-center gap-1.5 text-ui-sm text-foreground-subtle"
    >
      <span className="font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "chat.generationRate.averageLabel" })}
      </span>
      <span
        className="inline-flex h-5 items-center rounded-full border border-border bg-surface px-1.5 text-ui-xs tabular-nums"
        title={tooltip}
        aria-label={tooltip}
      >
        {displayTps} tok/s
      </span>
    </div>
  );
}

function formatAverageTooltip(
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  average: {
    tps: number;
    requestCount: number;
    outputTokens: number;
    durationMs: number;
    includesStreaming: boolean;
  },
  displayTps: string,
): string {
  const parts: string[] = [
    intl.formatMessage(
      { id: "chat.generationRate.averageTooltip" },
      {
        tps: displayTps,
        count: average.requestCount,
        tokens: Math.round(average.outputTokens).toLocaleString(),
        seconds: (average.durationMs / 1000).toFixed(2),
      },
    ),
  ];
  if (average.includesStreaming) {
    parts.push(
      intl.formatMessage({ id: "chat.generationRate.averageStreamingHint" }),
    );
  }
  return parts.join(" · ");
}

function noopSubscribe(): () => void {
  return () => undefined;
}
