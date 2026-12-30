import { describe, expect, it } from "vitest";
import { applyEarlyLinuxWaylandBootstrap } from "../src/main/desktopLinuxWaylandBootstrap.js";

function createFakeApp(initialSwitches: Record<string, string> = {}) {
  const switches = new Map(Object.entries(initialSwitches));
  const appended: Array<[string, string | undefined]> = [];
  return {
    switches,
    appended,
    app: {
      commandLine: {
        hasSwitch: (name: string) => switches.has(name),
        getSwitchValue: (name: string) => switches.get(name) ?? "",
        appendSwitch: (name: string, value?: string) => {
          switches.set(name, value ?? "");
          appended.push([name, value]);
        },
      },
    },
  };
}

describe("applyEarlyLinuxWaylandBootstrap", () => {
  it("enables ozone-platform-hint=auto and Wayland IME on Linux Wayland sessions", () => {
    const fake = createFakeApp();
    const result = applyEarlyLinuxWaylandBootstrap(fake.app, {
      platform: "linux",
      env: { WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" },
    });
    expect(result).toEqual({ ozoneAutoHintApplied: true, waylandImeApplied: true });
    expect(fake.switches.get("ozone-platform-hint")).toBe("auto");
    expect(fake.switches.has("enable-wayland-ime")).toBe(true);
    expect(fake.switches.get("wayland-text-input-version")).toBe("3");
  });

  it("enables ozone-platform-hint=auto without IME on X11 sessions", () => {
    const fake = createFakeApp();
    const result = applyEarlyLinuxWaylandBootstrap(fake.app, {
      platform: "linux",
      env: { XDG_SESSION_TYPE: "x11" },
    });
    expect(result).toEqual({ ozoneAutoHintApplied: true, waylandImeApplied: false });
    expect(fake.switches.get("ozone-platform-hint")).toBe("auto");
    expect(fake.switches.has("enable-wayland-ime")).toBe(false);
  });

  it("respects explicit --ozone-platform=x11 and ELECTRON_OZONE_PLATFORM_HINT", () => {
    const fakeSwitch = createFakeApp({ "ozone-platform": "x11" });
    expect(
      applyEarlyLinuxWaylandBootstrap(fakeSwitch.app, {
        platform: "linux",
        env: { WAYLAND_DISPLAY: "wayland-0" },
      }),
    ).toEqual({ ozoneAutoHintApplied: false, waylandImeApplied: false });

    const fakeEnv = createFakeApp();
    expect(
      applyEarlyLinuxWaylandBootstrap(fakeEnv.app, {
        platform: "linux",
        env: { WAYLAND_DISPLAY: "wayland-0", ELECTRON_OZONE_PLATFORM_HINT: "x11" },
      }),
    ).toEqual({ ozoneAutoHintApplied: false, waylandImeApplied: false });
  });

  it("is a no-op on non-Linux platforms", () => {
    const fake = createFakeApp();
    expect(
      applyEarlyLinuxWaylandBootstrap(fake.app, {
        platform: "darwin",
        env: { WAYLAND_DISPLAY: "wayland-0" },
      }),
    ).toEqual({ ozoneAutoHintApplied: false, waylandImeApplied: false });
    expect(fake.appended).toHaveLength(0);
  });
});
