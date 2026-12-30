const SESSION_KEY_PREFIX = "zcode-web-remote-session:";
const PAIR_CODE_PATTERN = /^\d{6}$/;

/** 手机端本地远控的配对材料；云端模式返回 undefined，token 客户端保持原 JWT 路径。 */
export interface WebRemoteControlLocalTokenStore {
  getPairCode(): string | null;
  clearPairCode(): void;
  getSessionToken(): string | null;
  setSessionToken(token: string): void;
}

function isPrivateHostname(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (bare === "localhost" || bare === "127.0.0.1" || bare === "::1") {
    return true;
  }
  const parts = bare.split(".");
  if (parts.length !== 4) {
    return false;
  }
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

/**
 * 只有从桌面内置 relay 同源加载的页面才是本地模式：
 * 私有地址（桌面重启后二维码参数可能被清掉），或 `/remote/v4` 路径下携带 6 位数字配对码
 * （支持用户二次确认后使用公网 IP）。云端 `/remote/v4` 无合法 pairCode 时保持 undefined。
 */
export function createWebRemoteControlLocalTokenStore(options: {
  href: string;
  storage?: Pick<Storage, "getItem" | "setItem">;
  replaceHref?: (href: string) => void;
}): WebRemoteControlLocalTokenStore | undefined {
  let url: URL;
  try {
    url = new URL(options.href);
  } catch {
    return undefined;
  }
  const rawPairCode = url.searchParams.get("pair")?.trim() || null;
  const pairCode = rawPairCode && PAIR_CODE_PATTERN.test(rawPairCode) ? rawPairCode : null;
  const isLocalRoute =
    url.pathname === "/remote/v4" || url.pathname.startsWith("/remote/v4/");
  if (!isPrivateHostname(url.hostname) && !(isLocalRoute && pairCode)) {
    return undefined;
  }

  let currentPairCode = pairCode;
  const memoryFallback = new Map<string, string>();
  const storageKey = `${SESSION_KEY_PREFIX}${url.origin}`;

  return {
    getPairCode: () => currentPairCode,
    clearPairCode: () => {
      currentPairCode = null;
      if (options.replaceHref) {
        try {
          const next = new URL(options.href);
          if (next.searchParams.has("pair")) {
            next.searchParams.delete("pair");
            options.replaceHref(next.toString());
          }
        } catch {
          // 忽略 history.replaceState 异常，避免阻断已完成的配对。
        }
      }
    },
    getSessionToken: () => {
      try {
        const stored = options.storage?.getItem(storageKey)?.trim();
        if (stored) return stored;
      } catch {
        // 隐私模式禁用 localStorage 时回退到内存态。
      }
      return memoryFallback.get(storageKey) ?? null;
    },
    setSessionToken: (token: string) => {
      if (token) memoryFallback.set(storageKey, token);
      else memoryFallback.delete(storageKey);
      try {
        options.storage?.setItem(storageKey, token);
      } catch {
        // 隐私模式禁用 localStorage 时仍保留内存态供当前页面重连。
      }
    },
  };
}
