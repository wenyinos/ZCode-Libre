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

function formatTargetAddress(hostname: string): Buffer {
  const bare = hostname.replace(/^\[|\]$/g, "");
  if (net.isIPv4(bare)) {
    return Buffer.from([0x01, ...bare.split(".").map((part) => Number(part))]);
  }
  if (net.isIPv6(bare) && bare.split(":").length === 8) {
    const bytes: number[] = [];
    for (const group of bare.split(":")) {
      const value = Number.parseInt(group, 16);
      bytes.push((value >> 8) & 0xff, value & 0xff);
    }
    return Buffer.from([0x04, ...bytes]);
  }
  const host = Buffer.from(bare, "utf8");
  return Buffer.concat([Buffer.from([0x03, host.length]), host]);
}

function createSocks5Connector(proxyUrl: URL) {
  if (!proxyUrl.hostname || !proxyUrl.port) {
    throw new Error("SOCKS5 代理地址需要包含主机与端口");
  }
  const proxyHost = proxyUrl.hostname;
  const proxyPort = Number(proxyUrl.port);
  if (!Number.isInteger(proxyPort) || proxyPort <= 0 || proxyPort > 65_535) {
    throw new Error("SOCKS5 代理端口无效");
  }
  const proxyUsername = proxyUrl.username ? decodeURIComponent(proxyUrl.username) : undefined;
  const proxyPassword = proxyUrl.password ? decodeURIComponent(proxyUrl.password) : undefined;
  const hasAuth = proxyUsername !== undefined || proxyPassword !== undefined;

  return (
    options: SocksConnectOptions,
    callback: (error: Error | null, socket?: net.Socket) => void,
  ): void => {
    const targetPort = Number(options.port);
    if (!Number.isInteger(targetPort) || targetPort <= 0 || targetPort > 65_535) {
      callback(new Error("目标端口无效"));
      return;
    }
    const socket = net.connect({ host: proxyHost, port: proxyPort });
    let stage: SocksStage = "greeting";
    let buffer: Buffer = Buffer.alloc(0);
    let settled = false;

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      callback(error);
    };
    const succeed = (connected: net.Socket): void => {
      if (settled) return;
      settled = true;
      callback(null, connected);
    };

    const sendConnect = (): void => {
      socket.write(
        Buffer.concat([
          Buffer.from([0x05, 0x01, 0x00]),
          formatTargetAddress(options.hostname),
          Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]),
        ]),
      );
    };

    const onData = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk]);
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
        } else if (method === 0x02) {
          stage = "auth";
          const user = Buffer.from(proxyUsername ?? "", "utf8").subarray(0, 255);
          const pass = Buffer.from(proxyPassword ?? "", "utf8").subarray(0, 255);
          socket.write(
            Buffer.concat([
              Buffer.from([0x01, user.length]),
              user,
              Buffer.from([pass.length]),
              pass,
            ]),
          );
        } else if (method === 0xff) {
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
        return;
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
      if (buffer.length < offset + 2) return;
      socket.pause();
      socket.removeListener("data", onData);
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
    };

    socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail(new Error("SOCKS5 代理连接超时")));
    socket.once("connect", () => {
      socket.write(
        hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]),
      );
    });
    socket.on("data", onData);
    socket.once("error", (error) => fail(error));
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
