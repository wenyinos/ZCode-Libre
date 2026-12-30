export interface LinuxWaylandCommandLineLike {
  hasSwitch(name: string): boolean;
  getSwitchValue?(name: string): string;
  appendSwitch(name: string, value?: string): void;
}

export interface LinuxWaylandAppLike {
  commandLine: LinuxWaylandCommandLineLike;
}

export interface LinuxWaylandBootstrapOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

/**
 * Linux 桌面默认启用 Wayland 自动选择与 IME 支持。
 * - 若用户未显式指定 `--ozone-platform`、`--ozone-platform-hint` 或 `ELECTRON_OZONE_PLATFORM_HINT`，
 *   追加 `ozone-platform-hint=auto`，让 Wayland 会话自动走原生 Wayland、X11 会话回落 X11。
 * - 在 Wayland 会话且未被显式强制 X11 时，启用 `enable-wayland-ime` 与 `wayland-text-input-version=3`。
 */
export function applyEarlyLinuxWaylandBootstrap(
  appLike: LinuxWaylandAppLike,
  options: LinuxWaylandBootstrapOptions = {},
): { ozoneAutoHintApplied: boolean; waylandImeApplied: boolean } {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return { ozoneAutoHintApplied: false, waylandImeApplied: false };
  }
  const env = options.env ?? process.env;
  const { commandLine } = appLike;

  const hasOzonePlatform = commandLine.hasSwitch("ozone-platform");
  const hasOzoneHintSwitch = commandLine.hasSwitch("ozone-platform-hint");
  const envHint = env.ELECTRON_OZONE_PLATFORM_HINT?.trim().toLowerCase() ?? "";

  let ozoneAutoHintApplied = false;
  if (!hasOzonePlatform && !hasOzoneHintSwitch && !envHint) {
    commandLine.appendSwitch("ozone-platform-hint", "auto");
    ozoneAutoHintApplied = true;
  }

  const explicitPlatform = hasOzonePlatform
    ? (commandLine.getSwitchValue?.("ozone-platform")?.trim().toLowerCase() ?? "")
    : "";
  const explicitHint = hasOzoneHintSwitch
    ? (commandLine.getSwitchValue?.("ozone-platform-hint")?.trim().toLowerCase() ?? envHint)
    : envHint;
  const forcedX11 = explicitPlatform === "x11" || explicitHint === "x11";
  const isWaylandSession =
    Boolean(env.WAYLAND_DISPLAY?.trim()) || env.XDG_SESSION_TYPE?.trim().toLowerCase() === "wayland";

  let waylandImeApplied = false;
  if (isWaylandSession && !forcedX11) {
    if (!commandLine.hasSwitch("enable-wayland-ime")) {
      commandLine.appendSwitch("enable-wayland-ime");
      waylandImeApplied = true;
    }
    if (!commandLine.hasSwitch("wayland-text-input-version")) {
      commandLine.appendSwitch("wayland-text-input-version", "3");
      waylandImeApplied = true;
    }
  }

  return { ozoneAutoHintApplied, waylandImeApplied };
}
