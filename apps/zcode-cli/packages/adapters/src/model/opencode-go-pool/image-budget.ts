/**
 * OpenCode Go 增强渠道的 inline 图片预算窗口。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 host/llm/image-limits.ts（MIT）。
 * 语义：按消息顺序累计图片字节/数量；超过触发阈值时从头丢弃最旧的图片，
 * 直到回落到目标预算。保留最近后缀——重放更长对话不会找回早前丢弃的图。
 * 原始附件与聊天记录不变，只在请求组装层替换为文本占位。
 */

export interface ImageBudgetWindow {
  readonly trigger: number;
  readonly target: number;
}

export interface ImageBudgetLimits {
  readonly count?: number;
  /** 网关错误学习得到的字节窗口；与内置窗口取更小者。 */
  readonly bytes?: ImageBudgetWindow;
}

export type ImageBudgetTransport = "websocket" | "http";

const MiB = 1024 * 1024;

/** 内置预算：为 prompt、工具与请求元数据留出网关 32/64 MiB 的余量。 */
export const IMAGE_BUDGETS: Record<ImageBudgetTransport, ImageBudgetWindow> = {
  websocket: { trigger: 25 * MiB, target: 15 * MiB },
  http: { trigger: 50 * MiB, target: 30 * MiB },
};

/**
 * 计算应保留的图片后缀。
 * @param sizes 按请求顺序排列的图片字节数
 * @returns cut：前多少张应丢弃；count/bytes：保留的图片数量与字节数
 */
export function retainedImages(
  sizes: readonly number[],
  transport: ImageBudgetTransport,
  limits: ImageBudgetLimits = {},
): { cut: number; count: number; bytes: number } {
  const budget = IMAGE_BUDGETS[transport];
  const maxCount = limits.count ?? Infinity;
  const targetCount = maxCount <= 1 ? maxCount : Math.floor(maxCount * 0.75);
  let cut = 0;
  let bytes = 0;
  for (let index = 0; index < sizes.length; index += 1) {
    bytes += sizes[index]!;
    const countTarget = index + 1 - cut > maxCount ? targetCount : Infinity;
    let byteTarget = bytes > budget.trigger ? budget.target : Infinity;
    if (limits.bytes && bytes > limits.bytes.trigger) {
      byteTarget = Math.min(byteTarget, limits.bytes.target);
    }
    while (bytes > byteTarget || index + 1 - cut > countTarget) {
      bytes -= sizes[cut]!;
      cut += 1;
    }
  }
  return { cut, count: sizes.length - cut, bytes };
}
