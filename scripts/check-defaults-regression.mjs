#!/usr/bin/env node
/**
 * 默认关闭项的回归检查。
 *
 * 本分支走「保留上游代码、只关开关」的路线：不删遥测实现，靠默认值让它们不启用。
 * 代价是上游同步可能悄悄让开关失效——采样器被移出总开关、默认值被改回 true、
 * 更新源被指回厂商域名。这里把这些不变量固化成断言，供 CI 与本地检查使用。
 *
 * 用法：node scripts/check-defaults-regression.mjs
 * 退出码：0 全部通过；1 有断言失败（会列出文件与原因）
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];

function read(relativePath) {
  try {
    return readFileSync(join(repoRoot, relativePath), "utf8");
  } catch (error) {
    failures.push(`${relativePath}: 无法读取（${error.code ?? "unknown"}）`);
    return null;
  }
}

/** 断言文件中存在某片段。 */
function expectContains(relativePath, snippet, reason) {
  const content = read(relativePath);
  if (content === null) return;
  if (!content.includes(snippet)) {
    failures.push(`${relativePath}: 缺少「${snippet}」—— ${reason}`);
  }
}

/** 断言文件中不存在某片段。 */
function expectAbsent(relativePath, snippet, reason) {
  const content = read(relativePath);
  if (content === null) return;
  if (content.includes(snippet)) {
    failures.push(`${relativePath}: 仍包含「${snippet}」—— ${reason}`);
  }
}

/** 断言没有任何一行匹配该正则。 */
function expectNoLineMatching(relativePath, pattern, reason) {
  const content = read(relativePath);
  if (content === null) return;
  const matched = content
    .split("\n")
    .map((line, index) => [line, index + 1])
    .filter(([line]) => pattern.test(line));
  for (const [line, lineNumber] of matched) {
    failures.push(`${relativePath}:${lineNumber}: 「${line.trim()}」—— ${reason}`);
  }
}

// ── 遥测：默认关闭，且采样器必须落在总开关内 ────────────────────────────────

expectAbsent(
  "packages/shared/src/env.ts",
  "export const ZCODE_TELEMETRY_ENABLED: boolean = true;",
  "遥测总开关又被写死为 true，运维未配置端点时也会初始化上报",
);
expectContains(
  "packages/shared/src/env.ts",
  'process.env.ZCODE_TELEMETRY_ENABLED',
  "遥测总开关应读运行时环境变量，保持默认关闭、可显式开启",
);

// 遥测装配调用必须落在总开关块内。这里用语法树判断，不依赖缩进：
// 缩进启发式在调用被移进其它嵌套块、或格式化风格变化时会漏报。

const TELEMETRY_BOOTSTRAP_PATH = "packages/desktop/src/main/index.ts";

/** 已知的遥测装配调用：既要求存在，也要求落在总开关块内。 */
const TELEMETRY_BOOTSTRAP_CALLS = [
  "configureDesktopStabilityTelemetry",
  "configureDesktopResourceTelemetry",
  "configureDesktopNetworkTelemetry",
  "configureDesktopMcpTelemetry",
  "registerDesktopStabilityMonitors",
  "registerDesktopResourceTelemetry",
  "registerRendererHeapSampleIpc",
  "registerDesktopZCodeDataSizeTelemetry",
  "registerDesktopNetworkTelemetry",
];

/** 与已知清单同一命名族：上游新增的采样器/注册调用会命中这里。 */
const TELEMETRY_BOOTSTRAP_CALL_PATTERN =
  /^(?:configureDesktop\w*Telemetry|registerDesktop\w+|registerRendererHeapSampleIpc)$/;

/**
 * 收集遥测装配调用及其位置。found 是出现过的匹配调用名，
 * escaped 是逃逸在总开关块之外的调用位置描述。
 */
function inspectTelemetryBootstrapCalls(relativePath) {
  const content = read(relativePath);
  if (content === null) return null;
  const sourceFile = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true);

  // 仅承认对 ZCODE_TELEMETRY_ENABLED 的正合取断言（如 if (ZCODE_TELEMETRY_ENABLED && ...)），
  // 排除 !ZCODE_TELEMETRY_ENABLED、=== false 与 || 旁路。
  const isPositiveTelemetryGuard = (expr) => {
    const inner = unwrapExpression(expr) ?? expr;
    if (ts.isIdentifier(inner) && inner.text === "ZCODE_TELEMETRY_ENABLED") {
      return true;
    }
    if (
      ts.isBinaryExpression(inner) &&
      inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return isPositiveTelemetryGuard(inner.left) || isPositiveTelemetryGuard(inner.right);
    }
    return false;
  };
  const enabledBlocks = [];
  const findBlocks = (node) => {
    if (ts.isIfStatement(node) && isPositiveTelemetryGuard(node.expression)) {
      enabledBlocks.push(node.thenStatement);
    }
    ts.forEachChild(node, findBlocks);
  };
  findBlocks(sourceFile);

  const insideEnabledBlock = (node) =>
    enabledBlocks.some((block) => node.pos >= block.pos && node.end <= block.end);

  const found = new Set();
  const escaped = [];
  const visitCalls = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null;
      if (name !== null && TELEMETRY_BOOTSTRAP_CALL_PATTERN.test(name)) {
        found.add(name);
        if (!insideEnabledBlock(node)) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          escaped.push(`${relativePath}:${line + 1}: ${name}(...)`);
        }
      }
    }
    ts.forEachChild(node, visitCalls);
  };
  visitCalls(sourceFile);

  return { found, escaped };
}

{
  const result = inspectTelemetryBootstrapCalls(TELEMETRY_BOOTSTRAP_PATH);
  if (result !== null) {
    for (const location of result.escaped) {
      failures.push(
        `${location} —— 遥测采样器/注册调用逃逸在 ZCODE_TELEMETRY_ENABLED 块之外，会在端点为空的部署里常驻`,
      );
    }
    for (const name of TELEMETRY_BOOTSTRAP_CALLS) {
      if (!result.found.has(name)) {
        failures.push(
          `${TELEMETRY_BOOTSTRAP_PATH}: 未找到 ${name} 的调用 —— 遥测装配被改写或改名，请同步更新本脚本与 UPSTREAM.md`,
        );
      }
    }
  }
}

expectAbsent(
  "packages/desktop/src/main/appCrashCaptureBootstrap.ts",
  "initializeCrashCapture(logger, true)",
  "崩溃采集硬编码为「ARMS 已接管」，遥测关闭时会连本地采集一起丢掉",
);

expectContains(
  "apps/zcode-cli/packages/telemetry/src/bootstrap.ts",
  "isExplicitlyEnabled",
  "CLI 模型遥测应由「未设置即启用」改为「必须显式启用」",
);
expectAbsent(
  "apps/zcode-cli/packages/telemetry/src/bootstrap.ts",
  "isExplicitlyDisabled(env.ZCODE_MODEL_TELEMETRY_ENABLED)",
  "CLI 模型遥测又回到「未设置即启用」的语义",
);

// ── 厂商服务：策略默认值必须逐项断言 ────────────────────────────────────────
//
// 只断言「键名存在」守不住这条不变量：把 false 改成 true 同样能通过，而「厂商服务与
// 官方账号派生凭据默认关闭」正是本分支的核心行为。这里用语法树读出对象字面量的字面量
// 值逐项比对，并把未登记的新增策略项视为失败——否则新增的开关会悄悄逃过约束。

const libfFeaturesPath = "packages/shared/src/libre-features.ts";

/** 期望的默认值；键集合同时是「已登记」的边界，新增策略项必须出现在这里。 */
const LIBRE_VENDOR_SERVICE_DEFAULTS = {
  officialAccountLogin: false,
  conversationShare: false,
  feedback: false,
  codingPlanPurchase: false,
  pluginMarketplaceRemoteSource: false,
  marketingTouch: false,
  officialClientConfig: false,
  officialClientScenes: false,
  selfHostedReleaseUpdates: true,
  vendorCommunityLinks: false,
  officialAccountCredentials: false,
};

/** 剥掉 `as const` / 括号等包装，取到真正的表达式。 */
function unwrapExpression(node) {
  let current = node;
  while (
    current !== undefined &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

/** 读出对象字面量各属性的字面量值；布尔按布尔返回，其余取源码文本。 */
function readObjectLiteralValues(sourceText, variableName) {
  const sourceFile = ts.createSourceFile(variableName, sourceText, ts.ScriptTarget.Latest, true);
  let literal = null;
  const findLiteral = (node) => {
    if (
      literal === null &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === variableName
    ) {
      const initializer = unwrapExpression(node.initializer);
      if (initializer !== undefined && ts.isObjectLiteralExpression(initializer)) {
        literal = initializer;
      }
    }
    ts.forEachChild(node, findLiteral);
  };
  findLiteral(sourceFile);
  if (literal === null) return null;
  const values = new Map();
  for (const property of literal.properties) {
    if (!ts.isPropertyAssignment(property)) {
      throw new Error(`LIBRE_VENDOR_SERVICES 包含非字面量属性写法：${property.getText(sourceFile)}`);
    }
    const key = property.name.getText(sourceFile);
    const initializer = property.initializer;
    if (initializer.kind === ts.SyntaxKind.TrueKeyword) values.set(key, true);
    else if (initializer.kind === ts.SyntaxKind.FalseKeyword) values.set(key, false);
    else values.set(key, initializer.getText(sourceFile));
  }
  return values;
}

{
  const content = read(libfFeaturesPath);
  if (content !== null) {
    const defaults = readObjectLiteralValues(content, "LIBRE_VENDOR_SERVICES");
    if (defaults === null) {
      failures.push(
        `${libfFeaturesPath}: 找不到 LIBRE_VENDOR_SERVICES 对象字面量 —— 策略总表被改写或改名，请同步更新本脚本与 UPSTREAM.md`,
      );
    } else {
      for (const [key, expected] of Object.entries(LIBRE_VENDOR_SERVICE_DEFAULTS)) {
        const actual = defaults.get(key);
        if (!defaults.has(key)) {
          failures.push(`${libfFeaturesPath}: 缺少策略项 ${key} —— 对应的服务或凭据门禁会失去依据`);
        } else if (actual !== expected) {
          failures.push(
            `${libfFeaturesPath}: ${key} 的默认值是 ${String(actual)}，本分支要求 ${String(expected)} ——「默认关闭」是分支核心行为，不要改回`,
          );
        }
      }
      for (const key of defaults.keys()) {
        if (!Object.hasOwn(LIBRE_VENDOR_SERVICE_DEFAULTS, key)) {
          failures.push(
            `${libfFeaturesPath}: 新增策略项 ${key} 未登记 —— 请在 check-defaults-regression.mjs 里声明它的期望默认值`,
          );
        }
      }
    }
  }
}
expectContains(
  "packages/ui/src/settings/VendorServicesSection.tsx",
  "LIBRE_VENDOR_SERVICES",
  "设置页的厂商服务开关应引用策略模块作为默认值",
);

// 客户端远端配置与运营场景：这些请求不在用户可见的“登录/套餐”入口里，漏接装配点
// 时回归最容易被忽略，却会持续把设备信息送到官方端点。
for (const [path, token, reason] of [
  [
    "packages/desktop/src/main/index.ts",
    "LIBRE_VENDOR_SERVICES.officialClientConfig",
    "启动强制升级 gate 应受策略门禁，否则会重新读取上游 minimalVersion",
  ],
  [
    "packages/services/src/node.ts",
    "LIBRE_VENDOR_SERVICES.officialClientScenes",
    "客户端场景服务应受策略门禁，否则会重新请求上游 /api/v1/client/scenes",
  ],
  [
    "packages/services/src/node.ts",
    "LIBRE_VENDOR_SERVICES.marketingTouch",
    "营销推送服务应受策略门禁，否则会重新轮询上游 /api/v1/marketing/touch",
  ],
  [
    "packages/services/src/node.ts",
    "LIBRE_VENDOR_SERVICES.officialClientConfig",
    "内置 Provider 配置的远端刷新应受策略门禁，否则启动即请求上游 /api/v1/client/configs 并每 60 秒轮询",
  ],
]) {
  expectContains(path, token, reason);
}

// 反馈入口必须逐处门禁：统一消费用户开关 useVendorServiceEnabled("feedback")（默认关闭），
// 漏掉任何一处都会在关闭状态下仍露出反馈按钮。
for (const path of [
  "packages/ui/src/WorkspaceHelpMenuButton.tsx",
  "packages/ui/src/ChatErrorBanner.tsx",
  "packages/ui/src/WindowsCaptionMenuButton.tsx",
  "packages/ui/src/v4/SessionSubscriptionErrorPanel.tsx",
  "packages/ui/src/TaskListItem.tsx",
  "packages/ui/src/project-sidebar/grouped/task-row.tsx",
  "packages/ui/src/WorkspaceHeaderSections.tsx",
  "packages/ui/src/remote-connection/RemoteConnectionConnectingStep.tsx",
]) {
  expectContains(
    path,
    'useVendorServiceEnabled("feedback")',
    "反馈入口应统一消费用户开关 useVendorServiceEnabled(\"feedback\")（默认关闭）",
  );
}
expectContains(
  "packages/ui/src/quickpick/quickPickCommands.ts",
  "feedbackEnabled = LIBRE_VENDOR_SERVICES.feedback",
  "命令面板反馈命令应接受 feedbackEnabled 并默认回落 LIBRE_VENDOR_SERVICES.feedback",
);

// 社群入口只认本分支自有地址，不再接受厂商远端下发的 community_urls。
// 只断言门禁存在：上游的远端优先分支按设计保留在开关之后，默认走不到。
expectContains(
  "packages/shared/src/remoteAppConfig.ts",
  "LIBRE_COMMUNITY_URL",
  "社群入口应固定指向本分支自有入口，避免被厂商远端配置覆盖",
);
expectContains(
  "packages/shared/src/remoteAppConfig.ts",
  "LIBRE_VENDOR_SERVICES.vendorCommunityLinks",
  "社群入口解析缺少分支策略门禁，厂商远端配置会重新生效",
);

// 「紫夜」主题在所有平台统一使用纯色背景（取消半透明），同时桌面 Linux 早期默认启用
// ozone-platform-hint=auto（Wayland 会话走原生 Wayland 并启用 IME）。
{
  const stylesContent = read("packages/ui/src/styles.css");
  if (stylesContent !== null) {
    const duskMatch = stylesContent.match(/\.theme-zai-dusk\s*\{([\s\S]*?)\}/);
    if (!duskMatch) {
      failures.push("packages/ui/src/styles.css: 未找到 .theme-zai-dusk 主题块");
    } else {
      const duskBody = duskMatch[1];
      const opaqueKeys = [
        "--color-background",
        "--color-background-win-alt",
        "--color-background-alt",
        "--color-sidebar",
        "--color-header",
        "--color-panel",
        "--color-tab",
        "--color-tab-active",
        "--color-card",
        "--color-popover",
        "--color-popover-header",
        "--color-input",
        "--color-menu",
        "--color-toast",
        "--color-tooltip",
      ];
      for (const token of opaqueKeys) {
        const lineMatch = duskBody.match(new RegExp(`${token}:\\s*([^;]+);`));
        if (!lineMatch) {
          failures.push(`packages/ui/src/styles.css: .theme-zai-dusk 缺少 ${token}`);
        } else {
          const val = lineMatch[1].trim();
          if (!/^#[0-9a-fA-F]{6}$/.test(val)) {
            failures.push(
              `packages/ui/src/styles.css: .theme-zai-dusk 的 ${token} 应为 6 位不透明纯色十六进制值，当前为 "${val}"`,
            );
          }
        }
      }
    }
  }
}
expectContains(
  "packages/desktop/src/main/index.ts",
  'import "./desktopEarlyLinuxWaylandBootstrap.js";',
  "桌面 main 入口缺少 Linux Wayland 早期引导导入",
);
expectContains(
  "packages/desktop/src/main/desktopLinuxWaylandBootstrap.ts",
  'appendSwitch("ozone-platform-hint", "auto")',
  "Linux Wayland 引导未设置 ozone-platform-hint=auto",
);

// 官方账号登录默认关闭：渠道列表在服务端被过滤成空，UI 侧还留着入口的话，
// 点开只会落到「没有可用登录提供方」的空页面，模型改用 API Key 接入。
for (const [path, reason] of [
  [
    "packages/ui/src/quickpick/quickPickCommands.ts",
    "命令面板的「登录」命令应受策略门禁，否则默认关闭时会露出一个打不开的空页面",
  ],
  [
    "packages/ui/src/WelcomeScreen.tsx",
    "登录面板应受策略门禁，否则可能被切到没有可用渠道的官方登录视图",
  ],
  [
    "packages/ui/src/Root.tsx",
    "账号菜单的「登录」入口应受策略门禁，否则默认关闭时仍会露出官方账号入口",
  ],
]) {
  expectContains(path, "LIBRE_VENDOR_SERVICES.officialAccountLogin", reason);
}

// 官方账号派生凭据必须在存储层就被挡住。只关登录入口不够：官方客户端把登录 JWT
// 与账号级 api-key 写进共享的 .zcode，不拦存储层的话本分支仍会借官方登录态跑套餐，
// 而开源版不承诺官方产品的功能与活动政策，且 JWT 到期这里无法自助刷新。
// 策略项本身的存在与默认值由上面的 LIBRE_VENDOR_SERVICE_DEFAULTS 断言覆盖。
for (const [path, reason] of [
  [
    "packages/services/src/credential/credentialService.ts",
    "Services 侧凭据存储未拦截官方账号派生凭据",
  ],
  [
    "apps/zcode-cli/packages/adapters/src/auth/shared-credentials.ts",
    "CLI 侧凭据存储未拦截官方账号派生凭据",
  ],
]) {
  expectContains(path, "isOfficialAccountCredentialKey", reason);
}

// 官方账号登录默认关闭，且保留显式开启的逃生舱。
// 实现可以写死 false，也可以引用策略常量；两种都表示默认关闭，但绝不能是 enabled: true。
for (const path of [
  "packages/services/src/oauth/providers/zaiProviderConfig.ts",
  "packages/services/src/oauth/providers/bigmodelProviderConfig.ts",
]) {
  expectAbsent(path, "enabled: true", "官方账号登录重新变为默认开启");
  expectContains(
    path,
    "LIBRE_VENDOR_SERVICES.officialAccountLogin",
    "官方账号登录的默认值应来自分支策略，避免与 libre-features.ts 分叉",
  );
}

// ── 应用内更新：只检测自有 Release，不回流厂商 ──────────────────────────────

expectContains(
  "packages/desktop/src/main/githubReleaseUpdates.ts",
  "wenyinos/ZCode-Libre",
  "自有 Release 检测应指向本仓库",
);
expectContains(
  "packages/desktop/src/main/autoUpdater.ts",
  "LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates",
  "更新检查应保留自有 Release 分流，否则会回落到厂商 manifest",
);
// 启动检查必须排在 initAutoUpdater 函数体内部的「自有 Release 分流」早退之后；
// 过去用全局 indexOf 会恒命中文件顶部的 isVendorManifestUpdateEnabled()（假阴性）。
{
  const relativePath = "packages/desktop/src/main/autoUpdater.ts";
  const content = read(relativePath);
  if (content !== null) {
    const sourceFile = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true);
    let initBody = null;
    const findInit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "initAutoUpdater" && node.body) {
        initBody = node.body;
      }
      ts.forEachChild(node, findInit);
    };
    findInit(sourceFile);
    if (initBody === null) {
      failures.push(`${relativePath}: 未找到 initAutoUpdater 函数声明`);
    } else {
      let guardIdx = -1;
      let startupIdx = -1;
      let pollIdx = -1;
      // 检查 initAutoUpdater 顶层语句顺序：自有 Release 早退必须在启动检查与轮询之前
      // （嵌套回调内部的 ensureAutoUpdatePollInterval 已由其自身首行门禁保护）。
      initBody.statements.forEach((stmt, idx) => {
        if (
          guardIdx < 0 &&
          ts.isIfStatement(stmt) &&
          stmt.expression.getText(sourceFile).includes("LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates") &&
          stmt.thenStatement.getText(sourceFile).includes("return")
        ) {
          guardIdx = idx;
        }
        if (ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression)) {
          const calleeText = stmt.expression.expression.getText(sourceFile);
          if (
            startupIdx < 0 &&
            calleeText === "triggerCheckForUpdates" &&
            stmt.expression.arguments[0]?.getText(sourceFile) === '"startup"'
          ) {
            startupIdx = idx;
          }
          if (pollIdx < 0 && calleeText === "ensureAutoUpdatePollInterval") {
            pollIdx = idx;
          }
        }
      });
      if (guardIdx < 0) {
        failures.push(`${relativePath}: initAutoUpdater 内部缺少自有 Release 顶层早退分流判定`);
      } else {
        if (startupIdx >= 0 && startupIdx < guardIdx) {
          failures.push(
            `${relativePath}: initAutoUpdater 中启动检查排在自有 Release 分流之前，会向厂商 manifest 发请求`,
          );
        }
        if (pollIdx >= 0 && pollIdx < guardIdx) {
          failures.push(
            `${relativePath}: initAutoUpdater 中轮询启动排在自有 Release 分流之前，会向厂商 manifest 发请求`,
          );
        }
      }
    }
  }
}

// 自有 Release 分流必须排在 flavor 闸之前：上游 v3.15.1 的 enabled 叠加了构建期开关
// （公开仓库不注入 → false），若 flavor 闸先判，打包后的手动检查恒为 dev-skipped，
// 提示"开发环境不检查更新"，自有更新链路整条失效。两条锚点各只出现一次，比较位置即可。
{
  const content = read("packages/desktop/src/main/autoUpdater.ts");
  if (content !== null) {
    const selfHostedIndex = content.indexOf("runSelfHostedReleaseCheck(targetWindow);");
    const flavorGateIndex = content.indexOf(
      "skip manual check: updater disabled for this product flavor",
    );
    if (selfHostedIndex >= 0 && flavorGateIndex >= 0 && selfHostedIndex > flavorGateIndex) {
      failures.push(
        "packages/desktop/src/main/autoUpdater.ts: 自有 Release 分流排在 flavor 闸之后，构建期未启用厂商更新时手动检查会恒为 dev-skipped",
      );
    }
  }
}

// init 的启用条件必须并上自有 Release 分支：只按上游条件（production && 构建期开关）
// 会把公开仓库构建的 enabled 置 false，进一步触发上面的 flavor 闸。
expectContains(
  "packages/desktop/src/main/index.ts",
  "ZCODE_AUTO_UPDATE_ENABLED || LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates",
  "initAutoUpdater 的启用条件未包含自有 Release 分支，公开仓库构建会禁用整条更新链路",
);

// 厂商 manifest 通道的所有入口都必须过 Libre 门禁。只挡 init 末尾的启动检查与首次轮询
// 不够：轮询表由 setAutoUpdaterMenuState 装配，自有 Release 检查自身也会触发状态变化，
// 一旦装表就会按厂商 manifest 轮询、把官方版本当可用更新自动弹窗
// （2026-10-17 实测：点一次"检查更新"后 15 分钟弹出官方 3.15.3）。
{
  const content = read("packages/desktop/src/main/autoUpdater.ts");
  if (content !== null) {
    if (content.indexOf("function isVendorManifestUpdateEnabled()") < 0) {
      failures.push(
        "packages/desktop/src/main/autoUpdater.ts: 缺少厂商 manifest 通道的统一门禁 isVendorManifestUpdateEnabled",
      );
    }
    // 轮询装配点：从函数头到 setInterval 之间必须出现门禁判定。
    const pollFnIndex = content.indexOf("function ensureAutoUpdatePollInterval()");
    const pollSetIntervalIndex = content.indexOf("autoUpdatePollTimer = setInterval");
    if (pollFnIndex >= 0 && pollSetIntervalIndex > pollFnIndex) {
      const pollBody = content.slice(pollFnIndex, pollSetIntervalIndex);
      if (!pollBody.includes("isVendorManifestUpdateEnabled()")) {
        failures.push(
          "packages/desktop/src/main/autoUpdater.ts: 轮询装配点未过 Libre 门禁，自有模式会按厂商 manifest 轮询并自动弹出官方版本更新",
        );
      }
    }
  }
}

// ── 桌面 Main 的跨包标识符必须真的被导入 ────────────────────────────────────
// 合并时最容易丢 `@zcode/shared` 的 import 行；使用 AST 收集全部 @zcode/shared 导入声明，
// 避免多处 import 语句时 indexOf 截断产生误报或漏报。
{
  const relativePath = "packages/desktop/src/main/index.ts";
  const content = read(relativePath);
  if (content !== null) {
    const sourceFile = ts.createSourceFile(relativePath, content, ts.ScriptTarget.Latest, true);
    const imported = new Set();
    for (const stmt of sourceFile.statements) {
      if (
        ts.isImportDeclaration(stmt) &&
        ts.isStringLiteral(stmt.moduleSpecifier) &&
        stmt.moduleSpecifier.text === "@zcode/shared" &&
        stmt.importClause &&
        !stmt.importClause.isTypeOnly &&
        stmt.importClause.namedBindings &&
        ts.isNamedImports(stmt.importClause.namedBindings)
      ) {
        for (const el of stmt.importClause.namedBindings.elements) {
          if (!el.isTypeOnly) imported.add(el.name.text);
        }
      }
    }
    const used = new Set();
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const name = node.text;
        if (name.startsWith("ZCODE_") || name === "LIBRE_VENDOR_SERVICES") {
          const parent = node.parent;
          const isPropertyAccessName =
            ts.isPropertyAccessExpression(parent) && parent.name === node;
          const isPropertyName = ts.isPropertyAssignment(parent) && parent.name === node;
          const isImportSpecifier = ts.isImportSpecifier(parent);
          const isTypeRef = ts.isTypeNode(parent);
          if (!isPropertyAccessName && !isPropertyName && !isImportSpecifier && !isTypeRef) {
            used.add(name);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    for (const name of used) {
      if (!imported.has(name)) {
        failures.push(`${relativePath}: ${name} 被使用但未从 @zcode/shared 导入，产物会 ReferenceError 并中断启动建窗`);
      }
    }
  }
}

// ── 关键消费点门禁断言（防上游重构绕过） ────────────────────────────────────

expectContains(
  "packages/services/src/credential/credentialService.ts",
  "async loadMany(keys)",
  "credentialService.ts 缺少 loadMany",
);
expectContains(
  "packages/services/src/credential/credentialService.ts",
  "isOfficialAccountCredentialKey(validatedKey)",
  "credentialService.ts 的 load/recoverUnreadable 未检查官方凭据隔离",
);
expectContains(
  "apps/zcode-cli/packages/adapters/src/auth/shared-credentials.ts",
  "!LIBRE_VENDOR_SERVICES.officialAccountCredentials",
  "CLI shared-credentials.ts 缺少官方凭据隔离",
);
expectContains(
  "packages/desktop/src/preinstalled-tools/process.ts",
  "preinstalledToolsAutoInstall ?? false",
  "预置工具冷启动自动下载默认值被改回 true",
);
expectContains(
  "packages/desktop/src/main/desktopCommandHandlers.ts",
  "LIBRE_VENDOR_SERVICES.vendorCommunityLinks",
  "desktopCommandHandlers.ts 社群链接未前置门禁，冷启动会请求 zcode.z.ai",
);
expectContains(
  "packages/web/src/communityUrl.ts",
  "LIBRE_VENDOR_SERVICES.vendorCommunityLinks",
  "Web communityUrl.ts 未前置门禁，冷启动会请求 zcode.z.ai",
);
expectContains(
  "packages/shared/src/plugin-marketplaces.ts",
  "LIBRE_VENDOR_SERVICES.pluginMarketplaceRemoteSource",
  "插件市场默认远端源未受策略门禁",
);
expectContains(
  "packages/services/src/feedback/feedbackHttpClient.ts",
  "isVendorServiceEnabled(\"feedback\")",
  "FeedbackHttpClient 未走用户开关 isVendorServiceEnabled(\"feedback\")",
);
expectContains(
  "packages/services/src/node.ts",
  "isVendorServiceEnabled(\"conversationShare\")",
  "node.ts 会话分享未走用户开关 isVendorServiceEnabled(\"conversationShare\")",
);
expectContains(
  "packages/ui/src/settings/CodingPlanUpgradeDialogProvider.tsx",
  "useVendorServiceEnabled(\"codingPlanPurchase\")",
  "CodingPlanUpgradeDialogProvider 未走用户开关 useVendorServiceEnabled(\"codingPlanPurchase\")",
);
expectContains(
  "packages/services/src/telemetry/telemetryCore.ts",
  "!ZCODE_TELEMETRY_ENABLED || !REPORT_ENDPOINT",
  "telemetryCore.ts 缺少 ZCODE_TELEMETRY_ENABLED 运行时双防线",
);

// ── 登录门禁：不得把 providerFamilyDomain 重新加回 ──────────────────────────

expectNoLineMatching(
  "packages/ui/src/root/useProviderAvailabilityLoginEntryGuard.ts",
  /shouldOpenLoginEntry\s*=\s*.*providerFamilyDomain/,
  "登录门禁又依赖 providerFamilyDomain，只用 API Key 的用户会再次被登录页拦截",
);

// ── 品牌：远端请求不得回落到厂商域名 ────────────────────────────────────────

expectAbsent(
  "packages/desktop/scripts/desktop-product-identity.mjs",
  "dev.zcode.app",
  "应用标识回落到上游 appId",
);

if (failures.length > 0) {
  console.error("默认关闭项检查未通过：\n");
  for (const failure of failures) {
    console.error(`  ✗ ${failure}`);
  }
  console.error(
    `\n共 ${failures.length} 项。这些不变量是分支的核心行为，修复后再提交；\n` +
      `若上游确实改变了实现方式，请同步更新本脚本与 UPSTREAM.md 的登记。`,
  );
  process.exit(1);
}

console.log("默认关闭项检查通过：遥测、厂商服务、登录门禁与更新源均保持本分支约定。");
