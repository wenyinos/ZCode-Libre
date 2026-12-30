import { describe, expect, it } from "vitest";
import {
  generationRateSignalSchema,
  projectGenerationRateSignal,
} from "../src/zcode-protocol-v4/telemetry.js";

describe("projectGenerationRateSignal", () => {
  it("projects turn.terminal without leaking message or error bodies", () => {
    const projected = projectGenerationRateSignal({
      version: 1,
      kind: "turn.terminal",
      eventId: "ev-1",
      eventSeq: 2,
      occurredAt: 1000,
      sessionId: "s-1",
      sourceCommandId: "cmd-1",
      turnId: "t-1",
      status: "failed",
      errorMessage: "SECRET ERROR DETAIL",
    });
    expect(projected).toEqual({
      version: 1,
      kind: "turn.terminal",
      eventId: "ev-1",
      eventSeq: 2,
      occurredAt: 1000,
      sessionId: "s-1",
      sourceCommandId: "cmd-1",
      turnId: "t-1",
      status: "failed",
    });
    expect(generationRateSignalSchema.safeParse(projected).success).toBe(true);
    expect("errorMessage" in (projected ?? {})).toBe(false);
  });

  it("projects model.request.metrics including queryId and drops unrelated fields", () => {
    const projected = projectGenerationRateSignal({
      version: 1,
      kind: "model.request.metrics",
      eventId: "ev-2",
      eventSeq: 3,
      occurredAt: 2000,
      sessionId: "s-1",
      requestId: "req-1",
      providerId: "p-1",
      modelId: "m-1",
      querySource: "main_turn",
      queryId: "q-1",
      durationMs: 1200,
      timeToFirstContentMs: 200,
      outputTokens: 100,
    });
    expect(projected).toMatchObject({ kind: "model.request.metrics", queryId: "q-1" });
    expect(generationRateSignalSchema.safeParse(projected).success).toBe(true);
  });
});
