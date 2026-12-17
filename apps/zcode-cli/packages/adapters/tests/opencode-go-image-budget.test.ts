import { describe, expect, it } from "vitest";
import {
  ImageLimitMemo,
  parseImageCountLimit,
  retainedImages,
} from "../src/model/opencode-go-pool/image-budget.js";

const MiB = 1024 * 1024;

describe("retainedImages", () => {
  it("未超预算时全部保留", () => {
    expect(retainedImages([MiB, MiB], "http")).toEqual({ cut: 0, count: 2, bytes: 2 * MiB });
  });

  it("超过数量限制时保留最近后缀（数量在目标与上限之间摆动）", () => {
    const sizes = Array.from({ length: 10 }, () => 1 * MiB);
    const result = retainedImages(sizes, "http", { count: 4 });
    // 参考实现用 75% 目标做滞后裁剪：结果落在 [3, 4] 内，只裁掉最旧的。
    expect(result.count).toBeLessThanOrEqual(4);
    expect(result.count).toBeGreaterThanOrEqual(3);
    expect(result.cut).toBeGreaterThanOrEqual(6);
  });

  it("追加更多图片不会找回已丢弃的旧图（裁剪单调）", () => {
    const base = Array.from({ length: 6 }, () => 10 * MiB);
    const first = retainedImages(base, "http", { count: 4 });
    const extended = retainedImages([...base, ...Array.from({ length: 3 }, () => 10 * MiB)], "http", {
      count: 4,
    });
    expect(extended.cut).toBeGreaterThanOrEqual(first.cut);
    expect(extended.count).toBeLessThanOrEqual(4);
  });

  it("字节超过触发阈值时裁到目标预算", () => {
    // http 触发 50MiB、目标 30MiB：6 张 10MiB 应裁到 3 张。
    const result = retainedImages(Array.from({ length: 6 }, () => 10 * MiB), "http");
    expect(result.count).toBe(3);
    expect(result.bytes).toBe(30 * MiB);
  });

  it("网关学习到更小窗口时优先使用", () => {
    const result = retainedImages(Array.from({ length: 4 }, () => 5 * MiB), "http", {
      bytes: { trigger: 12 * MiB, target: 8 * MiB },
    });
    expect(result.count).toBe(2);
  });
});

describe("parseImageCountLimit", () => {
  it("识别明确的图片数量限制", () => {
    expect(parseImageCountLimit("At most 8 new images per request")).toBe(8);
    expect(parseImageCountLimit("maximum number of images is 4")).toBe(4);
    expect(parseImageCountLimit("image count limit: 2")).toBe(2);
  });

  it("不把字节/像素限制误判为数量", () => {
    expect(parseImageCountLimit("max 8 images of 5 MB each")).toBe(8);
    expect(parseImageCountLimit("limit of 2048 pixels")).toBeUndefined();
    expect(parseImageCountLimit("request body too large")).toBeUndefined();
  });
});

describe("ImageLimitMemo", () => {
  it("记住并覆盖限制，超过 512 条时淘汰最旧", () => {
    const memo = new ImageLimitMemo();
    memo.remember("k", 4);
    expect(memo.get("k")).toBe(4);
    memo.remember("k", 8);
    expect(memo.get("k")).toBe(8);
    for (let index = 0; index < 600; index += 1) memo.remember(`k${index}`, 1);
    expect(memo.get("k0")).toBeUndefined();
    expect(memo.get("k")).toBeUndefined();
    expect(memo.get("k599")).toBe(1);
  });
});
