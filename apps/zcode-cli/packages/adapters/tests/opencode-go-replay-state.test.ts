import { describe, expect, it } from "vitest";
import {
  decideReplay,
  upstreamResponseIdOf,
  replayContentChars,
  replayContentKey,
  replayContextBudget,
} from "../src/model/opencode-go-pool/replay-state.js";

const content = [
  { type: "reasoning", text: "think" },
  { type: "text", text: "answer" },
  { type: "tool-call", id: "t1", name: "Read", arguments: "{}" },
];

function state(overrides: Partial<Parameters<typeof decideReplay>[0]["state"]> = {}) {
  return {
    kind: "opencode-ai",
    version: 1,
    api: "responses",
    model: "deepseek-v4.1-flash",
    provider: "opencode-go",
    contentKey: replayContentKey(content),
    contextChars: replayContentChars(content),
    responseId: "resp_1",
    usageTotalTokens: 1000,
    ...overrides,
  };
}

describe("replayContentKey", () => {
  it("内容不变时哈希稳定，任一文本变化即失效", () => {
    expect(replayContentKey(content)).toBe(replayContentKey([...content]));
    expect(replayContentKey([{ type: "text", text: "changed" }])).not.toBe(
      replayContentKey([{ type: "text", text: "answer" }]),
    );
  });
});

describe("decideReplay", () => {
  it("provider/model/api 与内容全部匹配时允许续接", () => {
    const decision = decideReplay({
      state: state(),
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      api: "responses",
      content,
    });
    expect(decision.ok).toBe(true);
    expect(upstreamResponseIdOf(decision)).toBe("resp_1");
  });

  it("编辑历史内容后降级（不报错）", () => {
    const decision = decideReplay({
      state: state(),
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      api: "responses",
      content: [{ type: "text", text: "edited" }],
    });
    expect(decision).toEqual({ ok: false, reason: "edited assistant content" });
    expect(upstreamResponseIdOf(decision)).toBeUndefined();
  });

  it("切号/切模型或缺少响应 id 时降级", () => {
    const base = {
      state: state(),
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      api: "responses",
      content,
    };
    expect(decideReplay({ ...base, model: "other-model" })).toMatchObject({ ok: false });
    expect(decideReplay({ ...base, state: state({ responseId: undefined }) })).toMatchObject({
      ok: false,
      reason: "missing response id",
    });
  });
});

describe("replayContextBudget", () => {
  it("使用最近一次实测 usage 加增量估算", () => {
    const budget = replayContextBudget({
      systemChars: 100,
      toolsChars: 50,
      messages: [
        { role: "user", content: [{ type: "text", text: "hello" }] },
        { role: "assistant", content, replay: state() },
        { role: "user", content: [{ type: "text", text: "next" }] },
      ],
      provider: "opencode-go",
      model: "deepseek-v4.1-flash",
      api: "responses",
    });
    // 实测 1000 + 增量 "next"(4 字符)/4 = 1
    expect(budget.tokens).toBe(1001);
  });
});
