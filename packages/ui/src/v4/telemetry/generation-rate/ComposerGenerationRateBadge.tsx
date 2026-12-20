import { useSyncExternalStore } from "react";
import type { GenerationRateStore } from "./generationRateStore.js";
import { EMPTY_GENERATION_RATE_SESSION } from "./generationRateTracker.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";

const BADGE_CLASS_NAME =
  "inline-flex h-5 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-ui-xs leading-none text-foreground-subtle tabular-nums group-data-[composer-model-icon=true]/toolbar:hidden";

function formatTps(tps: number): string {
  return tps >= 100 ? String(Math.round(tps)) : tps.toFixed(1);
}

/** 聊天框模型名称旁的实时速率：流式阶段显示估算（~），请求结束显示服务商口径的准确值。 */
export function ComposerGenerationRateBadge({
  store,
  sessionId,
}: {
  store: GenerationRateStore | null | undefined;
  sessionId: string | null;
}) {
  const { intl } = useZCodeIntl();
  const session = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    () =>
      (sessionId ? store?.getState().sessions[sessionId] : undefined) ??
      EMPTY_GENERATION_RATE_SESSION,
    () => EMPTY_GENERATION_RATE_SESSION,
  );
  if (!store || !sessionId) return null;
  if (session.streaming) {
    const tps = formatTps(session.streaming.estimatedTps);
    return (
      <span
        data-generation-rate-badge="streaming"
        data-generation-rate-tps={tps}
        className={cn(BADGE_CLASS_NAME, "opacity-80")}
        title={intl.formatMessage(
          { id: "chat.generationRate.streamingTooltip" },
          { tps },
        )}
        aria-label={intl.formatMessage(
          { id: "chat.generationRate.streamingTooltip" },
          { tps },
        )}
      >
        ~{tps} tok/s
      </span>
    );
  }
  if (!session.lastFinal) return null;
  const tps = formatTps(session.lastFinal.tps);
  const tooltip = formatFinalTooltip(intl, session.lastFinal);
  return (
    <span
      data-generation-rate-badge="final"
      data-generation-rate-tps={tps}
      className={BADGE_CLASS_NAME}
      title={tooltip}
      aria-label={tooltip}
    >
      {tps} tok/s
    </span>
  );
}

function formatFinalTooltip(
  intl: ReturnType<typeof useZCodeIntl>["intl"],
  entry: { outputTokens?: number; timeToFirstTokenMs?: number; tps: number },
): string {
  const parts: string[] = [`${formatTps(entry.tps)} tok/s`];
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
