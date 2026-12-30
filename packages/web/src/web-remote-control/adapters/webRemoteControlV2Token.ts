import {
  WEB_REMOTE_CONTROL_RELAY_V2_HTTP,
  WebRemoteControlV2ConnectionError,
  parseWebRemoteControlRelayV2HttpResponse,
} from "@zcode/shared/web-remote-relay";
import { withWebRemoteControlHttpSignal } from "#src/web-remote-control/adapters/webRemoteControlHttpSignal.js";
import type { WebRemoteControlLocalTokenStore } from "#src/web-remote-control/adapters/webRemoteControlLocalToken.js";

function readSessionToken(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const data = (value as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const token = (data as { sessionToken?: unknown }).sessionToken;
  return typeof token === "string" && token.trim() ? token.trim() : null;
}

/**
 * 一次性 token 不缓存；401 交给入口恢复登录，网络故障交给 transport 退避。
 *
 * 本地模式下不再使用官方 JWT：已有 sessionToken 时用它重连，首次配对用 pairing code；
 * 持旧 sessionToken 收到 401 且 URL 仍有新 pairCode 时自动清旧 token 并重试配对一次。
 * 配对成功后剥离 URL 中的 `?pair=`，避免刷新重放或浏览器历史泄漏。
 */
export function createWebRemoteControlV2TokenClient(
  origin: string,
  fetcher = fetch,
  localStore?: WebRemoteControlLocalTokenStore,
) {
  async function requestToken(
    jwt: string,
    signal: AbortSignal,
    mode: "session" | "pair",
  ): Promise<string> {
    const sessionToken = mode === "session" ? (localStore?.getSessionToken() ?? null) : null;
    const pairCode = mode === "pair" ? (localStore?.getPairCode() ?? null) : null;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (localStore) {
      if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
    } else {
      headers.Authorization = `Bearer ${jwt}`;
    }
    const body =
      localStore && pairCode
        ? JSON.stringify({ role: "terminal", pairCode })
        : JSON.stringify({ role: "terminal" });

    return withWebRemoteControlHttpSignal(signal, async (requestSignal) => {
      const response = await fetcher(
        new URL(WEB_REMOTE_CONTROL_RELAY_V2_HTTP.token.path, origin),
        {
          method: "POST",
          headers,
          body,
          signal: requestSignal,
          redirect: "error",
        },
      );
      if (response.status === 401) {
        if (localStore && mode === "session") {
          localStore.setSessionToken("");
          // 旧 sessionToken 失效但当前二维码带有新 pairCode：自动用新配对码重试一次。
          if (localStore.getPairCode()) {
            return requestToken(jwt, signal, "pair");
          }
        }
        throw new WebRemoteControlV2ConnectionError("auth-required");
      }
      if (response.status === 429) {
        throw new WebRemoteControlV2ConnectionError("relay-unavailable", false);
      }
      if (!response.ok) {
        throw new WebRemoteControlV2ConnectionError("relay-unavailable", response.status >= 500);
      }
      // 读取正文也可能断网或超时，必须交给外层网络重试；只有完整但非法的 JSON 才是终态。
      const text = await response.text();
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch {
        throw new WebRemoteControlV2ConnectionError("relay-unavailable");
      }
      const result = parseWebRemoteControlRelayV2HttpResponse("token", value);
      if (!result || result.code !== 0 || !result.data) {
        throw new WebRemoteControlV2ConnectionError("relay-unavailable");
      }
      if (localStore) {
        const nextSessionToken = readSessionToken(value);
        if (nextSessionToken) localStore.setSessionToken(nextSessionToken);
        if (mode === "pair") localStore.clearPairCode();
      }
      return result.data.token;
    });
  }

  return async (jwt: string, signal: AbortSignal): Promise<string> => {
    try {
      const hasSession = Boolean(localStore?.getSessionToken());
      const mode: "session" | "pair" =
        localStore && !hasSession && localStore.getPairCode() ? "pair" : "session";
      return await requestToken(jwt, signal, mode);
    } catch (error) {
      // 不传播 fetch/服务端正文，避免一次性 token 与 JWT 进入 UI 或诊断日志。
      if (error instanceof WebRemoteControlV2ConnectionError) throw error;
      throw new WebRemoteControlV2ConnectionError("relay-unavailable", true);
    }
  };
}
