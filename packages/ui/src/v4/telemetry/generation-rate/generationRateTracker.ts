import {
  ESTIMATED_TOKEN_CHAR_DIVISOR,
  calculateOutputTps,
} from "@zcode/shared";
import type { ConversationTelemetryInput } from "@zcode/shared/zcode-protocol-v4";

// 与扩展宿主 `GENERATION_STREAMING_PUSH_INTERVAL_MS` 同口径：每个请求最多每 500ms 推一次流式估算。
const STREAMING_PUSH_INTERVAL_MS = 500;
const MAX_SESSIONS = 32;
const MAX_TURNS_PER_SESSION = 64;
const MAX_ENTRIES_PER_TURN = 32;

export interface GenerationRateFinal {
  requestId: string;
  tps: number;
  outputTokens?: number;
  timeToFirstTokenMs?: number;
}

export interface GenerationRateStreaming {
  requestId: string;
  estimatedTps: number;
}

export interface GenerationRateSessionState {
  streaming: GenerationRateStreaming | null;
  lastFinal: GenerationRateFinal | null;
  /** key 为 `sourceCommandId ?? turnId`；`sourceCommandId` 与 turnHeader 对齐跨 runtime/product turn。 */
  historyByTurn: Readonly<Record<string, readonly GenerationRateFinal[]>>;
}

export interface GenerationRateSnapshot {
  sessions: Readonly<Record<string, GenerationRateSessionState>>;
}

export const EMPTY_GENERATION_RATE_SESSION: GenerationRateSessionState = {
  streaming: null,
  lastFinal: null,
  historyByTurn: {},
};

export const EMPTY_GENERATION_RATE_SNAPSHOT: GenerationRateSnapshot = {
  sessions: {},
};

interface ActiveStream {
  requestId: string;
  turnId?: string;
  sourceCommandId?: string;
  firstChunkAt?: number;
  chars: number;
  lastPublishAt: number;
}

export interface GenerationRateTrackerOptions {
  onChange?: (snapshot: GenerationRateSnapshot) => void;
}

/**
 * 当前会话的实时生成速率（live-only，仅内存；不落盘、不跨刷新/会话保留）。
 *
 * - 流式估算：只统计主轮请求（`querySource === "main_turn"`），按 `stream.chunk.chunkLength`
 *   除以 `ESTIMATED_TOKEN_CHAR_DIVISOR` 与距本请求首个 chunk 的耗时计算，最多每 500ms 更新。
 * - 准确值：`model.request.metrics` 的 `outputTokens` ÷（`durationMs - timeToFirstContentMs`），
 *   与 `calculateOutputTps`、扩展宿主 `generationPump` 同一口径；失败/重试不发准确值。
 * - 子代理（`parentToolCallId`）和标题、compact 等旁路请求不计入。
 */
export class GenerationRateTracker {
  private snapshot: GenerationRateSnapshot = EMPTY_GENERATION_RATE_SNAPSHOT;
  private readonly activeBySession = new Map<string, ActiveStream>();
  private disposed = false;

  constructor(private readonly options: GenerationRateTrackerOptions = {}) {}

  getSnapshot(): GenerationRateSnapshot {
    return this.snapshot;
  }

  dispose(): void {
    this.disposed = true;
    this.activeBySession.clear();
  }

  handleFact(fact: ConversationTelemetryInput): void {
    if (this.disposed) return;
    if (fact.kind === "model.request.status") {
      this.handleStatus(fact);
      return;
    }
    if (fact.kind === "stream.chunk") {
      this.handleChunk(fact);
      return;
    }
    if (fact.kind === "model.request.metrics") {
      this.handleMetrics(fact);
    }
  }

  private handleStatus(
    fact: Extract<ConversationTelemetryInput, { kind: "model.request.status" }>,
  ): void {
    if (fact.querySource !== "main_turn") return;
    if (fact.status === "model_request_started") {
      this.activeBySession.set(fact.sessionId, {
        requestId: fact.requestId,
        ...(fact.turnId ? { turnId: fact.turnId } : {}),
        ...(fact.sourceCommandId
          ? { sourceCommandId: fact.sourceCommandId }
          : {}),
        chars: 0,
        lastPublishAt: Number.NEGATIVE_INFINITY,
      });
      this.updateSession(fact.sessionId, (current) =>
        current.streaming ? { ...current, streaming: null } : current,
      );
      return;
    }
    const active = this.activeBySession.get(fact.sessionId);
    if (!active || active.requestId !== fact.requestId) return;
    if (fact.status === "model_retry_scheduled") {
      active.firstChunkAt = undefined;
      active.chars = 0;
      active.lastPublishAt = Number.NEGATIVE_INFINITY;
      this.updateSession(fact.sessionId, (current) =>
        current.streaming ? { ...current, streaming: null } : current,
      );
      return;
    }
    if (
      fact.status === "model_request_completed" ||
      fact.status === "model_request_failed"
    ) {
      this.activeBySession.delete(fact.sessionId);
      this.updateSession(fact.sessionId, (current) =>
        current.streaming?.requestId === fact.requestId
          ? { ...current, streaming: null }
          : current,
      );
    }
  }

  private handleChunk(
    fact: Extract<ConversationTelemetryInput, { kind: "stream.chunk" }>,
  ): void {
    if (fact.parentToolCallId) return;
    const active = this.activeBySession.get(fact.sessionId);
    if (!active) return;
    active.firstChunkAt ??= fact.occurredAt;
    active.chars += fact.chunkLength;
    const elapsedMs = fact.occurredAt - active.firstChunkAt;
    if (elapsedMs <= 0) return;
    if (fact.occurredAt - active.lastPublishAt < STREAMING_PUSH_INTERVAL_MS)
      return;
    active.lastPublishAt = fact.occurredAt;
    const estimatedTps =
      (active.chars / ESTIMATED_TOKEN_CHAR_DIVISOR / elapsedMs) * 1000;
    if (!Number.isFinite(estimatedTps) || estimatedTps < 0) return;
    const streaming: GenerationRateStreaming = {
      requestId: active.requestId,
      estimatedTps,
    };
    this.updateSession(fact.sessionId, (current) => ({
      ...current,
      streaming,
    }));
  }

  private handleMetrics(
    fact: Extract<
      ConversationTelemetryInput,
      { kind: "model.request.metrics" }
    >,
  ): void {
    if (fact.querySource !== "main_turn") return;
    const active = this.activeBySession.get(fact.sessionId);
    if (active?.requestId === fact.requestId)
      this.activeBySession.delete(fact.sessionId);
    this.updateSession(fact.sessionId, (current) => {
      const streaming =
        current.streaming?.requestId === fact.requestId
          ? null
          : current.streaming;
      const generationMs =
        fact.timeToFirstContentMs !== undefined &&
        fact.durationMs > fact.timeToFirstContentMs
          ? fact.durationMs - fact.timeToFirstContentMs
          : null;
      const tps = calculateOutputTps(fact.outputTokens, generationMs);
      if (tps === null)
        return streaming === current.streaming
          ? current
          : { ...current, streaming };
      const entry: GenerationRateFinal = {
        requestId: fact.requestId,
        tps,
        ...(fact.outputTokens !== undefined
          ? { outputTokens: fact.outputTokens }
          : {}),
        ...(fact.timeToFirstContentMs !== undefined
          ? { timeToFirstTokenMs: fact.timeToFirstContentMs }
          : {}),
      };
      const historyKey = fact.sourceCommandId ?? fact.turnId;
      let historyByTurn = current.historyByTurn;
      if (historyKey) {
        const existing = historyByTurn[historyKey] ?? [];
        if (!existing.some((item) => item.requestId === fact.requestId)) {
          const nextHistory = {
            ...historyByTurn,
            [historyKey]: [...existing, entry].slice(-MAX_ENTRIES_PER_TURN),
          };
          const keys = Object.keys(nextHistory);
          if (keys.length > MAX_TURNS_PER_SESSION) {
            for (const key of keys) {
              if (key === historyKey) continue;
              delete nextHistory[key];
              if (Object.keys(nextHistory).length <= MAX_TURNS_PER_SESSION)
                break;
            }
          }
          historyByTurn = nextHistory;
        }
      }
      return {
        streaming,
        lastFinal: entry,
        historyByTurn,
      };
    });
  }

  private updateSession(
    sessionId: string,
    updater: (
      current: GenerationRateSessionState,
    ) => GenerationRateSessionState,
  ): void {
    const current =
      this.snapshot.sessions[sessionId] ?? EMPTY_GENERATION_RATE_SESSION;
    const next = updater(current);
    if (next === current) return;
    const sessions: Record<string, GenerationRateSessionState> = {
      ...this.snapshot.sessions,
      [sessionId]: next,
    };
    const keys = Object.keys(sessions);
    if (keys.length > MAX_SESSIONS) {
      for (const key of keys) {
        if (key === sessionId) continue;
        delete sessions[key];
        if (Object.keys(sessions).length <= MAX_SESSIONS) break;
      }
    }
    this.snapshot = { sessions };
    this.options.onChange?.(this.snapshot);
  }
}
