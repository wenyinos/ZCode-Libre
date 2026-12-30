import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProviderBalanceService } from "../src/provider-balance/providerBalanceService.js";
import { resolveBalanceVendor } from "../src/provider-balance/vendorBalances.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("resolveBalanceVendor domain boundary", () => {
  it("matches exact domain or subdomain without suffix spoofing", () => {
    expect(resolveBalanceVendor("https://open.bigmodel.cn/api/paas/v4")).toBe("glm-cn");
    expect(resolveBalanceVendor("https://evilbigmodel.cn/api/paas/v4")).toBeNull();
    expect(resolveBalanceVendor("https://fakez.ai/v1")).toBeNull();
    expect(resolveBalanceVendor("https://opencode.ai/zen/go/v1")).toBe("opencode-go");
    expect(resolveBalanceVendor("https://evilopencode.ai/zen/go/v1")).toBeNull();
    expect(resolveBalanceVendor("https://opencode.ai/zen/v1")).toBeNull();
  });
});

describe("createProviderBalanceService", () => {
  it("keeps pool account order and isolates proxy failures per entry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "zcode-balance-"));
    tempDirs.push(dir);
    const configFile = join(dir, "personal-providers.json");
    await writeFile(
      configFile,
      JSON.stringify({
        schemaVersion: 1,
        config: {
          providerConfigRules: {
            providerRules: [
              {
                providerId: "go-bad-proxy",
                providerName: "Bad Proxy",
                config: {
                  group: "standard-personal",
                  access: {
                    type: "opencode-go-pool",
                    // 通过 schema 校验（socks5:），但在运行时因缺少端口触发代理层报错，验证单账号故障隔离。
                    proxyUrl: "socks5://127.0.0.1",
                    accounts: [
                      { id: "a1", name: "号1", apiKey: "sk-1" },
                      { id: "a2", name: "号2", apiKey: "sk-2" },
                    ],
                  },
                  api: { type: "openai-chat-completions", baseUrl: "https://opencode.ai/zen/go/v1" },
                },
              },
              {
                providerId: "ds-ok",
                providerName: "DeepSeek",
                config: {
                  group: "standard-personal",
                  access: { type: "api-key", apiKey: "sk-ds" },
                  api: { type: "openai-chat-completions", baseUrl: "https://api.deepseek.com" },
                },
              },
            ],
          },
          modelConfigRules: {
            providerModelRules: [],
            manualProviderModelRules: [],
          },
        },
      }),
      "utf8",
    );

    const fetchImpl = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          balance_infos: [{ currency: "CNY", total_balance: "12.34" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const service = createProviderBalanceService({ configFilePath: configFile, fetchImpl });
    const snapshot = await service.getSnapshot();

    expect(snapshot.entries).toHaveLength(3);
    expect(snapshot.entries[0]?.providerId).toBe("go-bad-proxy");
    expect(snapshot.entries[0]?.providerName).toContain("号1");
    expect(snapshot.entries[0]?.error).toBeTruthy();
    expect(snapshot.entries[1]?.providerId).toBe("go-bad-proxy");
    expect(snapshot.entries[1]?.providerName).toContain("号2");
    expect(snapshot.entries[1]?.error).toBeTruthy();
    expect(snapshot.entries[2]?.providerId).toBe("ds-ok");
    expect(snapshot.entries[2]?.balances?.[0]?.total).toBe(12.34);
  });
});
