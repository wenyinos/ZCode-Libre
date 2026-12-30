/**
 * OpenCode Go 增强渠道的渠道级代理请求层（仅 Node 端使用）。
 *
 * 支持 http://、https:// 与 socks5:// 代理，只服务 opencode-go-pool 渠道的
 * 目录拉取、连接测试与额度查询；其他渠道仍走原有的全局网络策略，不受影响。
 * 不引入新依赖：http/https 代理用 undici 的 ProxyAgent，socks5 用 node:net 自带
 * 连接器对接 undici Agent，支持无认证与用户名/密码认证。
 */
import net from "node:net";
import tls from "node:tls";
import { Agent, ProxyAgent, fetch as undiciFetch, type Dispatcher } from "undici";

const CONNECT_TIMEOUT_MS = 10_000;

interface SocksConnectOptions {
  hostname: string;
  protocol: string;
  port: string;
  servername?: string;
}

type SocksStage = "greeting" | "auth" | "connect";

function expandIpv6ToBytes(bare: string): number[] | null {
  const zoneStripped = bare.split("%")[0] ?? "";
  let normalized = zoneStripped;
  // 支持 IPv4-mapped IPv6（如 ::ffff:127.0.0.1）
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.includes(".")) {
    const ipv4Part = normalized.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split(".").map(Number);
    const high = ((octets[0]! << 8) | octets[1]!).toString(16);
    const low = ((octets[2]! << 8) | octets[3]!).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) {
    const value = Number.parseInt(group, 16);
    if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
    bytes.push((value >> 8) & 0xff, value & 0xff);
  }
  return bytes;
}

function formatTargetAddress(hostname: string): Buffer {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (net.isIPv4(bare)) {
    return Buffer.from([0x01, ...bare.split(".").map((part) => Number(part))]);
  }
  if (net.isIPv6(bare)) {
    const bytes = expandIpv6ToBytes(bare);
    if (!bytes) {
      throw new Error("目标 IPv6 地址格式无效");
    }
    return Buffer.from([0x04, ...bytes]);
  }
  const host = Buffer.from(bare, "utf8");
  if (host.length === 0 || host.length > 255) {
    throw new Error("目标主机名长度无效（需在 1–255 字节之间）");
  }
  return Buffer.concat([Buffer.from([0x03, host.length]), host]);
}

function resolveTargetPort(options: SocksConnectOptions): number {
  // undici 对默认端口（http://80 或 https://443）会传空字符串 ""，直接 Number("") === 0。
  const rawPort = options.port?.trim();
  if (!rawPort) {
    return options.protocol === "https:" ? 443 : 80;
  }
  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65_535) {
    throw new Error("目标端口无效");
  }
  return parsed;
}

function createSocks5Connector(proxyUrl: URL) {
  if (!proxyUrl.hostname || !proxyUrl.port) {
    throw new Error("SOCKS5 代理地址需要包含主机与端口");
  }
  // URL.hostname 对 IPv6 会保留方括号（如 "[::1]"），node:net.connect 需要裸地址。
  const proxyHost = proxyUrl.hostname.replace(/^\[|\]$/g, "");
  const proxyPort = Number(proxyUrl.port);
  if (!Number.isInteger(proxyPort) || proxyPort <= 0 || proxyPort > 65_535) {
    throw new Error("SOCKS5 代理端口无效");
  }
  const proxyUsername = proxyUrl.username ? decodeURIComponent(proxyUrl.username) : undefined;
  const proxyPassword = proxyUrl.password ? decodeURIComponent(proxyUrl.password) : undefined;
  const hasAuth = proxyUsername !== undefined || proxyPassword !== undefined;
  if (hasAuth) {
    const userLen = Buffer.byteLength(proxyUsername ?? "", "utf8");
    const passLen = Buffer.byteLength(proxyPassword ?? "", "utf8");
    if (userLen > 255 || passLen > 255) {
      throw new Error("SOCKS5 代理用户名或密码过长（超过 255 字节）");
    }
  }

  return (
    options: SocksConnectOptions,
    callback: (error: Error | null, socket?: net.Socket) => void,
  ): void => {
    let targetPort: number;
    let targetAddressBytes: Buffer;
    try {
      targetPort = resolveTargetPort(options);
      targetAddressBytes = formatTargetAddress(options.hostname);
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
      return;
    }

    const socket = net.connect({ host: proxyHost, port: proxyPort });
    let stage: SocksStage = "greeting";
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;

    const onTimeout = () => fail(new Error("SOCKS5 代理连接超时"));
    const onSocketError = (error: Error) => fail(error);
    const cleanupListeners = () => {
      socket.setTimeout(0);
      socket.removeListener("timeout", onTimeout);
      socket.removeListener("data", onData);
      socket.removeListener("error", onSocketError);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      socket.destroy();
      callback(error);
    };
    const succeed = (connected: net.Socket): void => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      callback(null, connected);
    };

    const sendConnect = (): void => {
      socket.write(
        Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00]),
          targetAddressBytes,
          Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
        ]),
      );
    };

    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
      // 同一 TCP 包内可能粘带多个握手阶段数据，循环推进避免卡死。
      while (!settled) {
        if (stage === "greeting") {
          if (buffer.length < 2) return;
          if (buffer[0] !== 0x05) {
            fail(new Error("SOCKS5 代理版本不匹配"));
            return;
          }
          const method = buffer[1];
          buffer = buffer.subarray(2);
          if (method === 0x00) {
            stage = "connect";
            sendConnect();
            continue;
          }
          if (method === 0x02) {
            stage = "auth";
            const user = Buffer.from(proxyUsername ?? "", "utf8");
            const pass = Buffer.from(proxyPassword ?? "", "utf8");
            socket.write(
              Buffer.concat([
                Buffer.from([0x01, user.length]),
                user,
                Buffer.from([pass.length]),
                pass,
              ]),
            );
            continue;
          }
          if (method === 0xff) {
            fail(new Error("SOCKS5 代理拒绝了认证方式"));
          } else {
            fail(new Error("SOCKS5 代理返回了不支持的认证方式"));
          }
          return;
        }
        if (stage === "auth") {
          if (buffer.length < 2) return;
          if (buffer[1] !== 0x00) {
            fail(new Error("SOCKS5 代理认证失败"));
            return;
          }
          buffer = buffer.subarray(2);
          stage = "connect";
          sendConnect();
          continue;
        }
        if (buffer.length < 4) return;
        if (buffer[0] !== 0x05) {
          fail(new Error("SOCKS5 代理响应版本不匹配"));
          return;
        }
        if (buffer[1] !== 0x00) {
          fail(new Error(`SOCKS5 代理连接目标失败（代码 ${buffer[1]}）`));
          return;
        }
        const addressType = buffer[3];
        let offset = 4;
        if (addressType === 0x01) offset += 4;
        else if (addressType === 0x04) offset += 16;
        else if (addressType === 0x03) {
          if (buffer.length < 5) return;
          offset += 1 + buffer[4]!;
        } else {
          fail(new Error("SOCKS5 代理返回了未知地址类型"));
          return;
        }
        const replyEnd = offset + 2;
        if (buffer.length < replyEnd) return;
        const leftover = buffer.subarray(replyEnd);
        buffer = Buffer.alloc(0);
        socket.pause();
        cleanupListeners();
        // 若代理将目标服务的响应首包与 SOCKS5 应答合并发送，必须退回流中避免丢字节。
        if (leftover.length > 0) {
          socket.unshift(leftover);
        }
        if (options.protocol !== "https:") {
          succeed(socket);
          return;
        }
        const servername = options.servername || options.hostname.replace(/^\[|\]$/g, "");
        const secure = tls.connect({
          socket,
          servername,
          ALPNProtocols: ["http/1.1"],
        });
        secure.once("error", (error) => fail(error));
        secure.once("secureConnect", () => succeed(secure));
        return;
      }
    };

    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.on("timeout", onTimeout);
    socket.once("connect", () => {
      socket.write(
        hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]),
      );
    });
    socket.on("data", onData);
    socket.once("error", onSocketError);
  };
}

/**
 * 在指定代理下执行请求；`proxyUrl` 为空时直接走全局 fetch。
 * 每次调用创建一个临时 dispatcher，结束后关闭，避免长驻连接泄漏。
 */
export async function withOpencodeGoProxyFetch<T>(
  proxyUrlRaw: string | null | undefined,
  run: (fetchImpl: typeof fetch) => Promise<T>,
  directFetch?: typeof fetch,
): Promise<T> {
  const proxyUrl = proxyUrlRaw?.trim() ?? "";
  if (!proxyUrl) {
    return run(directFetch ?? globalThis.fetch.bind(globalThis));
  }
  let parsed: URL;
  try {
    parsed = new URL(proxyUrl);
  } catch {
    throw new Error("代理地址不是有效的 URL");
  }
  if (
    parsed.protocol !== "http:" &&
    parsed.protocol !== "https:" &&
    parsed.protocol !== "socks5:"
  ) {
    throw new Error("代理地址只支持 http://、https:// 或 socks5://");
  }
  let dispatcher: Dispatcher;
  if (parsed.protocol === "socks5:") {
    const connect = createSocks5Connector(parsed);
    dispatcher = new Agent({ connect: connect as never });
  } else {
    if (!parsed.hostname) throw new Error("代理地址缺少主机");
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65_535) {
        throw new Error("代理端口无效");
      }
    }
    dispatcher = new ProxyAgent({ uri: parsed.href });
  }
  try {
    const proxyFetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
      undiciFetch(
        input as never,
        {
          ...(init as object),
          dispatcher,
        } as never,
      ) as unknown as Promise<Response>) as typeof fetch;
    return await run(proxyFetch);
  } finally {
    await dispatcher.close().catch(() => dispatcher.destroy().catch(() => undefined));
  }
}
