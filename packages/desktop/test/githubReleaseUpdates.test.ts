import { describe, expect, it, vi } from "vitest";
import {
  SELF_HOSTED_RELEASE_REPOSITORY,
  checkSelfHostedRelease,
  isReleaseNewerThan,
} from "../src/main/githubReleaseUpdates.js";

describe("githubReleaseUpdates", () => {
  it("compares semver including prereleases properly", () => {
    expect(isReleaseNewerThan("v4.2.5", "4.2.4")).toBe(true);
    expect(isReleaseNewerThan("4.2.5", "4.2.5-beta.1")).toBe(true);
    expect(isReleaseNewerThan("4.2.5-beta.2", "4.2.5-beta.1")).toBe(true);
    expect(isReleaseNewerThan("4.2.4", "4.2.4")).toBe(false);
    expect(isReleaseNewerThan("invalid", "4.2.4")).toBe(false);
  });

  it("returns available only for trusted GitHub release URLs", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            tag_name: "v4.3.0",
            html_url: `https://github.com/${SELF_HOSTED_RELEASE_REPOSITORY}/releases/tag/v4.3.0`,
            body: "notes",
            published_at: "2026-12-30T00:00:00Z",
          }),
          { status: 200 },
        ),
    );
    const result = await checkSelfHostedRelease("4.2.4", fetchImpl);
    expect(result).toEqual({
      kind: "available",
      currentVersion: "4.2.4",
      release: {
        version: "4.3.0",
        tagName: "v4.3.0",
        downloadUrl: `https://github.com/${SELF_HOSTED_RELEASE_REPOSITORY}/releases/tag/v4.3.0`,
        releaseNotes: "notes",
        publishedAt: "2026-12-30T00:00:00Z",
      },
    });
  });

  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https://evil.example.com/wenyinos/ZCode-Libre/releases/tag/v4.3.0",
    "http://github.com/wenyinos/ZCode-Libre/releases/tag/v4.3.0",
    "https://github.com/other-org/ZCode-Libre/releases/tag/v4.3.0",
  ])("rejects untrusted release html_url: %s", async (maliciousUrl) => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({
            tag_name: "v4.3.0",
            html_url: maliciousUrl,
          }),
          { status: 200 },
        ),
    );
    const result = await checkSelfHostedRelease("4.2.4", fetchImpl);
    expect(result).toEqual({ kind: "error", message: "invalid-response" });
  });

  it("handles null/array JSON payloads and skips draft/prerelease safely", async () => {
    for (const body of ["null", "[]", '"str"']) {
      const result = await checkSelfHostedRelease(
        "4.2.4",
        vi.fn<typeof fetch>(async () => new Response(body, { status: 200 })),
      );
      expect(result).toEqual({ kind: "error", message: "invalid-response" });
    }

    for (const flags of [{ draft: true }, { prerelease: true }]) {
      const result = await checkSelfHostedRelease(
        "4.2.4",
        vi.fn<typeof fetch>(
          async () =>
            new Response(
              JSON.stringify({
                tag_name: "v4.3.0",
                html_url: `https://github.com/${SELF_HOSTED_RELEASE_REPOSITORY}/releases/tag/v4.3.0`,
                ...flags,
              }),
              { status: 200 },
            ),
        ),
      );
      expect(result).toEqual({ kind: "up-to-date", currentVersion: "4.2.4" });
    }
  });

  it("maps 404 to up-to-date and 403/429/network failures to error", async () => {
    expect(
      await checkSelfHostedRelease(
        "4.2.4",
        vi.fn<typeof fetch>(async () => new Response(null, { status: 404 })),
      ),
    ).toEqual({ kind: "up-to-date", currentVersion: "4.2.4" });
    expect(
      await checkSelfHostedRelease(
        "4.2.4",
        vi.fn<typeof fetch>(async () => new Response(null, { status: 429 })),
      ),
    ).toEqual({ kind: "error", message: "http-429" });
    expect(
      await checkSelfHostedRelease(
        "4.2.4",
        vi.fn<typeof fetch>(async () => {
          throw new Error("boom");
        }),
      ),
    ).toEqual({ kind: "error", message: "network-unreachable" });
  });
});
