import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import {
  classifyWebRemoteControlLocalAddress,
  createWebRemoteControlLocalRelay,
  type WebRemoteControlLocalRelay,
} from "../src/main/webRemoteControlLocalRelay.js";

const logger = { info() {}, warn() {}, error() {} };
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function startRelay(pairCode = "123456"): Promise<WebRemoteControlLocalRelay> {
  const assetsDir = mkdtempSync(join(tmpdir(), "zcode-local-relay-"));
  writeFileSync(
    join(assetsDir, "index.html"),
    "<!doctype html><html><head></head><body>ok</body></html>",
  );
  const relay = await createWebRemoteControlLocalRelay({
    assetsDir,
    deviceMid: "test-device",
    pairCode,
    port: 0,
    logger,
  });
  cleanups.push(async () => {
    await relay.close();
    rmSync(assetsDir, { recursive: true, force: true });
  });
  return relay;
}

function tokenRequest(
  relay: WebRemoteControlLocalRelay,
  body: Record<string, unknown>,
  sessionToken?: string,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${relay.port}/api/v1/remote/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function readTokenData(response: Response): Promise<{
  token: string;
  sessionToken?: string;
}> {
  const body = (await response.json()) as {
    data: { token: string; sessionToken?: string };
  };
  return body.data;
}

function connect(
  relay: WebRemoteControlLocalRelay,
  token: string,
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(
      `ws://127.0.0.1:${relay.port}/api/v1/remote/ws2?token=${token}`,
    );
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function nextMessage(socket: WebSocket, type: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error(`timed out waiting for ${type}`));
    }, 3_000);
    const onMessage = (data: WebSocket.RawData) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      if (message.type !== type) return;
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(message);
    };
    socket.on("message", onMessage);
  });
}

describe("webRemoteControlLocalRelay addresses", () => {
  it("classifies physical, ZeroTier, virtual and public addresses", () => {
    expect(classifyWebRemoteControlLocalAddress("wlp0s20f3", "192.168.8.110")).toBe(
      "physical",
    );
    expect(classifyWebRemoteControlLocalAddress("enp3s0", "10.0.0.5")).toBe(
      "physical",
    );
    expect(classifyWebRemoteControlLocalAddress("ztwdjpjed2", "192.168.192.10")).toBe(
      "zerotier",
    );
    expect(classifyWebRemoteControlLocalAddress("docker0", "172.17.0.1")).toBe(
      "virtual",
    );
    expect(classifyWebRemoteControlLocalAddress("tailscale0", "100.100.1.2")).toBe(
      "virtual",
    );
    expect(classifyWebRemoteControlLocalAddress("eth0", "203.0.113.9")).toBe(
      "public",
    );
  });
});

describe("webRemoteControlLocalRelay", () => {
  it("allows a second device to pair with the same code and revokes on stop", async () => {
    const relay = await startRelay();
    const first = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    expect(first.status).toBe(200);
    const firstSession = (await readTokenData(first)).sessionToken;
    expect(firstSession).toBeTruthy();

    // 第二台手机用同一二维码配对；配对码在远控生命周期内有效。
    const second = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    expect(second.status).toBe(200);
    const secondSession = (await readTokenData(second)).sessionToken;
    expect(secondSession).toBeTruthy();
    expect(secondSession).not.toBe(firstSession);

    relay.revokeAll();
    expect(
      (await tokenRequest(relay, { role: "terminal" }, firstSession)).status,
    ).toBe(401);
    expect(
      (await tokenRequest(relay, { role: "terminal" }, secondSession)).status,
    ).toBe(401);
  });

  it("exchanges a session token for a relay token", async () => {
    const relay = await startRelay();
    const paired = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    const { sessionToken } = await readTokenData(paired);
    const next = await tokenRequest(relay, { role: "terminal" }, sessionToken);
    expect(next.status).toBe(200);
    expect((await readTokenData(next)).token).toBeTruthy();
  });

  it("blocks the source after five wrong pair codes", async () => {
    const relay = await startRelay();
    for (let index = 0; index < 5; index += 1) {
      const response = await tokenRequest(relay, {
        role: "terminal",
        pairCode: "000000",
      });
      expect(response.status).toBe(401);
    }
    expect(
      (await tokenRequest(relay, { role: "terminal", pairCode: "000000" })).status,
    ).toBe(429);
    expect(
      (await tokenRequest(relay, { role: "terminal", pairCode: "123456" })).status,
    ).toBe(429);
  });

  it("revokeAll invalidates session tokens and closes pairing until openPairing", async () => {
    const relay = await startRelay();
    const paired = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    const { sessionToken } = await readTokenData(paired);
    relay.revokeAll();
    expect((await tokenRequest(relay, { role: "terminal" }, sessionToken)).status).toBe(
      401,
    );
    expect(
      (await tokenRequest(relay, { role: "terminal", pairCode: "123456" })).status,
    ).toBe(401);
    relay.openPairing();
    expect(
      (await tokenRequest(relay, { role: "terminal", pairCode: "123456" })).status,
    ).toBe(200);
  });

  it("isolates device and terminal tokens and enforces security headers/body limits", async () => {
    const relay = await startRelay();
    // pairCode 不允许申请 device role
    expect(
      (await tokenRequest(relay, { role: "device", pairCode: "123456" })).status,
    ).toBe(403);
    // 配对拿到 terminal token，不能换取 device role 一次性 token
    const paired = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    const { sessionToken } = await readTokenData(paired);
    expect(
      (await tokenRequest(relay, { role: "device" }, sessionToken)).status,
    ).toBe(401);
    // 非 JSON Content-Type 返回 415
    const badCt = await fetch(`http://127.0.0.1:${relay.port}/api/v1/remote/token`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ role: "terminal", pairCode: "123456" }),
    });
    expect(badCt.status).toBe(415);
    // 跨站 Origin 返回 403
    const badOrigin = await fetch(`http://127.0.0.1:${relay.port}/api/v1/remote/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ role: "terminal", pairCode: "123456" }),
    });
    expect(badOrigin.status).toBe(403);
    // 超过 64 KiB body 返回 413
    const oversized = await fetch(`http://127.0.0.1:${relay.port}/api/v1/remote/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: "terminal", pad: "a".repeat(70 * 1024) }),
    });
    expect(oversized.status).toBe(413);
    // 路径穿越返回 403/404
    const traversal = await fetch(`http://127.0.0.1:${relay.port}/remote/v4/../../etc/passwd`);
    expect([403, 404]).toContain(traversal.status);
  });

  it("preserves active pair failure block across refreshPairing and hot-updates preferred address", async () => {
    const relay = await startRelay();
    for (let i = 0; i < 5; i += 1) {
      await tokenRequest(relay, { role: "terminal", pairCode: "000000" });
    }
    const nextCode = relay.refreshPairing();
    expect(
      (await tokenRequest(relay, { role: "terminal", pairCode: nextCode })).status,
    ).toBe(429);
    // 热更新地址不应关闭本地回环监听
    const beforePort = relay.port;
    const beforeLocal = relay.localOrigin;
    relay.setPreferredAddress(null);
    expect(relay.port).toBe(beforePort);
    expect(relay.localOrigin).toBe(beforeLocal);
    expect(relay.localRelayWsUrl).toContain("127.0.0.1");
  });

  it("replaces the previous terminal with KICKED", async () => {
    const relay = await startRelay();
    const deviceToken = await readTokenData(
      await tokenRequest(relay, { role: "device" }, relay.sessionToken),
    );
    const device = await connect(relay, deviceToken.token);
    device.send(
      JSON.stringify({ type: "auth_init", device_sid: relay.deviceSid }),
    );
    await nextMessage(device, "auth_ack");

    const paired = await tokenRequest(relay, { role: "terminal", pairCode: "123456" });
    const { sessionToken } = await readTokenData(paired);
    const firstToken = await readTokenData(
      await tokenRequest(relay, { role: "terminal" }, sessionToken),
    );
    const first = await connect(relay, firstToken.token);
    first.send(
      JSON.stringify({ type: "auth_init", device_sid: relay.deviceSid }),
    );
    await nextMessage(first, "auth_ack");

    const kicked = nextMessage(first, "error");
    const secondToken = await readTokenData(
      await tokenRequest(relay, { role: "terminal" }, sessionToken),
    );
    const second = await connect(relay, secondToken.token);
    second.send(
      JSON.stringify({ type: "auth_init", device_sid: relay.deviceSid }),
    );
    await nextMessage(second, "auth_ack");

    expect((await kicked).code).toBe("KICKED");
    for (const socket of [device, first, second]) socket.close();
  });

  it("reuses a persisted device sid", async () => {
    const assetsDir = mkdtempSync(join(tmpdir(), "zcode-local-relay-"));
    writeFileSync(join(assetsDir, "index.html"), "<html></html>");
    const relay = await createWebRemoteControlLocalRelay({
      assetsDir,
      deviceMid: "test-device",
      pairCode: "123456",
      port: 0,
      deviceSid: "local_persisted_sid",
      logger,
    });
    cleanups.push(async () => {
      await relay.close();
      rmSync(assetsDir, { recursive: true, force: true });
    });
    expect(relay.deviceSid).toBe("local_persisted_sid");
  });

  it("generates a random pair code and rotates it on refresh", async () => {
    const assetsDir = mkdtempSync(join(tmpdir(), "zcode-local-relay-"));
    writeFileSync(join(assetsDir, "index.html"), "<html></html>");
    const relay = await createWebRemoteControlLocalRelay({
      assetsDir,
      deviceMid: "test-device",
      port: 0,
      logger,
    });
    cleanups.push(async () => {
      await relay.close();
      rmSync(assetsDir, { recursive: true, force: true });
    });
    expect(relay.pairCode).toMatch(/^\d{6}$/);
    const before = relay.pairCode;
    const next = relay.refreshPairing();
    expect(next).toMatch(/^\d{6}$/);
    expect(next).not.toBe(before);
    expect(relay.pairCode).toBe(next);
  });
});
