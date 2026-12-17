/**
 * OpenCode Go 增强渠道的请求级账号选择层。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/llm/failover.ts 与 accounts/load.ts（MIT）。
 * 每个物理请求（含 runner 重试）都经过本层重新选号：冷却中的账号自动跳过，
 * 429/401/403 触发对应冷却，重试即自然换号。鉴权头只由本层写入，覆盖 SDK 静态 Key。
 */
import type {
  OpencodeGoAccountPool,
  OpencodeGoPoolConfig,
  OpencodeGoPoolFailureReason,
} from "./account-pool.js";

type ProviderFetch = typeof globalThis.fetch;

export interface OpencodeGoPoolCooldownEvent {
  readonly accountId: string;
  readonly reason: OpencodeGoPoolFailureReason;
  readonly cooldownMs: number;
}

export interface OpencodeGoPoolFetchOptions {
  readonly fetch: ProviderFetch;
  readonly providerId: string;
  readonly config: OpencodeGoPoolConfig;
  readonly pool: OpencodeGoAccountPool;
  readonly onCooldown?: (event: OpencodeGoPoolCooldownEvent) => void;
}

/** 从 Retry-After（秒数或 HTTP 日期）解析毫秒；无效值返回 undefined。 */
export function parseRetryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * HTTP 失败映射为账号冷却原因：
 * - 429：响应体含额度类表述视为额度和耗尽，否则按限流；
 * - 401/403：凭据被拒。
 * 其他状态不冷却（属于请求/服务端问题，换号无意义）。
 */
export function classifyPoolFailure(
  status: number,
  bodyText?: string,
): OpencodeGoPoolFailureReason | undefined {
  if (status === 429) {
    return /quota|insufficient|balance|exhaust|额度/i.test(bodyText ?? "") ? "quota" : "rate-limit";
  }
  if (status === 401 || status === 403) return "credential";
  return undefined;
}

export function createOpencodeGoPoolFetch(options: OpencodeGoPoolFetchOptions): ProviderFetch {
  const { fetch, providerId, config, pool } = options;
  return async (input, init) => {
    const account = pool.pick(providerId, config);
    if (account === undefined) {
      const cooldowns = pool.describeCooldowns(providerId);
      throw new Error(
        cooldowns.length > 0
          ? `OpenCode Go 账号池没有可用账号：${cooldowns.join("；")}。请稍后重试或在设置中补充账号。`
          : "OpenCode Go 账号池没有可用账号：所有账号均被禁用或缺少 API Key，请在设置中补充账号。",
      );
    }
    const headers = new Headers(init?.headers);
    // 账号池的鉴权只由本层决定；必须覆盖 SDK 初始化时的静态 Key，避免多账号串用。
    headers.set("authorization", `Bearer ${account.apiKey}`);
    const response = await fetch(input, { ...init, headers });
    if (response.ok) {
      pool.reportSuccess(providerId, account.id);
      return response;
    }
    let bodyText: string | undefined;
    if (response.status === 429) {
      // clone 后读取，交给调用方的原响应体保持不变。
      try {
        bodyText = await response.clone().text();
      } catch {
        bodyText = undefined;
      }
    }
    const reason = classifyPoolFailure(response.status, bodyText);
    if (reason !== undefined) {
      const cooldownMs = pool.reportFailure(
        providerId,
        account.id,
        reason,
        parseRetryAfterMs(response.headers.get("retry-after")),
      );
      options.onCooldown?.({ accountId: account.id, reason, cooldownMs });
    }
    return response;
  };
}
