#!/usr/bin/env node
// 构建手机远控页面并放进桌面打包资源。单独入口，避免开发态每次 dev 都重新构建。
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(repoRoot, "packages/web");
const outputDir = join(
  repoRoot,
  "packages/desktop/bundled-resources/remote/v4",
);
const requireFromWeb = createRequire(join(webDir, "package.json"));
// vite 的 package.json exports 未暴露 ./bin/vite.js，改为从 package.json 的 bin 字段解析本地入口。
const vitePkgPath = requireFromWeb.resolve("vite/package.json");
const vitePkg = JSON.parse(readFileSync(vitePkgPath, "utf8"));
const viteBinEntry = typeof vitePkg.bin === "string" ? vitePkg.bin : vitePkg.bin?.vite;
if (!viteBinEntry) {
  throw new Error("[remote-v4] unable to resolve vite bin entry from vite/package.json");
}
const viteBinPath = join(dirname(vitePkgPath), viteBinEntry);

rmSync(outputDir, { recursive: true, force: true });

const startedAt = Date.now();
// 直接通过当前 Node 可执行文件调用本地 vite CLI，避免 Windows 下依赖 pnpm.cmd 与 shell: true。
const child = spawn(
  process.execPath,
  [
    viteBinPath,
    "build",
    "--base=/remote/v4/",
    "--outDir",
    outputDir,
  ],
  {
    cwd: webDir,
    env: { ...process.env, VITE_WEB_REMOTE_CONTROL_ROUTE_PATH: "/remote/v4" },
    stdio: "inherit",
  },
);

const exitCode = await new Promise((resolveExit) => {
  child.once("error", (error) => {
    console.error("[remote-v4] failed to start vite build", error);
    resolveExit(1);
  });
  child.once("exit", (code) => resolveExit(code ?? 1));
});
if (exitCode !== 0) {
  process.exit(exitCode);
}

const indexPath = join(outputDir, "index.html");
if (!existsSync(indexPath)) {
  console.error(`[remote-v4] build finished without ${indexPath}`);
  process.exit(1);
}

const bytes = statSync(indexPath).size;
console.log(
  `[remote-v4] built ${outputDir} in ${Date.now() - startedAt}ms (index ${bytes} bytes)`,
);
