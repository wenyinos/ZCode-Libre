/**
 * OpenCode Go 增强渠道的请求回放状态与校验。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/llm/replay.ts（MIT）。
 *
 * **2026-12-17 实测结论（inference/go 与 zen/go 两端点一致）**：
 * - OpenCode Go **不存储响应**：`store: true` 与 `previous_response_id` 均被网关明确拒绝
 *   （"OpenCode doesn't store responses; include earlier output in the input instead"）。
 * - 响应头不返回响应 ID（只有 `x-opencode-log-id`/`x-zen-model` 等诊断头）；响应体的
 *   `id: "resp_..."` 只是本次响应对象 ID，不能作为续接引用。
 * - 官方唯一支持的"增量"方式是 `store=false` + 在 input 中回放之前的 output items
 *   （客户端维护历史，含 reasoning encrypted_content 与工具调用）。
 *
 * 因此本模块不实现 previous_response_id 续接，而是提供客户端回放所需的
 * replayState 信封、contentKey 校验与降级判定：历史被编辑/切号/换模型时放弃复用，
 * 回退到全量历史重发。请求层接线（core 消息模型持久化 replayState、transform 按
 * output items 回放）尚未完成——ZCode-Libre 的会话消息由 core 持久化，adapter 没有
 * 写回通道；接入前需先在 core 消息模型上增加 replayState 字段。
 */
import { createHash } from "node:crypto";

export interface OpencodeGoReplayState {
  readonly kind: "opencode-ai";
  readonly version: 1;
  readonly api: string;
  readonly model: string;
  readonly provider: string;
  /** 对完整 assistant 内容（text/reasoning/tool-call/image）计算的 SHA-256。 */
  readonly contentKey: string;
  /** 请求的字符总数（用于无 usage 时的上下文预算估算）。 */
  readonly contextChars: number;
  /** 上游响应对象 ID（仅诊断记录；网关不存储响应，不能用于 previous_response_id）。 */
  readonly responseId?: string;
  /** 上游报告的 totalTokens（实测上下文占用）。 */
  readonly usageTotalTokens?: number;
}

export interface ReplayContentBlock {
  readonly type: string;
  readonly text?: string;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: string;
  readonly attachmentId?: string;
}

/** 对内容块序列计算稳定哈希；顺序、类型与文本任一变化都会失效。 */
export function replayContentKey(content: readonly ReplayContentBlock[]): string {
  const parts = content.map((block) => {
    switch (block.type) {
      case "text":
      case "reasoning":
        return [block.type, block.text ?? ""];
      case "tool-call":
        return [block.type, block.id ?? "", block.name ?? "", block.arguments ?? ""];
      case "image":
        return [block.type, block.attachmentId ?? ""];
      default:
        return [block.type];
    }
  });
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** 请求字符数估算（system + tools + 消息内容），用于 contextBudget。 */
export function replayContentChars(content: readonly ReplayContentBlock[]): number {
  let chars = 0;
  for (const block of content) {
    if (block.type === "text" || block.type === "reasoning") chars += block.text?.length ?? 0;
    else if (block.type === "tool-call") {
      chars += (block.name?.length ?? 0) + (block.arguments?.length ?? 0) + (block.id?.length ?? 0);
    } else if (block.type === "image") chars += block.attachmentId?.length ?? 0;
  }
  return chars;
}

export type ReplayDecision =
  | { readonly ok: true; readonly state: OpencodeGoReplayState }
  | { readonly ok: false; readonly reason: string };

/**
 * 判断一条历史 assistant 消息能否作为续接引用。
 * 失败原因用于日志/降级提示，任何不匹配都降级为全量重发（不报错、不中断对话）。
 */
export function decideReplay(input: {
  readonly state: unknown;
  readonly provider: string;
  readonly model: string;
  readonly api: string;
  readonly content: readonly ReplayContentBlock[];
}): ReplayDecision {
  const state = input.state as Partial<OpencodeGoReplayState> | null;
  if (!state || typeof state !== "object") return { ok: false, reason: "invalid replay envelope" };
  if (state.kind !== "opencode-ai" || state.version !== 1) {
    return { ok: false, reason: "unsupported replay version" };
  }
  if (state.provider !== input.provider || state.model !== input.model) {
    return { ok: false, reason: "replay provider or model mismatch" };
  }
  if (state.api !== input.api) return { ok: false, reason: "replay api mismatch" };
  if (state.contentKey !== replayContentKey(input.content)) {
    return { ok: false, reason: "edited assistant content" };
  }
  if (typeof state.responseId !== "string" || state.responseId.length === 0) {
    return { ok: false, reason: "missing response id" };
  }
  return { ok: true, state: state as OpencodeGoReplayState };
}

/** 取本次响应的上游对象 ID（仅诊断；不参与续接请求，见文件头实测结论）。 */
export function upstreamResponseIdOf(
  decision: ReplayDecision | undefined,
): string | undefined {
  return decision?.ok === true ? decision.state.responseId : undefined;
}

/**
 * 上下文 token 预算：优先使用最近一次可回放响应的实测 usage，
 * 之后的内容按 4 字符/token 估算。
 */
export function replayContextBudget(input: {
  readonly systemChars: number;
  readonly toolsChars: number;
  readonly messages: readonly { readonly role: string; readonly content: readonly ReplayContentBlock[]; readonly replay?: unknown }[];
  readonly provider: string;
  readonly model: string;
  readonly api: string;
}): { readonly chars: number; readonly tokens: number } {
  let chars = input.systemChars + input.toolsChars;
  let measured = 0;
  let measuredAt = 0;
  for (const message of input.messages) {
    for (const block of message.content) chars += replayContentChars([block]);
    if (message.role !== "assistant" || message.replay === undefined) continue;
    const decision = decideReplay({
      state: message.replay,
      provider: input.provider,
      model: input.model,
      api: input.api,
      content: message.content,
    });
    if (!decision.ok) continue;
    const total = decision.state.usageTotalTokens;
    if (typeof total === "number" && Number.isSafeInteger(total) && total > 0) {
      measured = total;
      measuredAt = chars;
    }
  }
  return { chars, tokens: measured + Math.ceil((chars - measuredAt) / 4) };
}
