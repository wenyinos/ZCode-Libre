import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeAttachmentChecksum } from "../src/v4/attachmentUploadTransaction.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("computeAttachmentChecksum fallback (HTTP insecure context)", () => {
  it("matches node:crypto SHA-256 when crypto.subtle is unavailable", async () => {
    vi.stubGlobal("crypto", {});
    const samples = [
      new Uint8Array([]),
      new TextEncoder().encode("abc"),
      new TextEncoder().encode("hello ZCode-Libre mobile remote upload!"),
      new Uint8Array(Array.from({ length: 1024 }, (_, idx) => (idx * 31) & 0xff)),
      new Uint8Array(Array.from({ length: 55 }, (_, idx) => idx & 0xff)),
      new Uint8Array(Array.from({ length: 56 }, (_, idx) => idx & 0xff)),
      new Uint8Array(Array.from({ length: 64 }, (_, idx) => idx & 0xff)),
    ];
    for (const sample of samples) {
      const expected = `sha256:${createHash("sha256").update(sample).digest("hex")}`;
      await expect(computeAttachmentChecksum(sample)).resolves.toBe(expected);
    }
  });
});
