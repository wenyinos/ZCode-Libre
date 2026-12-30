import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isVendorServiceEnabled,
  setVendorServiceSettingsSnapshot,
  type ApiClient,
} from "@zcode/shared";
import { createCredentialService } from "../src/credential/credentialService.js";
import { createSettingService } from "../src/setting/settingService.js";
import { FeedbackHttpClient } from "../src/feedback/feedbackHttpClient.js";
import { getCredentialsFilePath, setDataBaseDir } from "../src/paths.js";
import { createTelemetryCore } from "../src/telemetry/telemetryCore.js";

const originalHome = process.env.HOME;
const tempDirs: string[] = [];

beforeEach(() => {
  setVendorServiceSettingsSnapshot(null);
});

afterEach(async () => {
  setVendorServiceSettingsSnapshot(null);
  setDataBaseDir(null);
  process.env.HOME = originalHome;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("ZCode-Libre default vendor isolation boundaries", () => {
  it("blocks official account credentials in load, loadMany, and recoverUnreadable without touching mcp:oauth keys", async () => {
    const home = await makeTempDir("libre-cred-boundary-");
    process.env.HOME = home;
    setDataBaseDir(join(home, ".zcode"));
    const file = getCredentialsFilePath();
    const service = createCredentialService();

    await service.save("zcodejwttoken", "official-jwt");
    await service.save("oauth:active_provider", "zai");
    await service.save("oauth:zai:access_token", "will-corrupt");
    await service.save("account-provider:zai", "acct-secret");
    await service.save("mcp:oauth:abc123", "mcp-token");

    // 破坏官方凭据密文以模拟解密失败，验证 recoverUnreadable 不会删掉共享 .zcode 中的官方记录。
    const raw = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
    const originalCorruptValue = "enc:v2:corrupt-ciphertext";
    raw["oauth:zai:access_token"] = originalCorruptValue;
    await writeFile(file, JSON.stringify(raw), "utf8");

    expect(await service.load("zcodejwttoken")).toBeNull();
    expect(await service.load("oauth:active_provider")).toBeNull();
    expect(await service.load("account-provider:zai")).toBeNull();
    expect(await service.load("mcp:oauth:abc123")).toBe("mcp-token");

    const batch = await service.loadMany([
      "zcodejwttoken",
      "oauth:active_provider",
      "account-provider:zai",
      "mcp:oauth:abc123",
    ]);
    expect(batch).toEqual({
      zcodejwttoken: null,
      "oauth:active_provider": null,
      "account-provider:zai": null,
      "mcp:oauth:abc123": "mcp-token",
    });

    // recoverUnreadable 不得删除共享 .zcode 中的官方坏密文。
    expect(await service.recoverUnreadable("oauth:zai:access_token", () => undefined)).toBeNull();
    const persisted = JSON.parse(await readFile(file, "utf8")) as Record<string, string>;
    expect(persisted["oauth:zai:access_token"]).toBe(originalCorruptValue);
  });

  it("refreshes vendor service snapshot immediately on settingService.update()", async () => {
    const home = await makeTempDir("libre-setting-snapshot-");
    process.env.HOME = home;
    setDataBaseDir(join(home, ".zcode"));
    const service = createSettingService();
    expect(isVendorServiceEnabled("feedback")).toBe(false);
    expect(isVendorServiceEnabled("conversationShare")).toBe(false);

    await service.update({ vendorServiceFeedbackEnabled: true });
    expect(isVendorServiceEnabled("feedback")).toBe(true);
    expect(isVendorServiceEnabled("conversationShare")).toBe(false);

    await service.update({ vendorServiceFeedbackEnabled: false });
    expect(isVendorServiceEnabled("feedback")).toBe(false);
  });

  it("blocks feedback requests by default and allows them once user enables feedback", async () => {
    const requestMock = vi.fn<ApiClient["request"]>(async () =>
      new Response(JSON.stringify({ code: 0, data: { access_token: "tok-1" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const client = new FeedbackHttpClient({
      baseUrl: "https://zcode.z.ai",
      apiClient: { request: requestMock } as ApiClient,
    });
    const controller = new AbortController();

    await expect(client.issueAccessToken(controller.signal)).rejects.toThrow(/disabled|关闭/i);
    expect(requestMock).not.toHaveBeenCalled();

    setVendorServiceSettingsSnapshot({ vendorServiceFeedbackEnabled: true });
    await expect(client.issueAccessToken(controller.signal)).resolves.toBe("tok-1");
    expect(requestMock).toHaveBeenCalledTimes(1);
  });

  it("does not report telemetry when ZCODE_TELEMETRY_ENABLED is false even if endpoint is set", async () => {
    const dir = await makeTempDir("libre-telemetry-off-");
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const core = createTelemetryCore({
      homeDir: dir,
      fetchImpl,
      loadAuthorization: async () => null,
      loadUserId: async () => "user-1",
      appVersion: "1.0.0",
      platform: "linux",
      arch: "x64",
      osVersion: "6.0",
      releaseChannel: "stable",
      randomUUID: () => "dev-1",
      resolveZCodeEndpointOrigin: () => "https://zcode.z.ai",
    });
    await core.reportAppLaunch({
      clientLanguage: "zh-CN",
      clientTimezone: "Asia/Shanghai",
      screenResolution: "1920x1080",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
