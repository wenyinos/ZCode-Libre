/**
 * OpenCode Go 增强渠道（opencode-go-pool）账号池。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/accounts/{affinity,load,health}.ts（MIT）。
 * 本实现按 ZCode-Libre 的请求链路简化：adapter 内在每个物理请求前选号，
 * 失败按 RATE_LIMIT / QUOTA / CREDENTIAL 冷却，冷却中的账号不参与选号。
 * 状态按 Provider 维度存放在 agent 进程内，每个进程独立统计。
 */

export interface OpencodeGoPoolAccount {
  readonly id: string;
  readonly name: string;
  readonly apiKey?: string | null;
  readonly enabled?: boolean | null;
}

export interface OpencodeGoPoolConfig {
  readonly accounts?: readonly OpencodeGoPoolAccount[] | null;
}

export type OpencodeGoPoolFailureReason = "rate-limit" | "quota" | "credential";

interface Cooldown {
  readonly until: number;
  readonly reason: OpencodeGoPoolFailureReason;
}

interface ProviderPoolState {
  cooldowns: Map<string, Cooldown>;
  cursor: number;
  inFlight: Map<string, number>;
}

/** rate-limit 冷却下限/默认/上限（毫秒）。 */
const RATE_LIMIT_COOLDOWN_MIN_MS = 1_000;
const RATE_LIMIT_COOLDOWN_DEFAULT_MS = 15_000;
const RATE_LIMIT_COOLDOWN_MAX_MS = 5 * 60_000;
/** 额度耗尽与凭据被拒的冷却时长（毫秒）。 */
const QUOTA_COOLDOWN_MS = 5 * 60_000;
const CREDENTIAL_COOLDOWN_MS = 5 * 60_000;
/** 无配置变化时清理过期冷却的阈值，避免 Map 无界增长。 */
const MAX_COOLDOWN_ENTRIES = 200;

export class OpencodeGoAccountPool {
  readonly #states = new Map<string, ProviderPoolState>();

  /** 账号是否可用：enabled 不为 false 且 apiKey 非空。 */
  static usableAccounts(
    config: OpencodeGoPoolConfig,
  ): readonly (OpencodeGoPoolAccount & { readonly apiKey: string })[] {
    return (config.accounts ?? []).filter(
      (account): account is OpencodeGoPoolAccount & { readonly apiKey: string } =>
        account.enabled !== false && (account.apiKey?.trim() ?? "").length > 0,
    );
  }

  /**
   * 选号：轮询分散负载，跳过冷却中的账号；全部冷却时返回 undefined。
   * 调用方在无可用账号时应给出明确错误，而不是静默复用冷却账号。
   */
  pick(
    providerId: string,
    config: OpencodeGoPoolConfig,
    now = Date.now(),
  ): (OpencodeGoPoolAccount & { readonly apiKey: string }) | undefined {
    const usable = OpencodeGoAccountPool.usableAccounts(config);
    if (usable.length === 0) return undefined;
    const state = this.stateOf(providerId);
    for (let offset = 0; offset < usable.length; offset += 1) {
      const index = (state.cursor + offset) % usable.length;
      const account = usable[index]!;
      const cooldown = state.cooldowns.get(account.id);
      if (cooldown !== undefined && cooldown.until > now) continue;
      state.cursor = (index + 1) % usable.length;
      return account;
    }
    return undefined;
  }

  /** 记录一次失败并在对应时长内冷却该账号。 */
  reportFailure(
    providerId: string,
    accountId: string,
    reason: OpencodeGoPoolFailureReason,
    retryAfterMs?: number,
    now = Date.now(),
  ): number {
    const state = this.stateOf(providerId);
    let cooldownMs: number;
    if (reason === "rate-limit") {
      const hinted = retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.ceil(retryAfterMs)
        : RATE_LIMIT_COOLDOWN_DEFAULT_MS;
      cooldownMs = Math.min(Math.max(hinted, RATE_LIMIT_COOLDOWN_MIN_MS), RATE_LIMIT_COOLDOWN_MAX_MS);
    } else if (reason === "quota") {
      cooldownMs = QUOTA_COOLDOWN_MS;
    } else {
      cooldownMs = CREDENTIAL_COOLDOWN_MS;
    }
    state.cooldowns.set(accountId, { until: now + cooldownMs, reason });
    if (state.cooldowns.size > MAX_COOLDOWN_ENTRIES) {
      for (const [id, cooldown] of state.cooldowns) {
        if (cooldown.until <= now) state.cooldowns.delete(id);
      }
    }
    return cooldownMs;
  }

  /** 账号成功响应后清除冷却。 */
  reportSuccess(providerId: string, accountId: string): void {
    this.#states.get(providerId)?.cooldowns.delete(accountId);
  }

  /** 查询账号当前冷却（UI/诊断用）。 */
  cooldownOf(
    providerId: string,
    accountId: string,
    now = Date.now(),
  ): { until: number; reason: OpencodeGoPoolFailureReason } | undefined {
    const cooldown = this.#states.get(providerId)?.cooldowns.get(accountId);
    return cooldown !== undefined && cooldown.until > now ? cooldown : undefined;
  }

  /**
   * 当前冷却中的账号摘要（诊断/错误文案用）：按剩余时间倒序，最多 3 条。
   * 用户可见"为什么没有可用账号"，而不是只看到一句笼统的失败。
   */
  describeCooldowns(providerId: string, now = Date.now()): string[] {
    const state = this.#states.get(providerId);
    if (!state) return [];
    return [...state.cooldowns.entries()]
      .map(([accountId, cooldown]) => ({
        accountId,
        reason: cooldown.reason,
        remainSec: Math.max(0, Math.ceil((cooldown.until - now) / 1000)),
      }))
      .filter((entry) => entry.remainSec > 0)
      .sort((left, right) => right.remainSec - left.remainSec)
      .slice(0, 3)
      .map((entry) => `${entry.accountId}（${entry.reason}，剩余 ${entry.remainSec}s）`);
  }

  /** Provider 配置整体变化（账号增删/换 key）时清空该 Provider 的冷却与轮询游标。 */
  reset(providerId: string): void {
    this.#states.delete(providerId);
  }

  private stateOf(providerId: string): ProviderPoolState {
    let state = this.#states.get(providerId);
    if (state === undefined) {
      state = { cooldowns: new Map(), cursor: 0, inFlight: new Map() };
      this.#states.set(providerId, state);
    }
    return state;
  }
}
