import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOpencodeGoCatalogService,
  parseOpencodeGoCatalog,
  probeOpencodeGoGateway,
} from "#src/opencode-go-catalog/opencodeGoCatalogService.js";
import {
  disableAutoEnable,
  enableAutoEnable,
  isCatalogModelVisible,
  setCatalogModelVisibility,
  visibleCatalogModels,
} from "#src/opencode-go-catalog/visibility.js";

const catalogBody = {
  data: [
    {
      id: "deepseek-v4.1-flash",
      type: "chat",
      name: "DeepSeek V4.1 Flash",
      limit: { context: 1_000_000, output: 65_536 },
      cost: {
        text: {
          input: { price: 0.5, cache: { read: 0.1, write: 0 } },
          output: { price: 2 },
        },
      },
      modalities: { input: ["text", "image/png"] },
      go: { monthly_usage: { go: 1000 } },
      status: "active",
    },
    {
      id: "free-model",
      type: "chat",
      cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    },
    { id: "embedding-model", type: "embedding" },
    { id: "", type: "chat" },
  ],
};

describe("parseOpencodeGoCatalog", () => {
  it("只保留 type=chat 且有 id 的模型并映射核心字段", () => {
    const models = parseOpencodeGoCatalog(catalogBody);
    expect(models.map((model) => model.id)).toEqual(["deepseek-v4.1-flash", "free-model"]);
    expect(models[0]).toMatchObject({
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      contextWindow: 1_000_000,
      maxTokens: 65_536,
      inputModalities: ["text", "image"],
      goMonthlyUsage: 1000,
      price: { input: 0.5, output: 2, cacheRead: 0.1, cacheWrite: 0 },
      free: false,
    });
    expect(models[1]).toMatchObject({ id: "free-model", free: true });
  });

  it("缺少 data 数组时抛错", () => {
    expect(() => parseOpencodeGoCatalog({})).toThrow("data");
  });
});

describe("OpenCode Go catalog service", () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempCachePath(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "zcode-catalog-test-"));
    tempDirs.push(dir);
    return join(dir, "catalog.json");
  }

  it("成功刷新写缓存并在新鲜期内复用", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(catalogBody), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    let nowMs = 1_000;
    const service = createOpencodeGoCatalogService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheFilePath: await tempCachePath(),
      now: () => nowMs,
    });
    const first = await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
    });
    expect(first.live).toBe(true);
    expect(first.models).toHaveLength(2);
    nowMs += 60_000;
    await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("按 refreshMinutes 覆盖缓存新鲜期", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(catalogBody), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    let nowMs = 1_000;
    const service = createOpencodeGoCatalogService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheFilePath: await tempCachePath(),
      now: () => nowMs,
    });
    await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
      refreshMinutes: 1,
    });
    nowMs += 30_000;
    await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
      refreshMinutes: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    nowMs += 31_000;
    await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
      refreshMinutes: 1,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("刷新失败时保留上次快照并标记过期", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(catalogBody), { status: 200 }))
      .mockRejectedValueOnce(new Error("network down"));
    let nowMs = 1_000;
    const service = createOpencodeGoCatalogService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheFilePath: await tempCachePath(),
      now: () => nowMs,
    });
    await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
    });
    // 默认缓存 60 分钟（对齐参考项目 catalogRefreshMinutes 缺省值）。
    nowMs += 61 * 60_000;
    const stale = await service.getCatalog({
      providerId: "p1",
      baseUrl: "https://opencode.ai/inference/go/v1",
    });
    expect(stale.live).toBe(false);
    expect(stale.error).toContain("network down");
    expect(stale.models).toHaveLength(2);
  });

  it("探测连接返回延迟与模型数，失败时返回错误", async () => {
    const ok = await probeOpencodeGoGateway(
      { baseUrl: "https://opencode.ai/inference/go/v1" },
      {
        fetchImpl: (async () =>
          new Response(JSON.stringify(catalogBody), { status: 200 })) as unknown as typeof fetch,
        now: () => 1_000,
      },
    );
    expect(ok.ok).toBe(true);
    expect(ok.modelCount).toBe(2);
    const failed = await probeOpencodeGoGateway(
      { baseUrl: "https://opencode.ai/inference/go/v1" },
      {
        fetchImpl: (async () => new Response("nope", { status: 502 })) as unknown as typeof fetch,
      },
    );
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe(502);
  });

  it("过期磁盘缓存不会短路在线刷新，并拒绝超过 1 MiB 的响应体", async () => {
    const cacheFile = await tempCachePath();
    await writeFile(
      cacheFile,
      JSON.stringify({
        version: 1,
        sourceUrl: "https://opencode.ai/inference/go/v1",
        models: [{ id: "stale-model", free: false }],
        fetchedAtMs: 0,
      }),
      "utf8",
    );
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(catalogBody), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const service = createOpencodeGoCatalogService({
      fetchImpl: fetchMock as unknown as typeof fetch,
      cacheFilePath: cacheFile,
      now: () => 2 * 60 * 60_000,
    });
    const refreshed = await service.getCatalog({
      providerId: "p-stale",
      baseUrl: "https://opencode.ai/inference/go/v1",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshed.live).toBe(true);
    expect(refreshed.models.map((m) => m.id)).toEqual(["deepseek-v4.1-flash", "free-model"]);

    const oversizedProbe = await probeOpencodeGoGateway(
      { baseUrl: "https://opencode.ai/inference/go/v1" },
      {
        fetchImpl: (async () =>
          new Response("x".repeat(1024 * 1024 + 16), { status: 200 })) as unknown as typeof fetch,
      },
    );
    expect(oversizedProbe.ok).toBe(false);
    expect(oversizedProbe.error).toContain("1 MiB");
  });
});

describe("catalog visibility", () => {
  const models = [{ id: "a" }, { id: "b" }, { id: "old", deprecated: true }];

  it("手动选择优先于弃用与 deferred", () => {
    expect(isCatalogModelVisible(models[2]!, { modelVisibility: { old: true } })).toBe(true);
    expect(isCatalogModelVisible(models[1]!, { deferredModelIds: ["b"] })).toBe(false);
  });

  it("autoEnable 关闭时只显示 knownModelIds", () => {
    const state = { autoEnableNewModels: false, knownModelIds: ["a"] };
    expect(visibleCatalogModels(models, state).map((model) => model.id)).toEqual(["a"]);
  });

  it("关闭时记录完整目录，重新开启时把新增且未手动设置的模型记入 deferred", () => {
    const closed = disableAutoEnable(["a", "b"]);
    expect(closed.knownModelIds).toEqual(["a", "b"]);
    const reopened = enableAutoEnable({
      catalogIds: ["a", "b", "c", "d"],
      state: { ...closed, modelVisibility: { d: true } },
    });
    expect(reopened.knownModelIds).toEqual([]);
    expect(reopened.deferredModelIds).toEqual(["c"]);
  });

  it("手动设置把模型移出 deferred", () => {
    const next = setCatalogModelVisibility({ deferredModelIds: ["c"] }, "c", true);
    expect(next.modelVisibility).toEqual({ c: true });
    expect(next.deferredModelIds).toEqual([]);
  });
});
