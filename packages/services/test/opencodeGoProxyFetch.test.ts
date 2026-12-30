import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { withOpencodeGoProxyFetch } from "../src/opencode-go-catalog/opencodeGoProxyFetch.js";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startTargetHttpServer(): Promise<{ url: string; port: number }> {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url, host: req.headers.host }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${addr.port}`, port: addr.port };
}

async function startMockSocks5Server(options?: {
  auth?: { username: string; password: string };
  forceTargetPort?: number;
  coalesceFirstResponse?: boolean;
}): Promise<{ port: number; seenTargets: Array<{ host: string; port: number }> }> {
  const seenTargets: Array<{ host: string; port: number }> = [];
  const server = net.createServer((client) => {
    let stage: "greeting" | "auth" | "connect" | "tunnel" = "greeting";
    let upstream: net.Socket | null = null;
    let buf = Buffer.alloc(0);

    client.on("error", () => upstream?.destroy());
    client.on("data", (chunk) => {
      if (stage === "tunnel") {
        upstream?.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      if (stage === "greeting") {
        if (buf.length < 2) return;
        const nmethods = buf[1]!;
        if (buf.length < 2 + nmethods) return;
        buf = buf.subarray(2 + nmethods);
        if (options?.auth) {
          stage = "auth";
          client.write(Buffer.from([0x05, 0x02]));
        } else {
          stage = "connect";
          client.write(Buffer.from([0x05, 0x00]));
        }
        return;
      }
      if (stage === "auth") {
        if (buf.length < 2) return;
        const ulen = buf[1]!;
        if (buf.length < 3 + ulen) return;
        const user = buf.subarray(2, 2 + ulen).toString("utf8");
        const plen = buf[2 + ulen]!;
        if (buf.length < 3 + ulen + plen) return;
        const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString("utf8");
        buf = buf.subarray(3 + ulen + plen);
        const ok = user === options!.auth!.username && pass === options!.auth!.password;
        client.write(Buffer.from([0x01, ok ? 0x00 : 0x01]));
        if (!ok) {
          client.end();
          return;
        }
        stage = "connect";
        return;
      }
      if (stage === "connect") {
        if (buf.length < 5) return;
        const atyp = buf[3]!;
        let host = "";
        let offset = 4;
        if (atyp === 0x01) {
          if (buf.length < 10) return;
          host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
          offset = 8;
        } else if (atyp === 0x03) {
          const hlen = buf[4]!;
          if (buf.length < 5 + hlen + 2) return;
          host = buf.subarray(5, 5 + hlen).toString("utf8");
          offset = 5 + hlen;
        } else if (atyp === 0x04) {
          if (buf.length < 22) return;
          host = "::1";
          offset = 20;
        }
        const port = (buf[offset]! << 8) | buf[offset + 1]!;
        buf = buf.subarray(offset + 2);
        seenTargets.push({ host, port });

        const connectPort = options?.forceTargetPort ?? port;
        if (options?.coalesceFirstResponse) {
          // 模拟 SOCKS5 成功应答与目标 HTTP 首包粘包在同一 TCP 写入中。
          stage = "tunnel";
          const httpBody = JSON.stringify({ coalesced: true });
          const rawHttp =
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${httpBody.length}\r\nConnection: close\r\n\r\n${httpBody}`;
          const reply = Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]);
          client.write(Buffer.concat([reply, Buffer.from(rawHttp, "utf8")]));
          return;
        }

        upstream = net.connect({ host: "127.0.0.1", port: connectPort }, () => {
          stage = "tunnel";
          client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (buf.length > 0) upstream!.write(buf);
          upstream!.pipe(client);
        });
        upstream.on("error", () => {
          client.write(Buffer.from([0x05, 0x01, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          client.end();
        });
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const addr = server.address() as net.AddressInfo;
  return { port: addr.port, seenTargets };
}

async function startMockHttpProxy(targetPort: number): Promise<{ port: number; seenUrls: string[] }> {
  const seenUrls: string[] = [];
  const server = http.createServer((req, res) => {
    seenUrls.push(req.url ?? "");
    const proxyReq = http.request(
      {
        host: "127.0.0.1",
        port: targetPort,
        path: new URL(req.url ?? "/", "http://127.0.0.1").pathname,
        method: req.method,
        headers: { connection: "close" },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode ?? 500, {
          "content-type": proxyRes.headers["content-type"] ?? "application/json",
          connection: "close",
        });
        proxyRes.pipe(res);
      },
    );
    proxyReq.on("error", () => {
      res.writeHead(502, { connection: "close" });
      res.end("bad gateway");
    });
    proxyReq.end();
  });
  server.on("connect", (req, clientSocket, head) => {
    seenUrls.push(req.url ?? "");
    const upstream = net.connect({ host: "127.0.0.1", port: targetPort }, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { port: (server.address() as net.AddressInfo).port, seenUrls };
}

describe("withOpencodeGoProxyFetch", () => {
  it("supports SOCKS5 without authentication", async () => {
    const target = await startTargetHttpServer();
    const socks = await startMockSocks5Server();
    const result = await withOpencodeGoProxyFetch(`socks5://127.0.0.1:${socks.port}`, async (f) => {
      const res = await f(`${target.url}/hello`);
      return res.json() as Promise<{ ok: boolean; path: string }>;
    });
    expect(result).toMatchObject({ ok: true, path: "/hello" });
    expect(socks.seenTargets[0]).toEqual({ host: "127.0.0.1", port: target.port });
  });

  it("supports SOCKS5 username/password authentication and rejects bad password", async () => {
    const target = await startTargetHttpServer();
    const socks = await startMockSocks5Server({ auth: { username: "u1", password: "p1" } });
    const okResult = await withOpencodeGoProxyFetch(
      `socks5://u1:p1@127.0.0.1:${socks.port}`,
      async (f) => (await f(`${target.url}/auth`)).json() as Promise<{ ok: boolean }>,
    );
    expect(okResult.ok).toBe(true);

    await expect(
      withOpencodeGoProxyFetch(`socks5://u1:wrong@127.0.0.1:${socks.port}`, async (f) =>
        f(`${target.url}/auth`),
      ),
    ).rejects.toThrow();
  });

  it("resolves default HTTP port 80 when undici omits options.port", async () => {
    const target = await startTargetHttpServer();
    const socks = await startMockSocks5Server({ forceTargetPort: target.port });
    const res = await withOpencodeGoProxyFetch(`socks5://127.0.0.1:${socks.port}`, async (f) =>
      (await f("http://example.invalid/default-port")).json() as Promise<{ ok: boolean }>,
    );
    expect(res.ok).toBe(true);
    expect(socks.seenTargets[0]).toEqual({ host: "example.invalid", port: 80 });
  });

  it("preserves coalesced HTTP bytes sent alongside SOCKS5 reply via unshift", async () => {
    const socks = await startMockSocks5Server({ coalesceFirstResponse: true });
    const res = await withOpencodeGoProxyFetch(`socks5://127.0.0.1:${socks.port}`, async (f) =>
      (await f("http://example.invalid/coalesced")).json() as Promise<{ coalesced: boolean }>,
    );
    expect(res).toEqual({ coalesced: true });
  });

  it("supports HTTP proxy", async () => {
    const target = await startTargetHttpServer();
    const proxy = await startMockHttpProxy(target.port);
    const res = await withOpencodeGoProxyFetch(`http://127.0.0.1:${proxy.port}`, async (f) =>
      (await f("http://example.invalid/via-http")).json() as Promise<{ ok: boolean; path: string }>,
    );
    expect(res).toMatchObject({ ok: true, path: "/via-http" });
    expect(proxy.seenUrls[0]).toMatch(/example\.invalid:80|\/via-http/);
  });

  it("rejects unsupported protocols and overlong SOCKS5 credentials", async () => {
    await expect(withOpencodeGoProxyFetch("ftp://127.0.0.1:21", async () => 1)).rejects.toThrow();
    const longUser = "a".repeat(260);
    await expect(
      withOpencodeGoProxyFetch(`socks5://${longUser}:pw@127.0.0.1:1080`, async () => 1),
    ).rejects.toThrow(/255/);
  });
});
