import { describe, expect, it } from "vitest";
import {
  GenerationRateTracker,
  resolveTurnGenerationRateAverage,
} from "../src/v4/telemetry/generation-rate/generationRateTracker.js";

describe("GenerationRateTracker", () => {
  it("waits at least 200ms before publishing streaming TPS and clears on turn.terminal", () => {
    let clock = 1_000;
    const tracker = new GenerationRateTracker({ now: () => clock });

    tracker.handleFact({
      version: 1,
      kind: "model.request.status",
      eventId: "e1",
      eventSeq: 1,
      occurredAt: 9999,
      sessionId: "s1",
      turnId: "t1",
      requestId: "r1",
      status: "model_request_started",
      providerId: "p1",
      modelId: "m1",
      transport: "http",
      querySource: "main_turn",
      attempt: 1,
      maxAttempts: 1,
    });

    tracker.handleFact({
      version: 1,
      kind: "stream.chunk",
      eventId: "e2",
      eventSeq: 2,
      occurredAt: 10_000,
      sessionId: "s1",
      turnId: "t1",
      channel: "text",
      chunkLength: 30,
      firstChunk: true,
    });
    expect(tracker.getSnapshot().sessions.s1?.streaming).toBeFalsy();

    // 100ms 不满足首帧 200ms 门槛
    clock = 1_100;
    tracker.handleFact({
      version: 1,
      kind: "stream.chunk",
      eventId: "e3",
      eventSeq: 3,
      occurredAt: 500, // 故意给倒退的服务端时间戳验证本地时钟防漂移
      sessionId: "s1",
      turnId: "t1",
      channel: "text",
      chunkLength: 30,
      firstChunk: false,
    });
    expect(tracker.getSnapshot().sessions.s1?.streaming).toBeFalsy();

    // 250ms 后应发布估算速率
    clock = 1_250;
    tracker.handleFact({
      version: 1,
      kind: "stream.chunk",
      eventId: "e4",
      eventSeq: 4,
      occurredAt: 400,
      sessionId: "s1",
      turnId: "t1",
      channel: "text",
      chunkLength: 30,
      firstChunk: false,
    });
    const session = tracker.getSnapshot().sessions.s1;
    expect(session?.streaming?.elapsedMs).toBe(250);
    expect(resolveTurnGenerationRateAverage(session, "t1")?.includesStreaming).toBe(true);

    // turn.terminal 清理活跃流与 streaming 显示
    tracker.handleFact({
      version: 1,
      kind: "turn.terminal",
      eventId: "e5",
      eventSeq: 5,
      occurredAt: 1_300,
      sessionId: "s1",
      turnId: "t1",
      status: "interrupted",
    });
    expect(tracker.getSnapshot().sessions.s1?.streaming).toBeNull();
  });

  it("evicts activeBySession alongside session LRU", () => {
    let clock = 0;
    const tracker = new GenerationRateTracker({ now: () => clock });
    for (let i = 0; i < 40; i += 1) {
      clock += 1000;
      tracker.handleFact({
        version: 1,
        kind: "model.request.status",
        eventId: `ev-${i}`,
        eventSeq: i,
        occurredAt: clock,
        sessionId: `s-${i}`,
        requestId: `r-${i}`,
        status: "model_request_started",
        providerId: "p",
        modelId: "m",
        transport: "http",
        querySource: "main_turn",
        attempt: 1,
        maxAttempts: 1,
      });
    }
    expect(Object.keys(tracker.getSnapshot().sessions).length).toBeLessThanOrEqual(32);
    // 已淘汰的 s-0 再来 chunk 不应重新激活 streaming
    clock += 1000;
    tracker.handleFact({
      version: 1,
      kind: "stream.chunk",
      eventId: "ev-stale",
      eventSeq: 100,
      occurredAt: clock,
      sessionId: "s-0",
      channel: "text",
      chunkLength: 30,
      firstChunk: true,
    });
    expect(tracker.getSnapshot().sessions["s-0"]).toBeUndefined();
  });
});
