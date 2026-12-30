import { describe, expect, it } from "vitest";
import { OpencodeGoAccountPool } from "../src/model/opencode-go-pool/account-pool.js";
import {
  classifyPoolFailure,
  createOpencodeGoPoolFetch,
  parseRetryAfterMs,
} from "../src/model/opencode-go-pool/pool-fetch.js";

const accounts = [
  { id: "a1", name: "主号", apiKey: "sk-a1" },
  { id: "a2", name: "备号", apiKey: "sk-a2" },
  { id: "a3", name: "停用", apiKey: "sk-a3", enabled: false },
  { id: "a4", name: "空 Key", apiKey: "" },
] as const;

describe("OpencodeGoAccountPool", () => {
  it("轮询分散负载并跳过禁用与空 Key 账号", () => {
    const pool = new OpencodeGoAccountPool();
    const config = { accounts };
    expect(pool.pick("p", config, 0)?.id).toBe("a1");
    expect(pool.pick("p", config, 0)?.id).toBe("a2");
    expect(pool.pick("p", config, 0)?.id).toBe("a1");
  });

  it("冷却中的账号不参与选号，全部冷却时返回 undefined", () => {
    const pool = new OpencodeGoAccountPool();
    const config = { accounts };
    pool.reportFailure("p", "a1", "rate-limit", undefined, 0);
    expect(pool.pick("p", config, 1_000)?.id).toBe("a2");
    pool.reportFailure("p", "a2", "credential", undefined, 0);
    expect(pool.pick("p", config, 1_000)).toBeUndefined();
    // 冷却到期后恢复可用。
    expect(pool.pick("p", config, 16_000)?.id).toBe("a1");
  });

  it("rate-limit 优先使用 Retry-After 并夹取上下限", () => {
    const pool = new OpencodeGoAccountPool();
    const config = { accounts };
    expect(pool.reportFailure("p", "a1", "rate-limit", 60_000, 0)).toBe(60_000);
    expect(pool.reportFailure("p", "a1", "rate-limit", 100, 0)).toBe(1_000);
    expect(pool.reportFailure("p", "a1", "rate-limit", 10 * 60_000, 0)).toBe(5 * 60_000);
  });

  it("成功响应清除冷却", () => {
    const pool = new OpencodeGoAccountPool();
    const config = { accounts };
    pool.reportFailure("p", "a1", "rate-limit", undefined, 0);
    pool.reportSuccess("p", "a1");
    expect(pool.pick("p", config, 1)?.id).toBe("a1");
  });

  it("reset 清空该 Provider 的冷却状态", () => {
    const pool = new OpencodeGoAccountPool();
    const config = { accounts };
    pool.reportFailure("p", "a1", "rate-limit", undefined, 0);
    pool.reset("p");
    expect(pool.cooldownOf("p", "a1", 1)).toBeUndefined();
    expect(pool.pick("p", config, 1)?.id).toBe("a1");
  });
});

describe("pool failure classification", () => {
  it("429 含额度表述按 quota，否则按 rate-limit", () => {
    expect(classifyPoolFailure(429, '{"error":"insufficient quota"}')).toBe("quota");
    expect(classifyPoolFailure(429, "Too many requests")).toBe("rate-limit");
    expect(classifyPoolFailure(429, undefined)).toBe("rate-limit");
  });

  it("401/403 按凭据拒绝，其他状态不冷却", () => {
    expect(classifyPoolFailure(401)).toBe("credential");
    expect(classifyPoolFailure(403)).toBe("credential");
    expect(classifyPoolFailure(500)).toBeUndefined();
  });

  it("Retry-After 支持秒数与 HTTP 日期，并拒绝空白字符串", () => {
    expect(parseRetryAfterMs("2", 0)).toBe(2_000);
    expect(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:03 GMT", 0)).toBe(3_000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("")).toBeUndefined();
    expect(parseRetryAfterMs("   ")).toBeUndefined();
    expect(parseRetryAfterMs("bogus")).toBeUndefined();
  });

  it("429/401/403 时池内立即换号并按协议写鉴权头", async () => {
    const pool = new OpencodeGoAccountPool();
    const seenAuth: string[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuth.push(headers.get("authorization") ?? "");
      if (seenAuth.length === 1) {
        return new Response("too many requests", { status: 429 });
      }
      return new Response("ok", { status: 200 });
    };
    const poolFetch = createOpencodeGoPoolFetch({
      fetch: fetchImpl,
      providerId: "p",
      providerKind: "openai",
      config: { accounts },
      pool,
    });
    const res = await poolFetch("https://example.invalid/v1/responses", {
      method: "POST",
      headers: { "x-api-key": "static-wrong" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    expect(seenAuth).toEqual(["Bearer sk-a1", "Bearer sk-a2"]);

    // anthropic 协议只写 x-api-key，不带 authorization
    const anthropicHeaders: Headers[] = [];
    const anthropicFetch = createOpencodeGoPoolFetch({
      fetch: async (_input, init) => {
        anthropicHeaders.push(new Headers(init?.headers));
        return new Response("ok", { status: 200 });
      },
      providerId: "p-ant",
      providerKind: "anthropic",
      config: { accounts: [{ id: "k1", name: "号", apiKey: "sk-ant" }] },
      pool: new OpencodeGoAccountPool(),
    });
    await anthropicFetch("https://example.invalid/v1/messages", {
      method: "POST",
      headers: { authorization: "Bearer stale" },
      body: "{}",
    });
    expect(anthropicHeaders[0]?.get("x-api-key")).toBe("sk-ant");
    expect(anthropicHeaders[0]?.get("authorization")).toBeNull();
  });
});

describe("account pool diagnostics", () => {
  it("全部冷却时给出原因与剩余时间摘要", () => {
    const pool = new OpencodeGoAccountPool();
    pool.reportFailure("p", "a1", "rate-limit", 10_000, 0);
    pool.reportFailure("p", "a2", "quota", undefined, 0);
    const summary = pool.describeCooldowns("p", 1_000);
    expect(summary.length).toBe(2);
    expect(summary.join("|")).toContain("rate-limit");
    expect(summary.join("|")).toContain("quota");
    expect(summary.join("|")).toContain("剩余");
  });
});
