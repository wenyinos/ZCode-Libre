/* eslint-disable max-lines -- 局域网内置 Relay V2 集中维护 HTTP 配对、安全校验、静态托管、地址热更新与 WS 生命周期。 */
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import type {
  WebRemoteControlLocalAddress,
  WebRemoteControlLocalAddressKind,
} from "@zcode/shared";
import {
  parseWebRemoteControlRelayV2HttpRequest,
  parseWebRemoteControlRelayV2OutgoingMessage,
  WEB_REMOTE_CONTROL_RELAY_V2_HTTP,
  WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH,
  type WebRemoteControlRelayV2Device,
  type WebRemoteControlRelayV2IncomingMessage,
  type WebRemoteControlRelayV2Meta,
  type WebRemoteControlRelayV2Role,
} from "@zcode/shared/web-remote-relay";

// 上游 v4.2 的 Chrome 扩展桥占用 47821–47824（CHROME_EXTENSION_BRIDGE_PORTS），
// 与旧端口 47821 冲突导致 EADDRINUSE；本地远控固定使用 47825。
const LOCAL_RELAY_PORT = 47825;
export const WEB_REMOTE_CONTROL_LOCAL_RELAY_PORT = LOCAL_RELAY_PORT;
const TOKEN_TTL_MS = 60_000;
const MAX_MESSAGE_BYTES = 1_048_576;
const MAX_BODY_BYTES = 64 * 1024;
const BODY_READ_TIMEOUT_MS = 10_000;
const AUTH_INIT_TIMEOUT_MS = 10_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PENDING_TOKENS = 256;
const MAX_TERMINAL_SESSION_TOKENS = 64;
const MAX_PAIR_FAILURE_ENTRIES = 1_024;
const REMOTE_ROUTE = "/remote/v4";
const HASHED_ASSET_PATTERN = /-[a-zA-Z0-9_-]{8,}\.(?:js|mjs|css|woff2?|png|jpe?g|svg|wasm)$/;

interface LocalRelayConnection {
  id: string;
  socket: WebSocket;
  role: WebRemoteControlRelayV2Role;
  deviceSid?: string;
  terminalSid: string;
  meta: WebRemoteControlRelayV2Meta;
  alive: boolean;
  authTimer?: ReturnType<typeof setTimeout>;
}

export interface WebRemoteControlLocalRelayOptions {
  assetsDir: string;
  deviceMid: string;
  /** 固定配对码（调试用）；缺失时每次启动随机生成 6 位数字。 */
  pairCode?: string;
  port?: number;
  host?: string;
  /** 已持久化的本地设备 SID；缺失时生成新值，保证桌面重启后手机旧链接仍可认证。 */
  deviceSid?: string;
  /** 二维码使用的首选地址（如 ZeroTier 的 192.168.192.10）；缺失时按网卡优先级选择。 */
  preferredAddress?: string;
  /** 是否允许显式选中公网地址；自动选择永远不选公网地址。 */
  allowPublicAddress?: boolean;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

export interface WebRemoteControlLocalRelay {
  /** 当前二维码与手机访问使用的源，形如 http://192.168.8.110:47825。 */
  readonly origin: string;
  /** 桌面端本地直连 relay 的固定回环源，切换网卡地址不影响桌面自连。 */
  readonly localOrigin: string;
  readonly port: number;
  /** 全部可用 IPv4 地址（含 ZeroTier），实时查询，按优先级排序；监听覆盖所有网卡。 */
  readonly addresses: WebRemoteControlLocalAddress[];
  /** 当前对外二维码对应的 WS 地址。 */
  readonly relayWsUrl: string;
  /** 桌面端本地直连使用的回环 WS 地址。 */
  readonly localRelayWsUrl: string;
  readonly remoteUrl: string;
  readonly deviceSid: string;
  /** 当前配对码；refreshPairing() 后变化。 */
  readonly pairCode: string;
  /** 生成新的随机配对码，撤销所有手机 sessionToken 与连接；device 端不受影响。 */
  refreshPairing(): string;
  /** 热更新二维码首选地址，不关闭或重启监听端口；返回生效的 IPv4 地址。 */
  setPreferredAddress(address: string | null, options?: { allowPublic?: boolean }): string;
  /** 打开配对开关（用于停止远控后再次启动时恢复扫码配对）。 */
  openPairing(): void;
  /** 桌面 device 端使用的稳定会话 token；手机端配对成功后获得独立 terminalSessionToken。 */
  readonly sessionToken: string;
  /** 停止远控：撤销全部 token、配对开关与已配对连接，但保留监听端口。 */
  revokeAll(): void;
  close(): Promise<void>;
}

/** 使用常量时间比较，避免时序侧信道泄露 token 或配对码。 */
function safeEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
}

function hasTerminalSessionToken(tokens: Set<string>, candidate: string): boolean {
  let matched = false;
  for (const token of tokens) {
    if (safeEqual(token, candidate)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * 局域网模式的最小 Relay V2 实现。
 *
 * 与云端 relay 的差异只在鉴权与地址来源：device/terminal 配对、一次性 token、
 * auth_init/pair_status/data 透传和 owner 替换语义保持与 Relay V2 一致，
 * 这样手机页面的 transport 与 bridge 不需要任何分支。
 */
export function createWebRemoteControlLocalRelay(
  options: WebRemoteControlLocalRelayOptions,
): Promise<WebRemoteControlLocalRelay> {
  const now = Date.now;
  const assetsRoot = realpathSync(resolve(options.assetsDir));
  const deviceSid =
    options.deviceSid?.trim() ||
    `local_${randomBytes(12).toString("hex")}`;
  const createdAt = Math.floor(now() / 1000);
  let activePairCode = options.pairCode?.trim() || generatePairCode();
  let preferredAddress = options.preferredAddress?.trim() || undefined;
  let allowPublicAddress = Boolean(options.allowPublicAddress);
  let pairingOpen = true;

  const tokens = new Map<
    string,
    { role: WebRemoteControlRelayV2Role; expiresAt: number }
  >();
  // 严格隔离 device 与 terminal token：手机端永远无法借 terminalSessionToken 或 pairCode 冒充桌面 device。
  let deviceSessionToken = randomBytes(24).toString("base64url");
  const terminalSessionTokens = new Set<string>();
  const pairFailures = new Map<
    string,
    { count: number; blockedUntil: number }
  >();
  const connections = new Set<LocalRelayConnection>();
  const owners = new Map<
    string,
    Partial<Record<WebRemoteControlRelayV2Role, LocalRelayConnection>>
  >();
  const wsServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
  });
  let closed = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  function resolvePort(): number {
    const address = server.address();
    return typeof address === "object" && address
      ? address.port
      : (options.port ?? LOCAL_RELAY_PORT);
  }

  function resolveEffectiveAddress(): string {
    return selectLanAddress(preferredAddress, allowPublicAddress);
  }

  function resolveOrigin(): string {
    return `http://${resolveEffectiveAddress()}:${resolvePort()}`;
  }

  function resolveLocalOrigin(): string {
    return `http://127.0.0.1:${resolvePort()}`;
  }

  function pruneExpiredTokens(): void {
    const current = now();
    for (const [key, entry] of tokens) {
      if (entry.expiresAt <= current) {
        tokens.delete(key);
      }
    }
    while (tokens.size >= MAX_PENDING_TOKENS) {
      const oldestKey = tokens.keys().next().value;
      if (oldestKey === undefined) break;
      tokens.delete(oldestKey);
    }
  }

  function addTerminalSessionToken(token: string): void {
    if (terminalSessionTokens.size >= MAX_TERMINAL_SESSION_TOKENS) {
      const oldest = terminalSessionTokens.values().next().value;
      if (oldest !== undefined) terminalSessionTokens.delete(oldest);
    }
    terminalSessionTokens.add(token);
  }

  function pruneExpiredPairFailures(): void {
    const current = now();
    for (const [key, entry] of pairFailures) {
      if (entry.blockedUntil > 0 && entry.blockedUntil <= current) {
        pairFailures.delete(key);
      }
    }
    while (pairFailures.size >= MAX_PAIR_FAILURE_ENTRIES) {
      const oldestKey = pairFailures.keys().next().value;
      if (oldestKey === undefined) break;
      pairFailures.delete(oldestKey);
    }
  }

  function clearConnectionTimers(connection: LocalRelayConnection): void {
    if (connection.authTimer) {
      clearTimeout(connection.authTimer);
      connection.authTimer = undefined;
    }
  }

  function deviceView(): WebRemoteControlRelayV2Device {
    const deviceConn = owners.get(deviceSid)?.device;
    const online = Boolean(deviceConn);
    const meta = deviceConn && Object.keys(deviceConn.meta).length > 0
      ? deviceConn.meta
      : online
        ? { name: options.deviceMid, platform: process.platform }
        : {};
    return {
      device_sid: deviceSid,
      device_mid: options.deviceMid,
      online,
      created_at: createdAt,
      meta,
    };
  }

  function send(
    connection: LocalRelayConnection,
    message: WebRemoteControlRelayV2IncomingMessage,
  ) {
    if (connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(JSON.stringify(message));
    }
  }

  function peer(
    connection: LocalRelayConnection,
  ): LocalRelayConnection | undefined {
    if (!connection.deviceSid) return undefined;
    const roles = owners.get(connection.deviceSid);
    return roles?.[connection.role === "device" ? "terminal" : "device"];
  }

  function reply(
    response: ServerResponse,
    status: number,
    data?: unknown,
    code = 0,
    msg = "",
  ) {
    if (response.headersSent) return;
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
    });
    response.end(
      JSON.stringify({ code, msg, ...(data === undefined ? {} : { data }) }),
    );
  }

  function isAllowedHostHeader(hostHeader: string | undefined): boolean {
    if (!hostHeader) return true;
    try {
      const parsed = new URL(`http://${hostHeader}`);
      const host = parsed.hostname.toLowerCase();
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]") {
        return true;
      }
      if (isPrivateIpv4(host)) return true;
      const bareHost = host.replace(/^\[|\]$/g, "");
      if (bareHost === resolveEffectiveAddress().toLowerCase()) return true;
      return listWebRemoteControlLocalAddresses().some(
        (item) => item.address.toLowerCase() === bareHost,
      );
    } catch {
      return false;
    }
  }

  function isAllowedOriginHeader(request: IncomingMessage): boolean {
    const originHeader = request.headers.origin;
    if (!originHeader) return true;
    const hostHeader = request.headers.host;
    if (!hostHeader) return false;
    try {
      const originUrl = new URL(originHeader);
      const expected = new URL(`http://${hostHeader}`);
      return originUrl.host === expected.host && originUrl.protocol === "http:";
    } catch {
      return false;
    }
  }

  async function readBody(
    request: IncomingMessage,
  ): Promise<{ ok: true; value: unknown } | { ok: false; status: number; msg: string }> {
    return new Promise((resolveResult) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveResult({ ok: false, status: 408, msg: "request timeout" });
      }, BODY_READ_TIMEOUT_MS);

      const cleanup = () => {
        clearTimeout(timer);
        request.off("data", onData);
        request.off("end", onEnd);
        request.off("error", onError);
      };

      const onData = (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > MAX_BODY_BYTES) {
          settled = true;
          cleanup();
          resolveResult({ ok: false, status: 413, msg: "payload too large" });
          request.resume();
          return;
        }
        chunks.push(buf);
      };

      const onEnd = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const text = Buffer.concat(chunks).toString("utf8");
        if (!text) {
          resolveResult({ ok: true, value: {} });
          return;
        }
        try {
          resolveResult({ ok: true, value: JSON.parse(text) });
        } catch {
          resolveResult({ ok: false, status: 400, msg: "invalid json" });
        }
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolveResult({ ok: false, status: 400, msg: "read error" });
      };

      request.on("data", onData);
      request.on("end", onEnd);
      request.on("error", onError);
    });
  }

  function isPrivateSource(address: string | undefined): boolean {
    if (!address) return false;
    const ip = address.replace(/^::ffff:/i, "");
    if (ip === "127.0.0.1" || ip === "::1") return true;
    return isPrivateIpv4(ip);
  }

  function isAllowedSource(address: string | undefined): boolean {
    if (isPrivateSource(address)) return true;
    // 用户二次确认选中公网地址后放行非空来源；仍受 Host/Origin/配对码与限流保护。
    if (allowPublicAddress && preferredAddress && address) {
      return true;
    }
    return false;
  }

  function serveStatic(
    method: string | undefined,
    pathname: string,
    response: ServerResponse,
  ) {
    if (method !== "GET" && method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" });
      response.end("method not allowed");
      return;
    }
    const relative =
      pathname === REMOTE_ROUTE || pathname === `${REMOTE_ROUTE}/`
        ? "/index.html"
        : pathname.startsWith(`${REMOTE_ROUTE}/`)
          ? pathname.slice(REMOTE_ROUTE.length)
          : null;
    if (!relative) {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    const normalized = normalize(relative).replace(/^(\.\.[/\\])+/, "");
    let candidate = join(assetsRoot, normalized);
    if (candidate !== assetsRoot && !candidate.startsWith(`${assetsRoot}/`) && !candidate.startsWith(`${assetsRoot}\\`)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }
    let resolvedPath: string;
    try {
      const exists = existsSync(candidate) && !statSync(candidate).isDirectory();
      if (!exists) {
        if (extname(normalized)) {
          response.writeHead(404);
          response.end("not found");
          return;
        }
        candidate = join(assetsRoot, "index.html");
      }
      resolvedPath = realpathSync(candidate);
      if (
        resolvedPath !== assetsRoot &&
        !resolvedPath.startsWith(`${assetsRoot}/`) &&
        !resolvedPath.startsWith(`${assetsRoot}\\`)
      ) {
        response.writeHead(403);
        response.end("forbidden");
        return;
      }
      const stats = statSync(resolvedPath);
      if (!stats.isFile()) {
        response.writeHead(404);
        response.end("not found");
        return;
      }
    } catch {
      response.writeHead(404);
      response.end("not found");
      return;
    }
    const type = mimeType(resolvedPath);
    const cacheControl =
      extname(resolvedPath).toLowerCase() === ".html"
        ? "no-store"
        : HASHED_ASSET_PATTERN.test(resolvedPath)
          ? "public, max-age=31536000, immutable"
          : "no-cache";
    response.writeHead(200, {
      "Content-Type": type,
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    });
    if (method === "HEAD") {
      response.end();
      return;
    }
    const stream = createReadStream(resolvedPath);
    stream.on("error", () => {
      if (!response.headersSent) {
        response.writeHead(500);
        response.end("internal error");
      } else {
        response.destroy();
      }
    });
    response.on("close", () => {
      stream.destroy();
    });
    stream.pipe(response);
  }

  const server = createServer(async (request, response) => {
    const source = request.socket.remoteAddress;
    if (!isAllowedSource(source)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }
    if (!isAllowedHostHeader(request.headers.host)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }
    if (!isAllowedOriginHeader(request)) {
      response.writeHead(403);
      response.end("forbidden");
      return;
    }
    const url = new URL(request.url ?? "/", "http://localhost");
    if (request.method === "OPTIONS") {
      const origin = request.headers.origin;
      const headers: Record<string, string> = {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
      };
      if (origin) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers.Vary = "Origin";
      }
      response.writeHead(204, headers);
      response.end();
      return;
    }
    if (!url.pathname.startsWith("/api/v1/remote")) {
      serveStatic(request.method, url.pathname, response);
      return;
    }

    let body: unknown = {};
    if (request.method === "POST") {
      const contentType = request.headers["content-type"] ?? "";
      if (!contentType.toLowerCase().includes("application/json")) {
        reply(response, 415, undefined, 415, "unsupported media type");
        return;
      }
      const bodyResult = await readBody(request);
      if (!bodyResult.ok) {
        reply(response, bodyResult.status, undefined, bodyResult.status, bodyResult.msg);
        return;
      }
      body = bodyResult.value;
    }

    const authorization = request.headers.authorization
      ?.match(/^Bearer (.+)$/i)?.[1]
      ?.trim();
    const bodyRecord =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : undefined;
    const pairCode =
      typeof bodyRecord?.pairCode === "string"
        ? bodyRecord.pairCode.trim()
        : undefined;
    const sourceKey = source ?? "unknown";

    if (
      url.pathname === WEB_REMOTE_CONTROL_RELAY_V2_HTTP.token.path &&
      request.method === "POST"
    ) {
      const parsed = parseWebRemoteControlRelayV2HttpRequest("token", body);
      const roleFromPairCode = pairCode
        ? parseWebRemoteControlRelayV2HttpRequest("token", {
            role: bodyRecord?.role,
          })
        : null;
      if (!parsed && !roleFromPairCode) {
        reply(response, 400, undefined, 3001, "parameter error");
        return;
      }
      if (pairCode) {
        if (!pairingOpen) {
          reply(response, 401, undefined, 401, "pairing closed");
          return;
        }
        // 安全边界：pairCode 只允许换取 terminal token，绝不允许冒充桌面 device。
        if (roleFromPairCode?.role !== "terminal") {
          reply(response, 403, undefined, 403, "forbidden role");
          return;
        }
        // 配对码路径：连续失败按来源暂停，避免暴力猜测；成功后签发独立 terminalSessionToken。
        pruneExpiredPairFailures();
        const failure = pairFailures.get(sourceKey);
        if (failure && failure.blockedUntil > now()) {
          reply(response, 429, undefined, 429, "too many attempts");
          return;
        }
        if (!safeEqual(pairCode, activePairCode)) {
          const count = (failure?.count ?? 0) + 1;
          pairFailures.set(sourceKey, {
            count: count >= 5 ? 0 : count,
            blockedUntil: count >= 5 ? now() + 60_000 : 0,
          });
          reply(response, 401, undefined, 401, "pairing failed");
          return;
        }
        pairFailures.delete(sourceKey);
        const sessionToken = randomBytes(24).toString("base64url");
        addTerminalSessionToken(sessionToken);
        pruneExpiredTokens();
        const token = randomBytes(16).toString("base64url");
        tokens.set(token, {
          role: "terminal",
          expiresAt: now() + TOKEN_TTL_MS,
        });
        response.setHeader("Cache-Control", "no-store");
        reply(response, 200, {
          token,
          expires_in: TOKEN_TTL_MS / 1_000,
          sessionToken,
        });
        return;
      }
      const role = parsed!.role;
      const authorized =
        role === "device"
          ? Boolean(authorization && safeEqual(authorization, deviceSessionToken))
          : Boolean(authorization && hasTerminalSessionToken(terminalSessionTokens, authorization));
      if (!authorized) {
        reply(response, 401, undefined, 401, "unauthorized");
        return;
      }
      pruneExpiredTokens();
      const token = randomBytes(16).toString("base64url");
      tokens.set(token, {
        role,
        expiresAt: now() + TOKEN_TTL_MS,
      });
      response.setHeader("Cache-Control", "no-store");
      reply(response, 200, { token, expires_in: TOKEN_TTL_MS / 1_000 });
      return;
    }

    const isDeviceAuth = Boolean(authorization && safeEqual(authorization, deviceSessionToken));
    const isTerminalAuth = Boolean(
      authorization && hasTerminalSessionToken(terminalSessionTokens, authorization),
    );
    if (!isDeviceAuth && !isTerminalAuth) {
      reply(response, 401, undefined, 401, "unauthorized");
      return;
    }
    if (
      url.pathname === WEB_REMOTE_CONTROL_RELAY_V2_HTTP.register.path &&
      request.method === "POST"
    ) {
      if (!isDeviceAuth) {
        reply(response, 403, undefined, 403, "forbidden");
        return;
      }
      const parsed = parseWebRemoteControlRelayV2HttpRequest("register", body);
      if (!parsed) {
        reply(response, 400, undefined, 3001, "parameter error");
        return;
      }
      reply(response, 200, deviceView());
      return;
    }
    if (
      url.pathname === WEB_REMOTE_CONTROL_RELAY_V2_HTTP.list.path &&
      request.method === "GET"
    ) {
      reply(response, 200, [deviceView()]);
      return;
    }
    if (
      url.pathname === WEB_REMOTE_CONTROL_RELAY_V2_HTTP.delete.path &&
      request.method === "POST"
    ) {
      if (!isDeviceAuth) {
        reply(response, 403, undefined, 403, "forbidden");
        return;
      }
      reply(response, 200);
      return;
    }
    reply(response, 404);
  });

  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const source = request.socket.remoteAddress;
    if (!isAllowedSource(source) || !isAllowedHostHeader(request.headers.host) || !isAllowedOriginHeader(request)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const token = url.searchParams.get("token") ?? "";
    const identity = tokens.get(token);
    if (
      url.pathname !== WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH ||
      !identity ||
      identity.expiresAt <= now()
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    tokens.delete(token);
    wsServer.handleUpgrade(request, socket, head, (ws) => {
      const connection: LocalRelayConnection = {
        id: randomUUID(),
        socket: ws,
        role: identity.role,
        terminalSid:
          identity.role === "terminal"
            ? `t_${randomBytes(8).toString("hex")}`
            : "",
        meta: {},
        alive: true,
      };
      // 升级后 10 秒内未完成 auth_init 自动断开，避免空连接占用资源。
      connection.authTimer = setTimeout(() => {
        if (!connection.deviceSid) {
          send(connection, { type: "error", code: "AUTH_FAILED" });
          ws.terminate();
        }
      }, AUTH_INIT_TIMEOUT_MS);
      connection.authTimer.unref?.();

      connections.add(connection);
      ws.on("pong", () => {
        connection.alive = true;
      });
      ws.on("error", () => {
        clearConnectionTimers(connection);
        ws.terminate();
      });
      ws.on("message", (data, isBinary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (isBinary) {
          send(connection, { type: "error", code: "WRONG_PARAM" });
          ws.close();
          return;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(data.toString());
        } catch {
          send(connection, { type: "error", code: "WRONG_PARAM" });
          ws.close();
          return;
        }
        const parsed = parseWebRemoteControlRelayV2OutgoingMessage(raw);
        if (!parsed) {
          send(connection, { type: "error", code: "WRONG_PARAM" });
          ws.close();
          return;
        }
        if (parsed.type === "auth_init") {
          if (connection.deviceSid) {
            send(connection, { type: "error", code: "WRONG_PARAM" });
            ws.close();
            return;
          }
          if (parsed.device_sid !== deviceSid) {
            send(connection, { type: "error", code: "AUTH_FAILED" });
            ws.close();
            return;
          }
          clearConnectionTimers(connection);
          connection.deviceSid = parsed.device_sid;
          connection.meta = parsed.meta ?? {};
          const roles = owners.get(parsed.device_sid) ?? {};
          const old = roles[connection.role];
          roles[connection.role] = connection;
          owners.set(parsed.device_sid, roles);
          if (old && old !== connection) {
            send(old, { type: "error", code: "KICKED" });
            old.socket.close();
          }
          const other = peer(connection);
          const pairStatus = other ? "matched" : "waiting";
          if (other) {
            send(other, {
              type: "pair_status_ack",
              pair_status: pairStatus,
              terminal_sid: "",
            });
          }
          send(connection, {
            type: "auth_ack",
            device_sid: parsed.device_sid,
            terminal_sid: connection.terminalSid,
            pair_status: pairStatus,
          });
          return;
        }
        if (!connection.deviceSid) {
          send(connection, { type: "error", code: "AUTH_FAILED" });
          ws.close();
          return;
        }
        if (parsed.type === "pair_status_query") {
          const other = peer(connection);
          send(connection, {
            type: "pair_status_ack",
            pair_status: other ? "matched" : "waiting",
            terminal_sid: other?.terminalSid ?? "",
          });
          return;
        }
        const other = peer(connection);
        if (other) send(other, { type: "data", payload: parsed.payload });
        else send(connection, { type: "error", code: "INTERNAL" });
      });
      ws.on("close", () => {
        clearConnectionTimers(connection);
        connections.delete(connection);
        const roles = owners.get(connection.deviceSid ?? "");
        // 被替换连接的 close 晚于新认证完成，必须按连接身份释放，不能只按 SID/role 删除。
        if (!roles || roles[connection.role] !== connection) return;
        delete roles[connection.role];
        const other = peer(connection);
        if (other) {
          send(other, {
            type: "pair_status_ack",
            pair_status: "waiting",
            terminal_sid: "",
          });
          if (connection.role === "device") {
            send(other, { type: "error", code: "DEVICE_OFFLINE" });
            other.socket.close();
          }
        }
        if (!roles.device && !roles.terminal) {
          owners.delete(connection.deviceSid ?? "");
        }
      });
    });
  });

  heartbeatTimer = setInterval(() => {
    for (const connection of connections) {
      if (!connection.alive) {
        clearConnectionTimers(connection);
        connection.socket.terminate();
        continue;
      }
      connection.alive = false;
      try {
        connection.socket.ping();
      } catch {
        clearConnectionTimers(connection);
        connection.socket.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  return new Promise((resolveRelay, reject) => {
    server.once("error", (error) => {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      if (closed) return;
      reject(error);
    });
    server.listen(
      options.port ?? LOCAL_RELAY_PORT,
      options.host ?? "0.0.0.0",
      () => {
        const port = resolvePort();
        const origin = resolveOrigin();
        const addresses = listWebRemoteControlLocalAddresses();
        options.logger.info(
          `[web-remote-control] local relay listening origin=${origin} addresses=${addresses
            .map((item) => `${item.interfaceName}:${item.address}:${item.kind}`)
            .join(",")} assets=${assetsRoot}`,
        );
        resolveRelay({
          get origin() {
            return resolveOrigin();
          },
          get localOrigin() {
            return resolveLocalOrigin();
          },
          port,
          get addresses() {
            return listWebRemoteControlLocalAddresses();
          },
          get relayWsUrl() {
            return (
              resolveOrigin().replace(/^http:/, "ws:") +
              WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH
            );
          },
          get localRelayWsUrl() {
            return (
              resolveLocalOrigin().replace(/^http:/, "ws:") +
              WEB_REMOTE_CONTROL_RELAY_V2_WS_PATH
            );
          },
          get remoteUrl() {
            return `${resolveOrigin()}${REMOTE_ROUTE}?pair=${encodeURIComponent(activePairCode)}`;
          },
          deviceSid,
          get pairCode() {
            return activePairCode;
          },
          refreshPairing: () => {
            // 旧二维码立即失效；已配对手机被断开，需重新扫码。device 端 token 保留。
            let nextCode = generatePairCode();
            while (nextCode === activePairCode) {
              nextCode = generatePairCode();
            }
            activePairCode = nextCode;
            pairingOpen = true;
            terminalSessionTokens.clear();
            for (const [tokenKey, entry] of tokens) {
              if (entry.role === "terminal") tokens.delete(tokenKey);
            }
            for (const connection of connections) {
              if (connection.role === "terminal") {
                clearConnectionTimers(connection);
                connection.socket.close();
              }
            }
            // 保留仍在封锁期内的来源，防止通过刷新二维码绕过暴力猜测限流。
            const current = now();
            for (const [key, entry] of pairFailures) {
              if (entry.blockedUntil <= current) {
                pairFailures.delete(key);
              }
            }
            return activePairCode;
          },
          setPreferredAddress: (address, setOptions) => {
            preferredAddress = address?.trim() || undefined;
            allowPublicAddress = Boolean(setOptions?.allowPublic);
            return resolveEffectiveAddress();
          },
          openPairing: () => {
            pairingOpen = true;
            if (!activePairCode) {
              activePairCode = generatePairCode();
            }
          },
          get sessionToken() {
            return deviceSessionToken;
          },
          revokeAll: () => {
            // 停止远控后旧 sessionToken、一次性 token、已配对连接全部失效并关闭配对；
            // relay 继续监听，重新启动时由 openPairing() 恢复。
            pairingOpen = false;
            terminalSessionTokens.clear();
            deviceSessionToken = randomBytes(24).toString("base64url");
            pairFailures.clear();
            tokens.clear();
            for (const connection of connections) {
              clearConnectionTimers(connection);
              connection.socket.close();
            }
            connections.clear();
            owners.clear();
          },
          close: async () => {
            closed = true;
            pairingOpen = false;
            if (heartbeatTimer) {
              clearInterval(heartbeatTimer);
              heartbeatTimer = undefined;
            }
            for (const connection of connections) {
              clearConnectionTimers(connection);
              connection.socket.terminate();
            }
            connections.clear();
            tokens.clear();
            terminalSessionTokens.clear();
            owners.clear();
            server.closeAllConnections?.();
            await new Promise<void>((done) => server.close(() => done()));
            wsServer.close();
          },
        });
      },
    );
  });
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return false;
    octets.push(value);
  }
  const [a = -1, b = -1] = octets;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function classifyWebRemoteControlLocalAddress(
  interfaceName: string,
  address: string,
): WebRemoteControlLocalAddressKind {
  const name = interfaceName.toLowerCase();
  if (name.startsWith("zt") || name.startsWith("zerotier")) return "zerotier";
  if (
    name.startsWith("docker") ||
    name.startsWith("veth") ||
    name.startsWith("br-") ||
    name.startsWith("vmnet") ||
    name.startsWith("tailscale") ||
    name.startsWith("tun") ||
    name.startsWith("utun")
  ) {
    return "virtual";
  }
  return isPrivateIpv4(address) ? "physical" : "public";
}

/** 全部可用 IPv4 地址，按 物理网卡 > ZeroTier > 其他虚拟网卡 > 公网 排序。 */
export function listWebRemoteControlLocalAddresses(): WebRemoteControlLocalAddress[] {
  const order: Record<WebRemoteControlLocalAddressKind, number> = {
    physical: 0,
    zerotier: 1,
    virtual: 2,
    public: 3,
  };
  const result: WebRemoteControlLocalAddress[] = [];
  for (const [interfaceName, addresses] of Object.entries(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      result.push({
        address: address.address,
        interfaceName,
        kind: classifyWebRemoteControlLocalAddress(
          interfaceName,
          address.address,
        ),
      });
    }
  }
  return result.sort((left, right) => order[left.kind] - order[right.kind]);
}

/**
 * 二维码使用的地址：显式首选（若为公网需 allowPublic=true）> 物理网卡 > ZeroTier > 虚拟网卡。
 * 公网地址默认永不入选；没有可用私网地址时回退 127.0.0.1。
 */
function selectLanAddress(preferred?: string, allowPublic = false): string {
  const addresses = listWebRemoteControlLocalAddresses();
  const preferredAddress = preferred?.trim();
  if (preferredAddress) {
    const matched = addresses.find(
      (item) => item.address === preferredAddress,
    );
    if (matched && (matched.kind !== "public" || allowPublic)) {
      return matched.address;
    }
  }
  return (
    addresses.find((item) => item.kind !== "public")?.address ??
    "127.0.0.1"
  );
}

function generatePairCode(): string {
  return String(randomInt(100_000, 1_000_000));
}

function mimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
    case ".mjs":
      return "text/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".ico":
      return "image/x-icon";
    case ".woff":
      return "font/woff";
    case ".woff2":
      return "font/woff2";
    case ".wasm":
      return "application/wasm";
    default:
      return "application/octet-stream";
  }
}
