# 与上游同步

ZCode-Libre 是 [zai-org/ZCode](https://github.com/zai-org/ZCode) 的分支。本文件记录本分支相对上游的**全部故意偏离**，以及同步上游更新的流程。改动集中在少数文件，目的是让 `git merge upstream/main` 的冲突可枚举、可预期。

## 远端

```bash
git remote -v
# origin    https://github.com/<你的账号>/ZCode-Libre   （本分支）
# upstream  https://github.com/zai-org/ZCode            （上游，只读用于同步）
```

若 upstream 不存在：

```bash
git remote add upstream https://github.com/zai-org/ZCode
```

## 同步流程

```bash
# --no-tags 是必须的：上游与本分支用同一套 v3.14.x tag 名，但指向不同提交。
# 带 tags 抓取会让上游的同名 tag 与本地已有 tag 撞名（git 不会覆盖已存在的 tag），
# 于是本地 v3.14.3 可能指向上游的 29628c9 而不是本分支的发布提交，
# 之后按 tag 生成 changelog、比对发布基线都会算错。
git fetch upstream --no-tags

# 1) 先审计：列出上游待合入提交，并标出动了本分支偏离文件的那些
pnpm audit:upstream               # 加 --strict 可在有高危提交时以退出码 1 结束

git merge upstream/main          # 或按需 git rebase upstream/main

# 2) 解决冲突（热点文件见下节）
#    package.json 的 version 直接取上游的发布号（详见「版本号」一节）：
node -p "require('./package.json').version"
# 3) 上游新文案仍写着 ZCode，用脚本补齐品牌名
python3 scripts/apply-brand-naming.py --check    # 列出遗留项，退出码 1 表示有遗留
python3 scripts/apply-brand-naming.py --write    # 补齐

# 4) 回归验证：默认关闭项是否仍成立
pnpm check:defaults              # 遥测、厂商服务、登录门禁、更新源
pnpm typecheck
pnpm lint
pnpm architecture:check --changed
pnpm docs:stale-phrases:check
python3 scripts/apply-brand-naming.py --check
pnpm test:engineering            # 或 pnpm verify:pre-push
```

**硬规则（见 AGENTS.md「上游同步门禁」）**：合并上游之后必须先把上述门禁全部跑绿，才能推送 `main`、打 tag 或触发发布；门禁失败先修复再重跑，不得跳过，也不得"先推再补"。涉及桌面 / Web 构建链路时追加 `pnpm bootstrap` 与 `pnpm --filter @zcode/desktop prepare:remote-v4`。

若上游更新了 `public/logo/` 之外的图标源或应用名，另需检查下节「品牌资源」与「产品身份」。

### 版本号：直接用上游版本号，自研增量在其上继续加

主人 2026-10-13 改定；旧的「只对齐 `major.minor`、`patch` 自己走」作废。

- `package.json` 的 `version` **等于本次同步的上游发布版本号**：同步上游 v3.16.2，本分支就发 `3.16.2`，不要再自造与上游对不上的号。
- 本分支自己的补丁 / 特性发布，在该号之上继续 `patch +1`（上游 `3.16.2` → 下一次自研发布 `3.16.3`）；等下一次同步上游新版本时重新对齐上游号，继续这个规则。
- 历史：`3.15.1` → 自研补丁 `3.15.2`、`3.15.3`；同步上游跃迁到 `3.16.2` 时对齐上游号；`3.18.0`（对齐上游 v3.18.0）→ 自研补丁 `3.18.1`（隐藏「分享管理」死入口）；上游补发 v3.18.2 后自升 `3.18.2` → `3.18.3`（局域网手机远控）→ 同步上游 v3.18.2 源码后发 `3.18.4` → 同步上游 v4.0.0 发 `4.0.0` → 同步上游 v4.2.0 源码后发 `4.2.1`（OpenCode Go 增强渠道）→ `4.2.2`（内嵌渠道设置、删除额度胶囊、隐藏无效更新设置）→ `4.2.3`（当前会话实时生成速率）→ `4.2.4`（移动端草稿会话修复与生成速率信号）→ `4.2.5`（全量代码审查修复、紫夜全平台纯色与 Linux Wayland 模式）。
- 合并上游时 `package.json` 的 `version` 冲突：**取上游的值**（与旧规则相反）；合并后跑 `node -e "console.log(require('./package.json').version)"` 确认。
- 与上游同号意味着 **tag 名也同名**。抓取上游一律 `--no-tags`（见开头）；打本分支 tag 前先 `git tag -d <同名>` 删掉本地那条上游 tag（只删本地 ref，上游提交仍可由 `upstream/main` 可达），再把新 tag 推到 `origin`，绝不推 `upstream`。
- 必须是**标准 semver 三段式**。四段式（如 `3.14.3.1`）会让应用内更新检测失效：`packages/desktop/src/main/githubReleaseUpdates.ts` 用 `semver.coerce` 解析，`3.14.3.1` 被截断成 `3.14.3`，与上一版比较会判定为"已是最新"，连续的四段版本之间也无法排序。
- `version` 同时决定产物文件名（`ZCode-Libre-<version>-<平台>-<架构>.<ext>`、`ZCode-Libre-CLI-<version>.tar.gz`），改它等于改发布产物命名，见下节「产品身份」。

历史留痕：`v3.15.0` 是按旧规则发的（内容同步上游 v3.15.1 却打了 3.15.0），Release 页与产物名和上游对不上；该发布保留不动，自 `v3.15.1` 起改用本规则。

## 偏离上游的改动清单

### 1. 产品身份（打包与系统集成）

| 文件 | 改动 |
| --- | --- |
| `packages/desktop/scripts/desktop-product-identity.mjs` | `appId` → `dev.zcode-libre.app`；`productName` → `ZCode-Libre`；`linuxExecutableName`/`linuxPackageName` → `zcode-libre`；Preview 身份同步加 `-libre`；开发态 AUMID → `dev.zcode-libre.app.development` |
| `packages/desktop/scripts/devElectronAppBundle.mjs` | 开发态 app name 与 bundle id 改用 ZCode-Libre |
| `packages/desktop/package.json` | `description`、`author`、`productName` 改用 ZCode-Libre |
| `packages/desktop/electron-builder.config.js` | `extraMetadata.homepage` 指向本仓库、`author`/`maintainer` 换为本分支；`WINDOWS_INSTALL_MANIFEST_NAME` → `.zcode-libre-install-manifest`；Windows 回退应用名 → `ZCode-Libre` |
| `packages/desktop/build/installer.nsh` | 安装/卸载日志文件名与 `ZCODE_INSTALL_MANIFEST_NAME` 默认值加 `-libre`；`DetailPrint` 前缀改为 `ZCode-Libre:` |
| `packages/desktop/src/main/desktopLinuxDeepLinkRegistration.ts` | `.desktop` 文件名 → `zcode-libre.desktop`；归属标记 → `Comment=ZCode-Libre`（**只清理本分支自己的条目，不触碰官方安装**）；默认 `productName`/`iconName` 跟进 |

### 2. 运行时身份与数据路径（**关键**）

`packages/desktop/src/main/desktopRuntimeEnv.ts` 中 `runtimeApplicationName` 同时决定三处：窗口标题、`app.setName` / `process.title`，以及 Electron `userData` 目录（`app.setPath("userData", join(appData, runtimeApplicationName))`）。

显示名按运行态取值：生产 `ZCode-Libre`、本地开发 `ZCode-Libre Dev`、Preview 身份 `ZCode-Libre Preview`；`userData` 目录同名（如 `~/.config/ZCode-Libre`、`~/Library/Application Support/ZCode-Libre`）。

**与上游共享的部分**：`.zcode` 数据根由 `packages/services/src/paths.ts` 决定，**未做改动**。两侧共用同一份会话库（`~/.zcode/cli/db/db.sqlite`）、设置（`~/.zcode/v2/setting.json`）、凭据与登录 token，因此装上本分支即可直接读到官方客户端的对话与模型设置。

**各自独立的部分**：Electron `userData` 目录下的 UI 偏好（`Local Storage/` 中的主题、语言、面板布局、字号、通知开关等）、内置浏览器与 Coding Plan 内嵌页在 `Partitions/*` 下的登录态、`remote-assets-cache/`。由此两个客户端**可以同时运行**（单实例锁按 `userData` 目录生效），也避免两边版本分叉后共用 Electron 缓存与存储格式。

两侧同时运行时，`.zcode` 层的 SQLite 会话库仍是共用的；代码已有写锁与重试提示（"等待其他 ZCode 或 CLI 进程"），不会静默损坏，但不宜高频交替写入。

**共用的边界（2026-09-26 逐层核实，未改行为，只在 README 写明）**：

- **不同会话并行是安全的**：库跑在 WAL（实测 `journal_mode = wal`，且第二个进程 0ms 就能拿到写锁，说明运行时锁只在事务内短暂持有）；`tasksDatabase/startup.ts` 的 `acquire()` 有 1 小时等锁上限并上报 `waiting_for_lock`；自动化任务用原子 single-flight 认领（`automationRepo.ts` 的 `running 0→1` + `claimed_at` 过期回收僵尸认领）。
- **同一个会话没有跨客户端互斥**。`session_target` 的 `active_input_id` / `active_run_started_at` / `active_run_last_seen_at` 看着像锁，实际只是目标计时：`startSessionTargetRun` 是**无条件覆盖**（SQL 里没有 `active_run_started_at is null` 之类条件），心跳失败（标记被抢）只记 debug 日志。更要紧的是 `session-facade.ts` 的 `readTargetWithInterruptedRunRecovery`：它把"本进程没有活跃轮次 + 会话上有活跃标记"判定为**上次崩溃的残留**，进而调 `recoverInterruptedSessionTargetRun` 清空标记、按 last_seen 结算 `time_used_seconds`、把 goal 状态由 `active` 改 `paused`。两个客户端同时开同一会话时，后读的那个会把前一个正在跑的运行结清，而前者无感知（心跳静默失效）。
- **设置文件的写入没有跨进程锁**：`setting.json`（`settingService.ts`）与 `provider_config.json`（`file-config.adapter.ts`）只做原子替换，两边同时改会丢更新。对照：`credentials.json`、bots 的 config/state、provider provisioning 状态都用了 `withFileLock`。
- **迁移没有前向兼容守卫**（没有"遇到不认识的迁移就拒绝启动"）。先升级的一侧会把共享库迁到新结构，旧版本客户端遇到结构性迁移可能报错。当前两边版本线一致，且本分支未动存储层，所以暂时无风险。
- 相关死代码：`TaskListItem` 的 `isMobileActive`（「手机正在操作此任务」）唯一调用点硬编码 `false` —— 属于开源版被砍掉的手机网页远控那套 UI，不是可用功能。

若要改回与官方共用 `userData`，把 `runtimeUserDataPath` 的目录名改回上游命名（`ZCode` / `ZCode Dev` / `ZCode Preview`）即可，`.zcode` 数据根不受影响。

### 3. 用户可见文案

| 文件 | 改动 |
| --- | --- |
| `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts` | 文案中的 ZCode → ZCode-Libre |
| `apps/zcode-cli/packages/i18n/src/locales/{zh-CN,en-US}.ts` | 同上 |
| `packages/shared/src/desktopMenu.ts` | 关于/托盘菜单文案 |
| `packages/web/src/main.tsx` | `document.title` |
| `packages/web/src/share/ConversationShareLandingPage.tsx` | 分享落地页文案 |
| `packages/desktop/src/renderer/index.html`、`packages/web/index.html` | `<title>` 与内联 favicon |
| `packages/desktop/src/main/about.ts` | 关于窗应用名、标题、版权行（保留 Z.AI 原始版权，注明本分支） |
| `packages/desktop/src/host/browserControlMainBridge.ts` | 内置浏览器显示名 |
| `packages/shared/src/plugin-display-name.ts` | 插件名规范化表 |

前四类的批量改写由 `scripts/apply-brand-naming.py` 维护，同步上游后直接重跑。

### 4. 对外请求标识

| 文件 | 改动 |
| --- | --- |
| `packages/shared/src/zcode-source-headers.ts` | `User-Agent`、`X-Title` 改用 ZCode-Libre |
| `packages/shared/src/openrouter-attribution.ts` | `X-OpenRouter-Title` 改用 ZCode-Libre |
| `apps/zcode-cli/packages/bootstrap/src/model-config.ts` | CLI 的 `User-Agent`、`X-Title` |

`X-ZCode-App-Version` 等自定义头**名称**保持不变，它们是服务端可能读取的协议字段。

### 5. 品牌资源

| 路径 | 说明 |
| --- | --- |
| `public/logo/zcode-libre.svg` | 唯一源文件：圆形底 + 青蓝渐变三段式 Z |
| `scripts/generate-logo-assets.py` | 由源文件生成全部位图 |
| `public/logo/icons/`、`public/icon_512@2x.png`、`packages/desktop/build/`、`packages/web/public/favicon.ico` | 生成产物，不要手改 |
| `packages/web/index.html` 内联 32×32 | 必须与 `public/logo/icons/32x32.png` 字节一致；`packages/web/public/favicon.ico` 必须与 `packages/desktop/build/icon.ico` 一致（上游 v3.15.1 的 `webRemoteControlBootstrapShell` 静态断言锁死这三处同源） |
| `packages/ui/src/assets/provider-icons/model-provider-zai-app.png` | **保持上游官方 Z.AI 图形**：上游把它与自家 App 图标做成同一份字节，本分支重新设计了带几何缺口的 App 图标后两者必须解耦，供应商标志不能画成分支自己的图标 |

上游若替换图标源，按本分支标志重新生成，不要并入上游的 `icon.png` / `icon.icns` / `icon.ico` / `icons/`。改标志（如 5f038f71 加几何缺口）时容易只重生成 `public/logo/icons/` 与 `packages/desktop/build/`，漏掉 web 的两处；漏了不会编译报错，只会在浏览器标签和网页 favicon 上继续显示旧标志。

### 6. 本分支新增文件

`UPSTREAM.md`、`scripts/generate-logo-assets.py`、`scripts/apply-brand-naming.py`、`public/logo/zcode-libre.svg`、`packages/ui/src/assets/brand/zcode-libre-mark.svg`，以及重写后的 `README.md` / `README.en.md`。这些与上游无冲突，但 README 在内联 favicon 与徽标段落上可能产生冲突。

### 7. 默认关闭的遥测与厂商服务

路线是**默认关闭、不删代码**：上游的新功能代码照常合入，行为由少量开关与默认值决定。改动分散在多个包，因此策略集中登记在 `packages/shared/src/libre-features.ts`（唯一的策略真相源），各处只引用它。

**遥测（编译期，必须在启动早期生效，故不放在策略模块）**

上游 v3.15.1 起把遥测端点改为**构建期注入**（`__ZCODE_ARMS_RUM_ENDPOINT__` 等 define，见 `scripts/build-time-config.mjs`；未注入即空、SDK 以 enable=false 初始化）。本分支保留运行时总开关 `ZCODE_TELEMETRY_ENABLED`，与构建期空端点构成双防线：即使自建构建注入了端点，默认仍不上报。

| 文件 | 改动 |
| --- | --- |
| `packages/shared/src/env.ts` | 保留 `ZCODE_TELEMETRY_ENABLED`（上游 v3.15.1 已删除该常量）：只有显式设为真值（`1/true/on/yes/enabled`）才启用；端点常量并入上游构建期注入机制。**`packages/shared/src/index.ts` 必须同时把它加进 env 导出表**（根 `pnpm typecheck` 已覆盖 `packages/desktop/tsconfig.main.json`，若漏导出在 typecheck 与 tsup 阶段均会报错） |
| `packages/desktop/src/main/index.ts` | 把原先逃逸在总开关之外的 `configureDesktopMcpTelemetry` / `registerDesktopStabilityMonitors` / `registerDesktopResourceTelemetry` / `registerRendererHeapSampleIpc` / `registerDesktopZCodeDataSizeTelemetry` / `registerDesktopNetworkTelemetry` 全部并入 `if (ZCODE_TELEMETRY_ENABLED && ZCODE_ARMS_RUM_ENDPOINT)` 块 |
| `packages/desktop/src/main/appCrashCaptureBootstrap.ts` | `initializeCrashCapture(logger, true)` 的硬编码 `true` 改为按实际遥测状态取值，遥测关闭时走纯本地 crashReporter（不上传） |
| `apps/zcode-cli/packages/telemetry/src/bootstrap.ts` | `isExplicitlyDisabled` 反转为 `isExplicitlyEnabled`：模型遥测由"未设置即启用"改为"必须显式启用" |

注意 `index.ts` 那处：上游把采样器注册放在总开关之外，其中 `desktopZCodeDataSizeTelemetry` 的 report 回调直接调用 `armsRum.sendCustom` 且没有初始化守卫，是本分支必须覆盖的点。这 9 个 `configure*` / `register*` 装配调用由 `pnpm check:defaults` 用语法树逐个判断是否落在总开关块内（不依赖缩进），上游若调整该块结构，脚本会报出逃逸的调用与行号。

**同步注意：`@zcode/shared` 的 import 行最容易在合并时丢掉**（2026-10-18 实测踩过；彼时 `pnpm typecheck` 尚未覆盖 `tsconfig.main.json`，现已纳入）。上游 v3.15.1 删除了 `ZCODE_TELEMETRY_ENABLED` 常量，冲突解决保留了本分支的总开关代码块、却丢掉了它的导入行，于是产物里 `ZCODE_TELEMETRY_ENABLED` / `ZCODE_ARMS_RUM_ENDPOINT` 变成**未定义的自由变量**，启动执行到 `if (ZCODE_TELEMETRY_ENABLED && ZCODE_ARMS_RUM_ENDPOINT)` 抛 `ReferenceError`；`app.whenReady()` 的 async 链就此 reject，其后所有步骤（`await armsInitPromise`、强制升级闸、`ensurePrimaryWindow("app-ready")`）**全部不执行**，结果是**主窗口从未创建、应用只剩托盘，冷启动必须手动点托盘才出窗口**（Windows / Linux 均如此）。日志里的表征只有一条 `unhandledRejection: {}`——`packages/desktop/src/main/logger.ts` 用 `JSON.stringify` 格式化非字符串参数，Error 会序列化成 `{}`，真实信息被吞掉；排查同类问题时可临时改成打印 `reason instanceof Error ? reason.stack : util.inspect(reason)`。

`pnpm check:defaults` 现在会扫描 `packages/desktop/src/main/index.ts` 里「被使用但未出现在 `@zcode/shared` 导入块中」的 `ZCODE_*` 标识符（先剥注释与字符串字面量，避免把注释里提到的常量名当成使用）并直接报错。合并后若改动了该文件的导入清单，务必跑一次 `pnpm bootstrap` 并确认产物里不再出现原样的 `ZCODE_TELEMETRY_ENABLED`。

**刻意不改上游语义**：上游的设计就是「启动期出错就不创建主窗口」，这里只修真正的错误，不加 try/catch 去兜底建窗——否则真错误会被藏起来，故障从"看得见"变成"看不见"。

**厂商服务（运行期，统一引用策略模块）**

| 文件 | 改动 |
| --- | --- |
| `packages/shared/src/libre-features.ts`（新增） | 策略真相源：`officialAccountLogin` / `conversationShare` / `feedback` / `codingPlanPurchase` / `pluginMarketplaceRemoteSource` / `marketingTouch` / `officialClientConfig` / `officialClientScenes` 默认全为 false，`selfHostedReleaseUpdates` 为 true |
| `packages/services/src/oauth/providers/{zai,bigmodel}ProviderConfig.ts` | OAuth provider 的 `enabled` 默认值改引用策略；仍可用 `ZAI_OAUTH_ENABLED` / `BIGMODEL_OAUTH_ENABLED` 覆盖开启 |
| `packages/shared/src/plugin-marketplaces.ts` | `DEFAULT_PLUGIN_MARKETPLACES` 默认不播种远端市场源；**`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 未改动**。上游 v3.15.1 在默认市场里新增了 Claude 官方目录（`anthropics/claude-plugins-official`），已并入策略开关的 true 分支，与 ZCode 官方 CDN 一起受 `pluginMarketplaceRemoteSource` 控制 |
| `packages/services/src/node.ts` | 会话分享注册按 `isVendorServiceEnabled("conversationShare")` 动态委托的代理服务（关闭时回退 `createUnsupportedConversationShareService`）；营销推送、客户端配置与客户端场景在策略关闭时注册空实现 |
| `packages/services/src/feedback/feedbackHttpClient.ts` | 在所有反馈请求的唯一出口 `request()` 处截断（附件先取凭证再直传 OSS，因此一并阻断） |
| `packages/ui/src/settings/CodingPlanUpgradeDialogProvider.tsx` | `openCodingPlanUpgrade` 统一守卫处早退 |
| `packages/services/src/marketing-touch/marketingTouchService.ts` | `createDisabledMarketingTouchService` 返回空快照，不请求 `/api/v1/marketing/touch`、不上报 `/action`；Renderer 的 `MarketingTouchProvider` 同时不创建 runtime（不轮询、不渲染 Banner/弹窗） |
| `packages/desktop/src/main/singleFeatureRollout.ts` + `desktopContextPromptRollout.ts` + `rendererActionTraceRollout.ts` | 新增 `enabled` 入口；`officialClientConfig` 关闭时 `refresh` / `awaitFirstDecision` 直接返回默认快照，不建计时器，也不请求 `/api/v1/client/configs` |
| `packages/services/src/client-config/clientConfigService.ts` | `createDisabledClientConfigService` 返回空快照；插件商店排序、漏洞报告链接与插件推荐不再读取上游公开配置 |
| `packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts` | `getClientConfigs()` 在策略关闭时返回空配置；套餐列表、StartPlanCard、闲时任务与动态工作流灰度不再请求 `/api/v1/client/configs` |
| `packages/services/src/client-scenes/clientScenesService.ts` | `createDisabledClientScenesService` 返回空列表，不请求 `/api/v1/client/scenes`；草稿建议提示与自动化模板保持为空 |
| `packages/ui/src/lib/settingsNavigation.ts` & `settingsPageConfig.ts` | 上游 v3.18.0 新增的「分享管理」设置分区（`shares`）改为随用户「隐私与服务 → 会话分享」开关（`conversationShareEnabled`）动态显隐，默认关闭时隐藏 |

**分享管理入口（2026-11-12，2026-12-30 更新）**：上游 v3.18.0 在设置页「数据与统计」新增 `shares` 分区（`packages/ui/src/settings/settingsPageConfig.ts` 的 `BASE_SETTINGS_SECTIONS`，渲染于 `SettingsPage.tsx`），页面要求用创建分享时的账号登录。早期版本因 `conversationShare` 静态关闭曾将该分区放入 `HIDDEN_SETTINGS_SECTIONS`；自 2026-12-30 起保留设置页「隐私与服务」三项用户主动开关，`shares` 分区不再静态锁死在 `HIDDEN_SETTINGS_SECTIONS`，改为随 `conversationShareEnabled` 动态显隐（默认关闭时隐藏，开启后显示）。`resolveSettingsSection()` 在隐藏时仍会把直达或「上次停留分区」的意图回退到常规设置。同步时须同步更新 `packages/ui/test/settingsPageConfig.test.ts` 里 `dataAndStats` 分组与 `settingsSections` 列表两处断言。

**刻意没有改的**：`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 里是 browser-use、documents、pdf、spreadsheets 等**内置能力插件**，清空会让用户失去全部本地功能，因此保留；`computer-use` 本就默认关闭。

**已知无效项（保留现状，2026-10-21 记录）**：内置集合里的 `image-search@zcode-plugins-official` 是**依赖厂商身份的官方 MCP**——它需要宿主解析出 z.ai 账号身份头，而本分支在存储层拦截了官方账号凭据，解析必然失败（日志表现为 `官方 MCP 身份头不可用 {reason:"official_auth_unavailable"}`，随后回退匿名并被服务端拒绝）。该插件仍保持默认启用、不做特殊处理：清空或单独关闭它会把「内置插件默认集合」与上游 `official-plugin-definitions.ts` 的 `defaultEnabled` 断言关系弄乱，收益也只是少几条日志。**不要**为消除这条日志把它从 `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 里删掉（`check:defaults` 与 bootstrap 单测都会对照该集合）。

**插件市场的口径**（便于排查"市场为什么像开着"）：商店里默认出现的条目都是**随应用打包的内置插件**（`official-plugin-definitions.ts` 的 seed），插件 ID 的 `@zcode-plugins-official` 只是命名空间后缀，不表示从远端拉过清单；`DEFAULT_PLUGIN_MARKETPLACES` 被 `pluginMarketplaceRemoteSource`（默认 false）置空，因此**不会播种任何远端市场源**，日志里也不会有 `marketplace.json` 请求。面向用户的"添加市场"是另一条路径（`addPluginMarketplace`，用户手填源地址），不受该策略开关约束——策略只控制默认播种。

这些默认值由 `pnpm check:defaults` 逐项断言：脚本用语法树读出 `LIBRE_VENDOR_SERVICES` 的字面量值逐一比对，只查键名存在的话，把 false 改回 true 也能"通过"。新增策略项必须在脚本里登记期望值，否则检查失败——避免新开关悄悄逃过「默认关闭」的约束。

### 8. 屏蔽官方账号登录，改用 API Key

| 文件 | 改动 |
| --- | --- |
| `packages/ui/src/root/useProviderAvailabilityLoginEntryGuard.ts` | 门禁由 `!providerFamilyDomain \|\| (!user && !hasUsableProvider)` 改为 `!user && !hasUsableProvider`。**这是本分支最关键的一处产品行为修正**：上游在未设置 provider family domain 时无条件弹登录页，导致只用 API Key 的用户每次启动都被拦截 |
| `packages/ui/src/WelcomeScreen.tsx` | 登录页 `loginMode` 初始值取 `LIBRE_VENDOR_SERVICES.officialAccountLogin ? "providers" : "apiKey"`（与 `resetApiKeyForm` 同一判据，策略关闭时默认 API Key 表单）；失败态由 `status === "error" \|\| oauthError` 的告警块独占，不给 apiKey 表单加同一门禁；无可用 OAuth 渠道时不传 `onCancel` |
| `packages/ui/src/login/LoginApiKeyForm.tsx` | `onCancel` 改为可选，未传时不渲染返回按钮 |
| `packages/ui/src/i18n/locales/*` | `login.oauth.noProviders` 由"服务不可用，请稍后重试"改为引导使用 API Key；`login.description` 由"连接账号"改为"配置模型服务" |

模型接入路径未改动：`config/provider/zcode-builtin.json` 的 `zai-standard-api`（`https://api.z.ai/api/paas/v4`）与 `bigmodel-standard-api`（`https://open.bigmodel.cn/api/paas/v4`）是纯 API Key 直连。注意 `zai-api` / `bigmodel-api`（`zhipu-coding-plan-api-key` + anthropic 端点）会被 `official-coding-plan-gateway.ts` 改写到 zcode.z.ai 网关做权益校验，**不是直连**；如需完全绕开厂商网关，应引导用户使用 standard 模板。2026-12-30 起首屏 `LoginApiKeyForm.helpers.ts` 已改为直连 `zai-standard-api` / `bigmodel-standard-api` 模板。

### 8b. 官方账号派生凭据在存储层就被拒绝读取

只关登录入口不够：官方客户端登录后会把登录 JWT、OAuth token 与账号级密钥写进**共享的** `.zcode`，而 Coding Plan 可用性与账号 provider 这两条链路是直读凭据库的（`codingPlanProviderAvailability.ts` 的 `loadZaiProviderConnectionZcodeJwtToken`、`bigmodelStartPlanZcodeJwt.ts`），不经过 OAuth 服务。结果是本分支会"借"官方登录态跑套餐，而这是错的：上游开源版自己声明「不承诺提供官方产品的全部功能及活动政策」（`NOTICE.md`），用户拿不到在官方客户端里预期的东西；且 JWT 到期需重新登录刷新，本分支登录入口关着，会出现"能用一阵子、然后失效且无法自助恢复"。

| 文件 | 改动 |
| --- | --- |
| `packages/shared/src/libre-features.ts` | 策略项 `officialAccountCredentials: false` + `isOfficialAccountCredentialKey()`，判定三类键：`zcodejwttoken`、`oauth:` 前缀、`account-provider:` 前缀 |
| `packages/services/src/credential/credentialService.ts` | `load()` 命中上述键时直接返回 null |
| `apps/zcode-cli/packages/adapters/src/auth/shared-credentials.ts` | `load()` 与 `loadMany()` 同样返回 null |

拦截放在**存储层**而不是各消费点：这样上游新增读取方也自动被覆盖，不会漏。**注意前缀不要写成包含匹配**——MCP 的 OAuth 键是 `mcp:oauth:<hash>`，用 includes("oauth:") 会误伤 MCP。

不影响的键：用户自己填的 provider apiKey（存在 provider 配置里，不在凭据库）、`bot:*`、`web-remote-control:*`。要恢复官方登录能力，把 `officialAccountCredentials` 置为 true 即可。

### 9. UI 应用品牌位

`packages/ui/src/assets/brand/zcode-libre-mark.svg`（新增，透明底 + 渐变 Z，方形画布）替换三处**应用品牌位**：`App.tsx` 的 `appLogoUrl`、`WindowsTopLeftLogo.tsx`、`WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx`（消费点 `DesktopTopOverlay.tsx`）。

**保留** `packages/ui/src/assets/provider-icons/logo-zai.svg` 及其在 `lib/oauthProviderIcon.tsx`、`settings/model-provider-section/ProviderLogo.tsx` 中的用法——那里代表 provider 品牌，不是应用自身标识。上游若更新该图标，直接并入即可。

### 10. 紫夜主题（全平台纯色）与 Linux Wayland 模式

本分支新增一套用户可选主题 `zai-dusk`（色板取自 Zed 的 Nightfox 主题包中 `Duskfox` 变体）。自 2026-12-30 起，**所有平台（macOS / Windows / Linux / Web）统一取消半透明**，背景、侧栏、卡片、输入框与浮层均使用不透明纯色，并补齐缺失的 19 个 Duskfox 语义 CSS token（`--color-user-message-bubble`、`--color-{success,progress,warning,destructive}-surface{,-foreground}`、`--color-remote-foreground-muted`、`--color-remote-{ssh,wsl,docker}-{surface,foreground,border}`）；同时桌面 Linux 默认改用 Wayland 自动模式（`ozone-platform-hint=auto` + Wayland 会话 `enable-wayland-ime` / `wayland-text-input-version=3`）。

| 文件 | 改动 |
| --- | --- |
| `packages/ui/src/styles.css` | `.theme-zai-dusk` 变量块全面改为纯色不透明值并补齐 19 个 Duskfox 语义 token；删除冗余的 `html[data-zcode-browser-theme-surface].theme-zai-dusk, html.platform-linux-desktop.theme-zai-dusk` 覆盖块 |
| `packages/desktop/src/main/desktopLinuxWaylandBootstrap.ts`、`desktopEarlyLinuxWaylandBootstrap.ts`、`index.ts` | 启动最早期按 `process.platform === "linux"` 且未被显式覆盖时追加 `ozone-platform-hint=auto`，在 Wayland 会话下追加 `enable-wayland-ime` 与 `wayland-text-input-version=3` |
| `packages/desktop/test/desktopLinuxWaylandBootstrap.test.ts` | 覆盖 Linux Wayland、X11、显式 `--ozone-platform`/`ELECTRON_OZONE_PLATFORM_HINT` 覆盖与非 Linux 跳过 |
| `packages/ui/src/useTheme.ts` | `Theme` 类型、`resolveTheme`（dusk 属深色）、`applyTheme` 的 class 切换、`isTheme` 校验 |
| `packages/ui/src/settings/settingsPageConfig.ts` | `THEME_MODES` 增加一项（设置页外观选择器） |
| `packages/ui/src/WorkspaceSidebarFooter.tsx`、`WorkspaceSidebar.tsx`、`SettingsPage.tsx` | 菜单项与主题值校验 |
| `packages/shared/src/web-remote-control.ts`、`packages/web/src/webRemoteControlThemeSeed.ts` | Web 远控主题种子链路（上游 v3.15.1 由本分支旧文件 `webThemeSeed.ts` 重构而来）：`WebRemoteControlThemeSeed` 类型与 `isWebRemoteControlThemeSeed` 校验都必须含 `zai-dusk` |
| `packages/ui/src/WebRemoteControlThemeMenu.tsx` | 手机端主题菜单枚举（上游 v3.15.1 新增）：`MOBILE_THEME_OPTIONS` 需列出 `zai-dusk` |
| `packages/web/src/main.tsx`、`packages/web/index.html` | Web 端 class 切换、启动壳深浅判定（漏掉会让首屏按浅色渲染并闪白底） |
| `packages/desktop/src/renderer/src/main.tsx`、`resource-manager.tsx` | 桌面启动期与资源管理器窗口的主题判定与 class 切换 |
| `packages/ui/src/openWorkspacePageThemeHero.tsx` | 新主题的 mesh 视觉参数 |
| `packages/ui/src/ToolCallBlocks/renderers/EditInlineDiffContent.tsx`、`components/ai-elements/{mermaid-block,message}.tsx` | 深色判断补上 dusk |
| `DESIGN.md` | Theme Modes 章节 |
| i18n（zh-CN / en-US） | `settings.themeMode.zai-dusk`、`sidebar.settings.theme.zai-dusk` |

同步注意：上游若新增主题枚举点（新的主题入口或独立窗口），需一并列出 `zai-dusk`。**凡是直接比较主题名来判断深浅色的代码都必须显式包含该值**；走 `resolveTheme()` 的无需改动。`openWorkspacePageThemeHero` 与 `codingPlanEmbeddedWebview` 用的是 `resolveTheme`，已自动兜底。

另一类隐性枚举点在上游的静态断言里：`packages/ui/test/interactionThemeTokens.test.ts` 与 `packages/ui/test/modelTrajectoryPaneParts.test.ts` 直接数 `styles.css` 里每个主题 token 的出现次数，本分支多一套主题后这些计数从 4 变 5。上游新增同类"按主题数覆盖面"的测试时，改断言而不是少写一套色板。

### 11. 应用内更新：检测自有 Release，不下载不安装

上游的更新清单来自厂商 manifest（`/api/v1/releases/electron/manifest`），给出的是官方 ZCode 版本；在应用内下载安装会把官方版本装回本分支，覆盖品牌与默认关闭设置，且本分支桌面产物未做代码签名，自动安装也会持续触发系统拦截。因此本分支的更新链路只做**检测**，由用户前往 Release 页面自行下载。

| 文件 | 改动 |
| --- | --- |
| `packages/desktop/src/main/githubReleaseUpdates.ts`（新增） | 查询 `wenyinos/ZCode-Libre` 的 GitHub Release，用 semver 比较版本；网络失败/限流/结构异常一律收敛为 `error`，无 Release 时按"已是最新"处理；`fetchImpl` 可注入便于测试 |
| `packages/desktop/src/main/autoUpdater.ts` | `checkForUpdateMenuClick` 在打包态检查前排分流到 `runSelfHostedReleaseCheck`；`autoInstallOnAppQuit` 保持 false（上游 v3.15.1 起本就全平台 false，与本分支语义重合）；init 末尾跳过 electron-updater 的启动检查与轮询 |
| `packages/shared/src/update.ts` | `UpdateCheckResultPayload.available` 与 `UpdateStatePayload["update-available"]` 新增可选 `downloadUrl` |
| `packages/ui/src/UpdateStatusDialog{,Controller}.tsx` | 有 `downloadUrl` 时主按钮改为「前往下载」并 `openExternal`，隐藏无意义的自动下载开关；自动下载副作用不再触发 |
| `packages/desktop/src/main/index.ts` | `initAutoUpdater` 的 `enabled` 条件改为 `production && (ZCODE_AUTO_UPDATE_ENABLED \|\| LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates)`：自有检测不受厂商构建期开关约束 |
| `docs/desktop/build-time-optional-capabilities.md` | 校正自动更新一节：关闭 `ZCODE_AUTO_UPDATE` 只关厂商链路，自有 Release 检测仍可用 |
| `packages/desktop/test/autoUpdaterSelfHostedManualCheck.test.ts`（新增） | 回归用例：`enabled: false`（构建期未启用）时手动检查仍走自有 Release 检测；自有检查后不装厂商轮询表（越过轮询间隔也不打厂商 manifest）；切换 preview 开关不打厂商 manifest |

**保留未删**：`manifestUpdateProvider.ts` 与 electron-updater 的其余集成仍在（策略置 false 即可回退到上游行为）。

启动强制升级 gate 也走同一策略：`/api/v1/client/configs` 的 `minimalVersion` 在 `LIBRE_VENDOR_SERVICES.officialClientConfig` 关闭时整段跳过（`index.ts` 的 `skipOfficialForceUpdate`）。上游会把官方版本当成必须升级项，沿用会阻止主窗口创建并引导安装官方版本，与“只检测自有 Release”直接冲突；自建构建要恢复上游行为时把该策略置 true。同一策略还关闭 `desktopContextPrompt` / `rendererActionTrace` 两个灰度，它们与强更共用 `/api/v1/client/configs`，关闭后不建计时器、不发请求。

同步注意：
- 上游若改动 `initAutoUpdater` 的自动检查/轮询结构，需确认跳过分支仍在轮询启动之前，否则会重新向厂商发请求。
- **厂商 manifest 通道的所有入口都必须过 `isVendorManifestUpdateEnabled()` 门禁**，不能只挡 init 末尾的启动检查与首次轮询：轮询表由 `setAutoUpdaterMenuState` 装配，而自有 Release 检查自身也会触发状态变化，一旦装表就会按厂商 manifest 轮询、把官方版本当成可用更新**自动弹窗**（2026-10-17 实测：点一次"检查更新"后 15 分钟弹出官方 3.15.3，界面提示有官方新版）。当前门禁覆盖三处：`ensureAutoUpdatePollInterval()`（不装表并清掉已装表）、`triggerCheckForUpdates()`（启动/轮询/下载复查的共用入口）、`refreshAutoUpdaterReleaseChannel()`（切换 preview 开关）。门禁由 `pnpm check:defaults` 静态断言，回归用例在 `autoUpdaterSelfHostedManualCheck.test.ts`（必须用 `enabled: true` 复现，`enabled: false` 会在 init 顶部直接 return 而不装 `recheckAfterDownload`，测不出问题）。
- `checkForUpdateMenuClick` 的分流顺序：`canUseAutoUpdaterInCurrentRuntime()` → 自有 Release 分流 → `autoUpdaterDisabledForProductFlavor` 闸 → 各 `menuState` 分支。自有分流必须排在 flavor 闸**之前**——`runSelfHostedReleaseCheck` 不经过 electron-updater，而 flavor 闸保护的是「未初始化的 updater 不触碰厂商占位 feed」这条厂商链路。上游 v3.15.1 起 `enabled` 还叠加了构建期开关 `ZCODE_AUTO_UPDATE_ENABLED`（公开仓库与 CI 都不注入 → false），若 flavor 闸先判，打包后的手动检查恒为 dev-skipped，界面提示「开发环境不检查更新」，自有更新链路整条失效（2026-10-13 实测踩过）。分流顺序由 `pnpm check:defaults` 静态断言。
- `index.ts` 里 `initAutoUpdater` 的启用条件也必须并上自有分支：`ZCODE_PRODUCT_FLAVOR === "production" && (ZCODE_AUTO_UPDATE_ENABLED || LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates)`，否则公开仓库构建的 `enabled` 为 false，同样触发上面的 flavor 闸。
- 注意 `initAutoUpdater({ enabled: false })` 会在函数**顶部**直接 return（不注册 IPC、不赋值 `recheckAfterDownload`），而 `enabled: true` 才会走完 init；判断"某条更新链路是否可达"时别把这两种状态混为一谈。
- 该功能只在打包态生效（开发态走 `dev-skipped`），验证需要实际打包产物。

### 12. 新增功能：模型额度显示

用用户**已配置的 API Key** 查询各厂商余额与套餐余量，未配置凭证的厂商自动隐藏，不依赖账号体系也不需要额外开关。这一节是本分支新增、上游没有对应实现，同步时不会冲突，但要注意：

| 文件 | 说明 |
| --- | --- |
| `packages/shared/src/provider-balance.ts`（新增） | 额度快照类型 |
| `packages/services/src/provider-balance/vendorBalances.ts`（新增） | 8 个厂商端点的查询与解析，字段路径取自 DeepSeekBalanceMonitor 的实测结果 |
| `packages/services/src/provider-balance/providerBalanceService.ts`（新增） | 读取 `~/.zcode/v2/provider_config.json`，按 baseUrl 识别厂商并聚合 |
| `packages/services/src/provider-balance/providerBalance.ts`（新增） | 服务 descriptor |
| `packages/ui/src/settings/usage-stats/ProviderBalancePanel.tsx`（新增）、`hooks/useProviderBalance.ts`（新增） | 额度面板与数据 hook |
| `channels.ts` / `accessor.ts` / `index.ts` / `node.ts` / `remoteServiceAccess.ts` | 服务接线：通道、访问器字段、导出、注册、远程代理 |
| `packages/web/src/main.tsx` | Web 远控端的服务占位表需补 `providerBalanceService`（`createUnsupportedHomeOnlyService`）：远控端无本地数据根，额度面板在该端不可用；漏补会让 `IServiceAccessor` 类型检查失败 |

同步注意：上游若调整 provider 配置的文件结构或 `decodeProviderConfigFile` 的返回形状，需同步 `resolveBalanceSources`；上游新增服务时，`IServiceAccessor` 与 `RemoteServiceAccess` 都要补齐字段，否则类型检查会报缺属性。

### 13. 命令行版独立发行（TUI + Web）

与桌面版同一版本号、独立发布，覆盖 macOS arm64 与 Linux x64/arm64 三个平台。复用上游已有的 `pnpm build:zcode` 产物（tar.gz 内含 web/、server/、agent/、TUI 运行时与 node_modules；`bin/zcode.mjs` 是无参数→TUI、`--web`→Web、其余参数交给 Agent 的三态入口），只做了三处改动：

| 文件 | 改动 |
| --- | --- |
| `scripts/zcode-distribution/assets.mjs` | 新增 `cliReleaseTargets`（darwin-arm64 / linux-x64 / linux-arm64）：TUI 运行时资产与 node-pty prebuild 只打包这三个平台的原生件；上游的 SEA 目标矩阵（6 平台）保持不动 |
| `scripts/zcode-distribution/installer.mjs` | install.sh 支持 `--tarball <本地包>` 离线安装（国内网络不便下载时的推荐方式，解压在安装目录内完成、不落 /tmp），在线安装降为备选；三平台之外提前失败并提示 Node 主版本；在线下载优先用 `latest.json` 的 `tarballUrl`（GitHub Release 的资产是扁平地址，与自建 CDN 的 `releases/<version>/` 布局不同），缺省时回落旧拼法 |
| `scripts/build-zcode.mjs` | 新增 `--tarball-url`（也可经 `ZCODE_DIST_TARBALL_URL` 提供），写入 `latest.json` |

发布链路由**独立**的 `.github/workflows/release-cli.yml` 负责，不与桌面 Release 混在一起：在 Linux runner 上即可打出 macOS/Linux 通用包（pnpm `supportedArchitectures` 会安装各平台可选依赖、node-pty prebuild 随包携带），必须传 `ZCODE_ENV=production`，否则内置 provider 配置会取测试环境。产物 `ZCode-Libre-CLI-<版本>.tar.gz` 与 `sha256.txt`、`latest.json`、`install.sh` 一起发布；版本号取根 `package.json`，与桌面版对齐。

CLI 内部显示的 `@zcode/cli` 版本（`zcode doctor` 里的 `0.16.9`）是上游自己的版本号，不随本分支版本线变化。

同步注意：上游若调整 `stageTuiRuntime`、node-pty prebuild 处理或 `install.sh` 模板，需保留「只覆盖三个平台」与「`tarballUrl` 优先」这两条。

### 14. 项目站点改用 Actions 发布

上游把完整文档语料（规格 md、打包的 knip 文档站含 `.astro` / `.mdx`）也放在 `docs/` 下；本分支的 Pages 站点恰好也在 `docs/`（`index.html` + `promo/`）。走「从分支发布 `/docs`」时，Jekyll 会递归解析整个目录，撞上 `.astro` 的非法 YAML front matter 直接失败：`Invalid YAML front matter in docs/knip/docs/src/components/Footer.astro`。

因此改用 `.github/workflows/pages.yml` 显式上传这两项，仓库 Pages 的 `build_type` 设为 `workflow`。合并前 `docs/` 只有 4 个文件，合并后 2200+；站点内容不得改回依赖 Jekyll 扫描 `docs/`。

### 15. 新增功能：局域网 / 虚拟局域网手机远控

上游的手机远控强依赖官方账号 JWT 与云端 Relay V2；本分支已屏蔽官方登录（第 8/8b 节），因此新增一条**完全本地**的链路：桌面 main 内置 Relay V2 子集并同源托管 `/remote/v4`，手机通过局域网或 ZeroTier 虚拟局域网地址接入，不经过云端 relay、不读取官方凭据。本分支不保留云端远控入口，**本地 relay 始终启用**，没有“本地/云端”开关。

新增文件：

- `packages/desktop/src/main/webRemoteControlLocalRelay.ts`：本地 Relay V2 子集，实现 `POST/GET /api/v1/remote/device`、`POST /api/v1/remote/token`、`WS /api/v1/remote/ws2` 与 `/remote/v4/*` 静态托管；监听 `0.0.0.0:47825`，一次覆盖全部 IPv4 网卡（含 ZeroTier `zt*`）；只接受 RFC1918 / `100.64/10` / loopback 来源；device/terminal 配对状态机与 owner 替换沿用 Relay V2 语义。配对码每次启动随机生成 6 位数字（可用 `ZCODE_WEB_REMOTE_CONTROL_LOCAL_PAIR_CODE` 固定），在远控生命周期内有效，每次配对签发独立 `sessionToken`（第二台手机可用同一二维码替换第一台）；`refreshPairing()` 轮换配对码并撤销手机 token/连接。token 接口只接受有效配对码或有效 `sessionToken`；连续 5 次错误按来源暂停 60 秒；`revokeAll()` 在停止远控时撤销全部 token、配对状态与已配对连接。`listWebRemoteControlLocalAddresses()` 枚举全部 IPv4 并按 `physical > zerotier > virtual > public` 排序，`classifyWebRemoteControlLocalAddress()` 按接口名识别 ZeroTier 与虚拟网卡，`preferredAddress` 决定二维码使用哪个地址（监听不变）。
- `packages/web/src/web-remote-control/adapters/webRemoteControlLocalToken.ts`：手机端本地模式判定（URL 带 `pair` 或页面在私有地址）与 `sessionToken` 的 localStorage 读写。
- `packages/ui/src/settings/LocalRemoteSettingsSection.tsx`：设置页「局域网远控」分区（地址选择、relay 状态与配对码；没有启用开关）。
- `scripts/build-remote-v4-assets.mjs`：构建 `/remote/v4` 到 `packages/desktop/bundled-resources/remote/v4`，供 `prepare:runtime-assets` 与 electron-builder 打包。
- `packages/desktop/src/main/firewallAccess.ts`：按平台返回防火墙手动放行命令（Linux firewalld/ufw、macOS socketfilterfw、Windows netsh）。**不检测、不修改系统防火墙**，也不在安装包脚本里放行；不调用 `firewall-cmd`/`ufw`（Fedora 45 上 `firewall-cmd --state` 会触发 polkit 密码提示）。
- `packages/desktop/test/webRemoteControlLocalRelay.test.ts`：配对码可重复配对（第二台手机替换第一台）、sessionToken 换 token、5 次失败锁定、`revokeAll`、第二台手机 KICKED、地址分类、复用 deviceSid。
- `docs/web-remote-control/local-lan-remote.md`：设计稿、验收场景（LLR-01 ~ LLR-12）与实施记录。已确认：固定端口 47825、静态资源打包进桌面包、不做 TLS、单手机（第二台替换第一台）。

修改文件：

- `packages/desktop/src/main/index.ts`：本地 relay 按需启动（仅在用户开启远控时绑定 `0.0.0.0:47825`；查询设置页状态不冷启动；跳过本地模式启动期 `startNotifications()` 与 `resume`）；可选 `ZCODE_WEB_REMOTE_CONTROL_LOCAL_ASSETS_DIR=<构建出的 /remote/v4 目录>`、`ZCODE_WEB_REMOTE_CONTROL_LOCAL_PAIR_CODE`（缺省每次启动随机 6 位数字）与 `ZCODE_WEB_REMOTE_CONTROL_LOCAL_ADDRESS`（二维码首选地址）。`getEndpointUrls` 返回桌面端回环 `localOrigin`/`localRelayWsUrl` 与对外二维码 `remoteUrl`；`getLogin` 返回 `{userId:"local", jwt:<relay.sessionToken>}`；`startupRestoreStorageProvider.load()` 恢复真实读取（不再伪造 `__local_lan__` 占位）；向 manager 传入 `localMode` 与 `onLocalRelayStopped`（仅调用已启动的 `activeWebRemoteControlLocalRelay?.revokeAll()`）。
- `packages/desktop/src/main/webRemoteControlManager.ts`：依赖接口新增 `localMode?: boolean` 与 `onLocalRelayStopped?: () => void`；`notifyAuthStateChanged` 在本地模式下直接返回，避免桌面 renderer 的 signed-out 把远控置为 `auth-required`（本分支未登录是常态）；`stop()` 在释放 runtime 后调用 `onLocalRelayStopped`。
- `packages/web/src/web-remote-control/adapters/webRemoteControlV2Token.ts`：token 客户端新增可选 `localStore`；本地模式优先用 `sessionToken`，首次用配对码，响应中的 `sessionToken` 写回本地存储；401 时清除失效的 sessionToken；云端模式保持原 JWT 路径。
- `packages/web/src/main.tsx`：本地模式判定后创建 `createWebRemoteControlLocalTokenStore(...)`，同一实例同时注入 token 客户端与 entry 的内存 auth 哨兵（跳过登录门禁，不写 localStorage）；本地模式下 `onView({kind:"login"})` 改为「配对已失效，请重新扫码」失败页，不显示官方登录页。
- `packages/web/src/web-remote-control/index.ts`：导出本地 token store。
- `scripts/engineering-test-files.json`：登记 relay 回归测试。
- `packages/shared/src/protocol.ts` 与 `packages/shared/src/validationAppSettings.ts`：设置新增可选 `webRemoteControlLocalDeviceSid`、`webRemoteControlLocalPreferredAddress`。
- `packages/shared/src/web-remote-control.ts`、`packages/shared/src/platform.ts`、`packages/shared/src/channels.ts`：新增 `WebRemoteControlLocalState` / `WebRemoteControlLocalAddress` 类型与 `getWebRemoteControlLocalState` / `setWebRemoteControlLocalAddress` / `refreshWebRemoteControlLocalPairing` 三个平台方法与 IPC 通道。
- `packages/desktop/src/preload/index.ts`、`packages/desktop/src/renderer/src/desktopPlatform.ts`、`packages/desktop/src/main/desktopWebRemoteControlIpc.ts`、`packages/desktop/src/main/desktopMainIpcRemote.ts`：两个本地远控方法的 preload、renderer 适配与 IPC 接线。
- `packages/web/src/platform/index.ts`：Web 端对两个方法提供空实现（局域网远控只能从桌面配置）。
- `packages/ui/src/lib/settingsNavigation.ts`、`packages/ui/src/settings/settingsPageConfig.ts`、`packages/ui/src/SettingsPage.tsx`、`packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：新增 `localRemote` 设置分区、渲染分支与双语文案。
- `packages/ui/src/web-remote-control/WebRemoteControlDialog.tsx`：本地模式下读取 `getWebRemoteControlLocalState()`，在二维码下方展示「刷新二维码」按钮（轮换配对码并重建 runtime）与地址失效提示；「等待手机连接」处提供「防火墙设置说明」链接，点开弹窗按平台展示手动命令（可复制）。
- `packages/ui/test/settingsPageConfig.test.ts`：分区顺序断言加入 `localRemote`。
- `packages/desktop/package.json`、`packages/desktop/scripts/prepare-runtime-assets.mjs`、`packages/desktop/electron-builder.config.js`：新增 `prepare:remote-v4`，并把 `bundled-resources/remote/v4` 作为 `extraResources` 发布到 `resources/remote/v4`。
- `packages/desktop/src/main/index.ts`（P3 追加）：本地 relay 懒启动、始终启用；新增 `getWebRemoteControlLocalState` / `refreshPairing` / `setAddress` 控制器；不检测防火墙，只把按平台的命令放进状态；二维码地址失效时返回 `addressUnavailable`；打包态 assets 默认 `process.resourcesPath/remote/v4`。

已确认的实现边界：

- 手机页面必须与本地 relay **同源加载**：`packages/web/src/main.tsx` 的 relay 地址只按 `window.location.origin` 推导，`VITE_ZCODE_WEB_REMOTE_CONTROL_RELAY_WS_URL` 是未接线的死声明，不要依赖它指向其他 relay。
- 静态页面构建：`node scripts/build-remote-v4-assets.mjs`（等价于 `VITE_WEB_REMOTE_CONTROL_ROUTE_PATH=/remote/v4 pnpm --filter @zcode/web exec vite build --base=/remote/v4/`，输出到 `packages/desktop/bundled-resources/remote/v4`）。开发态默认读 `app.getAppPath()/bundled-resources/remote/v4`，打包态读 `process.resourcesPath/remote/v4`；`ZCODE_WEB_REMOTE_CONTROL_LOCAL_ASSETS_DIR` 可覆盖。
- 本地页面不再伪造 `oauth:browser_session`：`packages/web/src/main.tsx` 在判定为本地模式时给 `WebRemoteControlEntry` 一个内存 auth 哨兵（`getZCodeJwtToken` 返回 `"local-remote"`，其余方法为空实现），只用于跳过登录门禁，不写 localStorage；云端页面仍使用 `WebAuthService`。relay 的静态托管直接返回构建产物。
- `deviceSid` 持久化在设置 `webRemoteControlLocalDeviceSid`，桌面重启后手机旧链接仍可认证；首次生成后不再变化。
- 非私有来源拒绝已实现但未做真实外部主机验收；双手机替换只有单测覆盖。
- 真机 Wi-Fi 扫码连接已确认可用（2026-11-16）；打包态 `resources/remote/v4` 尚未在本地 electron-builder 验证（本机缺 `version`、native 重建失败、打包工具下载超时），由 CI/发布流水线验证。
- 2026-11-16 `v3.18.3` 首次构建失败：`packages/desktop/package.json` 缺少 `prepare:remote-v4` 脚本，桌面各平台在「准备构建资源」阶段报 `Command "prepare:remote-v4" not found`。修复后重发同版本。
- 2026-11-16 重发时 `Linux-rpm-arm64` 在「安装依赖」阶段偶发 `ERR_PNPM_ENOENT`（`bundle-require` 临时目录 rename 到 `esbuild`）。Release 的安装步骤已统一改为 `scripts/install-deps-with-retry.mjs`（默认 3 次重试）。
- P2/P3 已用本机 Wi-Fi + ZeroTier 双网卡实测：设置页切到 ZeroTier 地址后，对话框二维码、手机访问与 bridge 全部走该地址；关闭开关后远控停止。真实手机与预览版安装包验收仍需现场执行。

同步注意：`index.ts` 与 `webRemoteControlManager.ts` 是上游高频改动文件，合并时保留上述本地分支；上游若重构 `getEndpointUrls` / `getLogin` / `startupRestoreStorageProvider`，本地模式必须同步适配。上游若给 `/remote/v4` 增加构建期 relay 覆盖变量，可考虑让本地模式复用它，但不要因此要求手机跨源访问。

设置页相关：上游若调整 `BASE_SETTINGS_SECTIONS` 或分区顺序测试，需保留 `localRemote` 分区与 `settingsPageConfig.test.ts` 的对应断言；上游若重构 `SettingsPage.tsx` 的条件渲染链，`activeSection === "localRemote"` 分支必须保留。`electron-builder.config.js` 的 `extraResources` 中 `bundled-resources/remote/v4` 是新增项，合并时不要被上游整段覆盖；`prepare:runtime-assets` 的 `prepare:remote-v4` 同理。

架构例外：`architecture-policy.yaml` 的 `exceptions` 登记了 `local-lan-remote-relay-new-file` 与 `local-lan-remote-settings-ui-new-file`（`unmanaged-new-file`，分别对应本地 relay 与设置分区）。上游同步后若 `pnpm architecture:check --changed` 重新报这两个文件，说明例外被覆盖，按原 id 补回即可。

### 16. 新增功能：OpenCode Go 增强渠道（opencode-go-pool）

在既有 provider 体系内新增一种 access 类型 `opencode-go-pool`，把参考项目 `dsh-opencode-go`（DSH 插件，主人自有项目，MIT）的账号池、额度展示、模型目录与传输增强带到本分支。**原有接入渠道（`api-key`、`zhipu-coding-plan-api-key`、`zhipu-account`）行为与 schema 完全不变**；所有增强特性只对 `access.type === "opencode-go-pool"` 的 provider 生效，模型选择、请求执行、上下文管理全部复用现有链路。

设计稿与验收场景：`docs/model-provider-opencode-go-plus-plan.md`。

新增/修改的文件（按阶段登记，实施中持续补充）：

- `packages/provider/src/config/provider-data-schema.ts`：新增 `opencodeGoPoolAccountDataSchema`、`opencodeGoPoolAccessDataSchema`（sparse）与 `completeOpencodeGoPoolAccessDataSchema`（执行准入：至少 1 个账号、每个账号 `apiKey` 非空、≤20 账号、`proxyUrl` 限 http/https/socks5）；`providerAccessDataSchema` / `completeProviderAccessDataSchema` 的 discriminatedUnion 追加该变体。
- `packages/provider/src/config/provider-config.ts`：新增 `OpencodeGoPoolAccessConfig`（ConfigOverlay），字段 `accounts`/`proxyUrl`/`autoEnableNewModels`/`modelVisibility`/`knownModelIds`/`deferredModelIds`；`ProviderAccessConfig` 联合与 `overlayProviderAccess` 追加分支。
- `packages/provider/src/config/schema.ts`：`createProviderConfig` 识别新 access 变体（此前 `type !== "zhipu-account"` 全部当 ApiKey，必须显式分流）。
- `packages/provider/src/resolver.ts`：`RegistryProviderAccessConfig` 追加 `RegistryOpencodeGoPoolAccessConfig`；`serializeRegistryProviderConfig` 增加三路分支（此前二路假设在新变体下会类型不成立）。
- `apps/zcode-cli/packages/adapters/src/model/opencode-go-pool/account-pool.ts`：账号池状态（选号轮询、冷却 TTL、成功清除、`reset`），对齐参考项目 `failover.ts`/`load.ts` 的语义简化版。
- `apps/zcode-cli/packages/adapters/src/model/opencode-go-pool/pool-fetch.ts`：请求级账号选择层——每个物理请求（含 runner 重试）重新选号并覆盖 `Authorization`；429（额度文案→quota，否则 rate-limit，尊重 Retry-After）、401/403（credential）触发冷却；其他状态不冷却。
- `apps/zcode-cli/packages/adapters/src/model/model-execution.ts`：`resolveApiKey` 对 pool 类型返回首账号 Key 供 SDK 初始化（真实鉴权由 pool fetch 覆盖）；`createFactory` 在 `requestSecurity` 之后、业务错误包装之前插入 pool fetch；`toAiSdkProviderConfig` 的 apiKey 取值改为显式 api-key 判断（不再用 `!== "zhipu-account"` 兜底）。
- `apps/zcode-cli/packages/adapters/tests/opencode-go-pool.test.ts`：轮询/冷却/Retry-After/失败分类 8 个用例。
- `packages/services/src/provider-balance/providerBalanceService.ts`：`resolveBalanceSources` 对 `opencode-go-pool` 按账号逐条展开（账号名作为展示后缀），设置页「个人套餐」无需改动即可逐账号展示；既有 `api-key` 渠道分支不变。
- `packages/services/src/provider-balance/vendorBalances.ts`：`resolveBalanceVendor` 增加 `/inference/go` 路径识别（保留 `/zen/go`）；`queryOpenCodeGo` 保留 zen/go 优先、inference/go 回退（参考项目验证的当前端点）。
- `packages/services/src/opencode-go-catalog/opencodeGoCatalogService.ts`：`{baseURL}/models` 拉取（10s 超时、1MiB 上限、gzip accept）、解析 type=chat 模型（contextWindow/maxTokens/价格/免费/goMonthlyUsage）、按 sourceURL 校验的磁盘缓存、5 分钟新鲜期与 15s 失败退避、代际拒绝旧响应。
- `packages/services/src/opencode-go-catalog/visibility.ts`：模型可见性状态机（modelVisibility 手动优先、deprecated 隐藏、autoEnable 开关、known/deferred 转换），纯函数。
- `packages/ui/src/settings/model-provider-section/OpencodeGoPoolAccountsEditor.tsx`：账号池编辑组件（名称/Key/启停/删除/添加/保存），保存走 Provider 通用 `onSave` 链路写 `access.accounts`。
- `packages/ui/src/settings/model-provider-section/InlineEditableProviderCard.tsx`：`isOpencodeGoPoolProvider` 分支渲染账号编辑器；`handleOpencodeGoPoolAccountsChange` 合并 sparse personal overlay（保留 proxyUrl/modelVisibility 等个人覆盖）。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：账号池文案。
- `apps/zcode-cli/packages/adapters/src/model/transform.ts`：`opencodeGoPool` option 与 `applyOpencodeGoImageBudget`（inline 图片超预算时按顺序保留最近后缀，裁掉部分替换为文本占位）。
- `apps/zcode-cli/packages/adapters/src/model/runner-options.ts`：两处 `toAiSdkMessages` 传入 `opencodeGoPool: resolved.opencodeGoPool === true`。
- `apps/zcode-cli/packages/adapters/src/model/opencode-go-pool/image-budget.ts`：`retainedImages` 预算窗口。
- `apps/zcode-cli/packages/adapters/src/model/model-execution.ts`：`AiSdkResolvedModel.opencodeGoPool` 标记、`createFactory` 渠道级 `proxyUrl` 代理包装（proxy-agent 统一处理 http/https/socks5）。
- `apps/zcode-cli/packages/adapters/src/model/runner-stream.ts`：增强渠道 AMBIGUOUS_DELIVERY——流已创建且未观察到错误 chunk 时停止自动重放（参考 `dsh-opencode-go` 的防重复计费语义）；其他渠道不受影响。
- `apps/zcode-cli/packages/adapters/src/model/opencode-session.ts`：`isOpenCodeGoBaseUrl` 增加 `/inference/go/v1` 识别（2026-12-17 实测：该端点同样要求 `x-opencode-session`，否则网关返回 `MissingSessionID`）；`/zen/go/v1` 保持识别。
- `apps/zcode-cli/packages/adapters/tests/opencode-go-image-budget.test.ts`：图片预算用例。
- `packages/services/test/opencodeGoCatalog.test.ts`：目录解析/缓存/可见性状态机用例（已加入 `scripts/engineering-test-files.json`）。

已确认的实现边界（2026-12-17 第一轮实施后）：

- 普通 `api-key` 渠道继续用单 key 链路；`vendorBalances.ts` 对 `opencode.ai/zen/go` 与 `/inference/go` 均识别，pool 渠道额度在「个人套餐」按账号逐行展示，输入栏胶囊汇总显示最低剩余窗口。
- 账号池状态按 provider 维度放在 agent 进程内，每进程独立统计；不跨进程共享（与参考项目"每个宿主进程独立统计负载"一致）。
- **会话亲和 v1 简化**：轮询 + 冷却过滤，未持久化 session→账号绑定；参考项目的亲和缓存（`go.sessions.json`）作为后续增强。
- **切号通知**：换号对用户透明（成功即无感）；账号全部冷却时错误文案包含冷却原因与剩余时间（`describeCooldowns`）；已写结构化日志。跨进程 UI toast 未做——agent 独立进程需要新增协议事件面，与参考项目的进程内 toast（DSH 插件）架构不同，作为后续增强。
- **目录模型**：目录服务与可见性状态机（`packages/services/src/opencode-go-catalog/`）已接入 UI；resolver 仍按 `personalModelIds` 执行（目录"添加"会把模型写入个人模型列表，不做隐式动态合并）。
- **增量能力（2026-12-17 实施，2026-12-30 修订）**：OpenCode Go 两端点均不存储响应——`store: true` 报 "OpenCode doesn't store responses"，`previous_response_id` 报 "include earlier output in the input instead"（直连与 `127.0.0.1:7890` 代理复现一致）；响应头只有 `x-opencode-log-id`/`x-zen-model`，不返回响应 ID。早期方案曾对 `opencode-go-pool` 强制覆写 `apiFormat:"openai-responses"` 并隐藏格式选择器；**2026-12-30 审查修订已取消 `model-execution.ts` 强制覆写 `apiFormat: "openai-responses"`、恢复设置页 `ProviderCardSections` 的协议格式选择器（由 `pool-fetch.ts` 适配多协议鉴权头与 429/401/403 池内即时换号），并删除未接线的 `replay-state.ts`（及其测试与架构例外）**。历史回放仍复用 `toOpenAiResponsesReplayContent`（store=false 时按 itemId 保留带密文 reasoning，无密文自动删除降级）；`opencode-go-wire.test.ts` 的 pool 契约用例锁定：`/responses` 端点、`store:false`、无 `previous_response_id`、加密推理作为 input reasoning item 回放。内置渠道的协议、transform 路径与重试语义不变。
- **AMBIGUOUS_DELIVERY**：仅对 `opencodeGoPool` 标记的请求生效（流已创建且未观察到错误 chunk 时停止自动重放）；其他渠道的重试语义不变。

**UI 接线（2026-12-17 第二轮补充）**：

- `config/provider/zcode-builtin.json`：新增 `opencode-go-pool` 模板（「OpenCode Go 增强（多账号）」预设卡片，默认 4 个模型、`inference/go/v1` 端点）。新增供应商列表的 "other" 分组会出现该卡片。
- `packages/shared/src/channels.ts`：`ServiceChannels.OpencodeGoCatalog`。
- `packages/services/src/opencode-go-catalog/opencodeGoCatalog.ts`：目录服务门面（providerId → 配置里的 baseUrl 解析）与 `IOpencodeGoCatalogService` 描述符。
- `packages/services/src/{accessor,index,node}.ts`：服务字段、导出与桌面本机注册。
- `packages/web/src/main.tsx`：Web 端 `unsupportedHomeOnlyService` 桩（目录缓存与本机配置只在桌面侧）。
- `packages/ui/src/hooks/useOpencodeGoCatalog.ts`：目录读取 hook（Web 端服务不可用时返回 error，不阻塞其他 UI）。
- `packages/ui/src/settings/model-provider-section/OpencodeGoCatalogSection.tsx`：provider 卡片内的模型目录区块——刷新/离线标记、名称/上下文/价格/免费/弃用标记、选择器可见性开关、"添加"到模型列表。
- `packages/ui/src/settings/model-provider-section/InlineEditableProviderCard.tsx`：目录区块接入；"添加"用目录元数据经 `resolveProviderModelDraftCommit` 生成个人模型配置（无内置规则时完整 properties/optionSpecs）；可见性用 `setCatalogModelVisibility` 写 `access.modelVisibility`。
- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`：模型选择器对 pool 渠道模型显示"免费 / $输入/$输出"徽章（目录快照惰性加载）。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：目录区块、徽章与模板名文案。
- `apps/zcode-cli/packages/adapters/src/model/opencode-go-pool/{account-pool,pool-fetch}.ts`：全冷却错误文案含账号/原因/剩余时间（`describeCooldowns`，9 个账号池测试通过）。
- `AGENTS.md`：新增「UI 接入完整性」规则（新增功能必须有预设/编辑/空状态/入口可见性/i18n 的完整 UI 闭环，未接线项须逐条列出）。

**内嵌设置补全（2026-12-17 第三轮）**：

- `packages/provider/src/config/provider-data-schema.ts` / `provider-config.ts` / `resolver.ts`：`opencode-go-pool` access 新增 `catalogRefreshMinutes`（1–10080 分钟，缺省 60），贯穿 sparse → overlay → 序列化。
- `packages/services/src/opencode-go-catalog/opencodeGoProxyFetch.ts`：渠道级代理请求层（http/https 用 undici `ProxyAgent`，socks5 用 `node:net` 连接器对接 undici `Agent`，支持用户名/密码认证），不引入新依赖；供目录拉取、连接测试与额度查询共用。
- `packages/services/src/opencode-go-catalog/opencodeGoCatalogService.ts`：`getCatalog` 支持 `refreshMinutes`/`proxyUrl`；新增 `probeOpencodeGoGateway`（GET `/models`，不发送 API Key）。
- `packages/services/src/opencode-go-catalog/opencodeGoCatalog.ts` / `opencodeGoCatalogRelay.ts`：服务接口新增 `probeConnection`；Node 端从个人配置 + 模板回退解析 `baseUrl`/`proxyUrl`/`catalogRefreshMinutes`（修复目录"未配置 API 地址"错误），调用方传入的生效 `baseUrl` 优先。
- `packages/services/src/provider-balance/providerBalanceService.ts`：`opencode-go-pool` 账号额度查询走渠道级 `proxyUrl`。
- `packages/ui/src/settings/model-provider-section/OpencodeGoPoolAdvancedSettings.tsx`（新）：内嵌渠道设置区块——代理地址、目录缓存分钟（staged 保存）、测试连接、传输协议/增量能力/流空闲超时/重试策略只读说明（明确 WebSocket 不可用原因与客户端回放口径）。
- `packages/ui/src/settings/model-provider-section/OpencodeGoPoolQuotaList.tsx`（新）：逐账号额度只读列表（复用 Provider Balance，按 `providerId` 过滤）。
- `packages/ui/src/settings/model-provider-section/OpencodeGoCatalogSection.tsx`：传入生效 `baseUrl`/`refreshMinutes`/`proxyUrl`；新增自动启用新模型开关、全部显示/隐藏、手动设置标记与 Go 月额度倍率徽章。
- `packages/ui/src/settings/model-provider-section/InlineEditableProviderCard.tsx`：接入上述两个区块与目录增强；自动启用开关切换前强制刷新目录（失败取消写入），按 `disableAutoEnable`/`enableAutoEnable` 状态机写 `knownModelIds`/`deferredModelIds`。
- `packages/ui/src/hooks/useOpencodeGoCatalog.ts` / `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`：hook 签名改为 `(providerId, baseUrl, options)`；设置页与模型菜单都传生效 `baseUrl`，修复调用点错位。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：渠道设置、目录增强、额度列表与只读说明文案（中英 opencodeGoPool key 对齐）。
- `packages/services/test/opencodeGoCatalog.test.ts`：新增缓存分钟覆盖与探测连接用例（10 个测试通过）。
- `architecture-policy.yaml`：登记 `opencode-go-proxy-fetch-new-file`、`opencode-go-pool-advanced-settings-new-file`、`opencode-go-pool-quota-list-new-file`（`unmanaged-new-file`）。
- 验证：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm test:engineering`（opencodeGoCatalog + settingsPageConfig + localServicesRemoteAuthority）、`pnpm --filter @zcode/desktop prepare:remote-v4`（Web 构建图不引入 Node 模块）均通过。

同步注意：`provider-data-schema.ts`、`provider-config.ts`、`resolver.ts`、`model-execution.ts` 均为上游高频文件。合并时：schema union 的三变体结构、`serializeRegistryProviderConfig` 的三路分支、`toAiSdkProviderConfig` 的显式 api-key 判断都是本分支必需项，不能被上游的旧二路写法覆盖。上游若新增 access 变体，需在本分支的 union 与所有 `switch (access.type)` 中同步补齐。

架构例外：`architecture-policy.yaml` 登记 `opencode-go-pool-account-pool-new-file` 与 `opencode-go-pool-fetch-new-file`（`unmanaged-new-file`）。

## 有意保持与上游一致

以下标识**不要改名**，它们是跨端契约，改动会破坏与既有服务端、协议及用户既有项目的兼容性：

- `zcode://` 协议 scheme（OAuth 回调 `zcode://oauth/callback` 已在服务端注册）
- `@zcode/*` workspace 包 scope
- `ZCODE_*` 环境变量前缀（对外文档与 CI 已依赖）
- `.zcode` 数据根目录，含用户项目里的 `.zcode/config.json`、`.zcode/agents`、`.zcode/workflows`
- `zcode` CLI 命令名与分发目录名
- `packages/shared/src/process-names.ts` 的 `ZCODE_PROCESS_PREFIX = "zcode"`（多处按 `zcode-host` / `zcode-agent` 前缀匹配进程）
- `packages/zcode-cua/broker-helper-constants.js` 的 helper 应用名（该包为占位实现，本构建不产出 Computer Use）
- `LICENSE` 与 `NOTICE.md` 中 Z.AI 的版权与许可声明

## 冲突热点

同步时冲突最可能出现在：

1. `packages/ui/src/i18n/locales/*.ts`、`apps/zcode-cli/packages/i18n/src/locales/*.ts` —— 上游几乎每次都会改文案，与品牌改写逐行冲突。**解决原则**：以上游结构和文案为准，只把其中的产品名改回 ZCode-Libre，然后跑一次脚本校平。
2. `packages/desktop/scripts/desktop-product-identity.mjs`、`electron-builder.config.js` —— 上游若新增打包字段，需判断是否也携带品牌名。
3. `README.md` / `README.en.md` —— 上游 README 结构变动较大时，直接保留本分支版本，仅按需吸收上游新增的命令说明。
4. `packages/desktop/src/main/desktopRuntimeEnv.ts` —— 上游若调整运行时身份解析，需保留「显示名取 ZCode-Libre、userData 目录取同名独立目录」这条不变量（`.zcode` 数据根共享由 `packages/services/src/paths.ts` 决定，不要改成独立）。
5. `packages/desktop/src/main/index.ts` 的遥测注册块 —— 上游若新增 `register*` / `configure*` 调用，必须确认它落在总开关内，否则又会出现"端点为空的部署仍在采样"的漏洞。
6. `packages/ui/src/root/useProviderAvailabilityLoginEntryGuard.ts` 的 `shouldOpenLoginEntry` —— 上游若把 `providerFamilyDomain` 重新加回判定，只用 API Key 的用户会再次被强制弹登录页。这是本分支最容易被上游改回的一处行为修正。
7. `packages/shared/src/plugin-marketplaces.ts` —— 只改了 `DEFAULT_PLUGIN_MARKETPLACES`；若上游改动 `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`（内置插件默认集合），正常并入即可，勿为"关闭厂商服务"而清空它。
8. `packages/services/src/oauth/providers/*ProviderConfig.ts` 的 `enabled` 默认值、`feedbackHttpClient.ts` 的 `request()` 早退、`node.ts` 的会话分享分支 —— 上游若重构这些入口，需确认策略判断仍在唯一收口点。
9. 上游新增/重写的测试 —— 这些文件不冲突但会失败，`pnpm verify:pre-push` 会拦住推送。失败原因只有三类，按类处理：
   - **品牌口径**：断言写死了上游文案、应用名、`appId`、`.desktop` 文件名、User-Agent 等 → 改断言为分支值（本分支保留的 `about`、`desktopProductIdentity`、`zcodeSourceHeaders`、各 i18n 快照测试都属这类）。上游 v3.17.1 起 App 业务单测不再自动发现，这些测试需要手动运行或加入 `scripts/engineering-test-files.json`。
   - **策略开关**：上游用例锁的是厂商服务开启时的行为 → 在该测试文件里 mock 策略，别改生产默认值。经包入口读开关的用 `vi.mock("@zcode/shared", importOriginal)` 覆盖 `LIBRE_VENDOR_SERVICES`；走运行期快照的用 `setVendorServiceSettingsSnapshot()`；若生产代码用**相对路径**直接 import `./libre-features.js`（如 `remoteAppConfig`、`communityUrl`、`helpAppConfig`），包入口 mock 拦不住，必须 mock 解析后的相对路径。
   - **同源资产与枚举数**：主题覆盖数、`styles.css` token 计数、内联图标字节一致 —— 按分支实际补齐（多一套主题、重新生成图标），不要放宽断言。
10. `packages/web-share/vite.config.ts` 的 `resolve.alias` —— 上游 v3.15.1 新增这个包，别名写成对象、`"@zcode/shared": ".../src/index.ts"`。Vite 的字符串别名按「全等或 `find + /` 前缀」匹配，所以上游新增的 `@zcode/shared/mcp-apps`、`/zcode-protocol-v4`、`/config-schema`、`/model-config` 会被拼成 `src/index.ts/mcp-apps`，`pnpm build:bootstrap` 直接 ENOTDIR 失败，六个桌面打包 job 全红。本分支已改成数组形式，先用正则把子路径映射到 `packages/shared/src/`，再留根入口。**上游同步会把它改回去**，合并后必须本地跑一次 `pnpm run build:bootstrap` 才能发现。
11. `.gitattributes` 对 Gen UI 离线快照的 `-text` 规则 —— `apps/zcode-cli/packages/visualize-plugin/skills/visualize/assets/**` 里的文件由 `packages/desktop/scripts/gen-ui-runtime-assets.mjs` 在构建期逐个校验 sha256。Windows runner 的 `core.autocrlf=true` 会把 LF 换成 CRLF，哈希随之漂移，`Build Windows-x64` 在「准备构建资源」就失败。上游没有这条规则（它的 CI 不打 Windows 包），同步时容易被冲掉；验证方法：`git -c core.autocrlf=true checkout-index -f --prefix=/tmp/probe/ -- <快照文件>` 后比对 sha256 与工作区一致。

12. `docs/` —— 上游把规格语料与打包的 knip 文档站（含 9 个 `.astro` + 11 个 `.mdx`）放进 `docs/`，正好是本分支 Pages 的源目录，合并后 Pages 构建会因 Jekyll 解析 `.astro` 而失败（详见偏离清单第 14 条）。本分支已改用 Actions 发布：同步时**不要**删 `docs/index.html` 与 `docs/promo/`，也不要把 Pages 换回 legacy 的「从分支发布」。
13. `packages/desktop/src/main/index.ts` 的 `@zcode/shared` 导入清单 —— 上游删除常量时，冲突解决会保留本分支的使用处却丢掉导入行，产物里成为未定义的自由变量，**启动期 ReferenceError 导致主窗口不再创建、应用只剩托盘**（2026-10-18 实测，详见偏离清单第 7 节末段）。合并后必须跑 `pnpm check:defaults`（已加该文件的导入完整性断言）并确认产物里不出现原样的 `ZCODE_TELEMETRY_ENABLED`。

## v4.2.5 发布记录（2026-12-30）

基于 `82a618d4..HEAD`（283 个变更文件）完成 7 域并行代码审查，并按 6 批实施全量修复：

- **批次 1（厂商服务默认屏蔽、用户开关与上游最小手术 #1）**：
  - 保留设置页「隐私与服务」三项用户主动开关（`VendorServicesSection.tsx`：`feedback`、`conversationShare`、`codingPlanPurchase`），前后端全部消费点统一改走 `isVendorServiceEnabled` / `useVendorServiceEnabled`（含 `conversationShareService` 动态委托代理、`settingService.update()` 即时更新快照、主进程 `rebuildMenu()` 同步快照、7 处漏门禁反馈入口、`shares` 设置分区按开关动态显隐、`CodingPlanUpgradeDialogProvider`、`MarketingTouchProvider`），并修订 `AGENTS.md`。
  - `credentialService.ts` 的 `load`/`loadMany`/`recoverUnreadable`、`shared-credentials.ts` 的 `loadOAuthSessionSnapshot`、`browserOAuthCredentialRepo.ts` 补齐官方凭据隔离；`desktopCommandHandlers.ts` 与 `web/src/communityUrl.ts` 前置 `vendorCommunityLinks` 门禁。
  - **上游最小手术 #1**：`packages/desktop/src/preinstalled-tools/{process,coordinator}.ts` 预置工具冷启动自动下载默认由 `true` 改为 `false`。
  - 首屏 `LoginApiKeyForm.helpers.ts` 改为直连 `zai-standard-api` / `bigmodel-standard-api`（避免走官方 Coding Plan 网关）；`appARMSBootstrap.ts` / `armsRumShared.ts` / `telemetryCore.ts` 补齐 `ZCODE_TELEMETRY_ENABLED` 双防线。
  - `check-defaults-regression.mjs` 升级为 TS AST 校验（`initAutoUpdater` 顶层早退顺序、全量 `@zcode/shared` 导入、紫夜纯色与 Linux Wayland 引导断言、关键消费点门禁断言）。
  - 新增 `packages/services/test/libreDefaultsBoundary.test.ts`；修复 `useVendorServiceEnabled` 在无 `ServiceProvider`/`PlatformProvider` 时的安全回落。
- **批次 2（自托管更新、CI 工作流与脚本加固）**：
  - `githubReleaseUpdates.ts` 与 `autoUpdater.ts` 加固（严格 URL 白名单、跳过 draft/prerelease、防重入与 `activeAutoUpdateCheckId` 校验、销毁窗口复位、`isVendorManifestUpdateEnabled()` 三入口门禁）；新增 `packages/desktop/test/githubReleaseUpdates.test.ts`。
  - `.github/workflows/{upstream-watch,ci,macos-republish,release,release-cli}.yml` 补齐默认门禁、安全加固与 `checksums.txt` 去重；加固 `install-deps-with-retry.mjs`、`generate-release-notes.mjs`、`prebuilt-binary-extract.mjs`、`installer.mjs`。
- **批次 3（局域网手机远控全链路加固 + 上游最小手术 #2）**：
  - 恢复真正按需启动（跳过启动期 `startNotifications()` 与 `resume`、`startupRestoreStorageProvider.load()` 恢复真实读取、`getWebRemoteControlLocalState()` 不冷启动 relay）。
  - 桌面端自连使用固定 `localOrigin` / `localRelayWsUrl`（`127.0.0.1:47825`），仅二维码 `remoteUrl` 使用选定网卡地址；`setPreferredAddress()` 支持热更新不重启端口；`public` 公网 IP 永不默认入选，仅在 `LocalRemoteSettingsSection` 二次确认弹窗后显式传 `allowPublic: true` 放开。
  - `webRemoteControlLocalRelay.ts` 加固 Host/Origin/CORS/Content-Type、64 KiB body 上限与超时、`serveStatic` `realpathSync` 防越界、`device`/`terminal` token 隔离与 `timingSafeEqual`、`refreshPairing()` 保留未过期封锁、`revokeAll()` 关闭配对 + `openPairing()`、WS 10s `auth_init` 超时与心跳、清理定时器与 `closeAllConnections()`。
  - `scripts/build-remote-v4-assets.mjs` 去除 Windows `shell: true` 并改为从 `vite/package.json` 的 `bin` 字段解析本地入口。
  - **上游最小手术 #2**：`packages/ui/src/v4/attachmentUploadTransaction.ts` 在无 `crypto.subtle`（手机 HTTP 非安全上下文）时内联零依赖纯 JS SHA-256 降级并改用 `createUuid()`；`ImagePreviewSurface.tsx`、`useArchiveManagement.ts`、`hooksStore.ts`、`agentConversationTransport.ts`、`localTtftObserver.ts` 替换 `crypto.randomUUID()` 为 `createUuid()`；`ToolLayout.tsx` 补 `navigator.clipboard?.writeText(...)?.catch(...)`。
  - 新增 `packages/ui/test/attachmentChecksumFallback.test.ts` 并扩充 `packages/desktop/test/webRemoteControlLocalRelay.test.ts`。
- **批次 4（OpenCode Go 底层协议、死代码清理、SOCKS5 代理与额度服务）**：
  - **移除未接线死代码**：删除 `replay-state.ts`、`opencode-go-replay-state.test.ts` 及 `architecture-policy.yaml` 的 `opencode-go-pool-replay-state-new-file` 例外；删除 `image-budget.ts` 中未接线的 `parseImageCountLimit` 与 `ImageLimitMemo` 及对应死用例。
  - **取消强制覆写**：`model-execution.ts:463` 还原为 `config.api.type`（不再强覆写 `openai-responses`）；`pool-fetch.ts` 支持多协议鉴权头（`authorization` / `x-api-key` / `x-goog-api-key`）、429/401/403 池内即时换号、429 响应体限读 16 KiB、修复 `parseRetryAfterMs` 空白字符串 bug；`transform.ts` 图片预算同步覆盖 `tool-result` `image-data`。
  - 修复 `opencodeGoProxyFetch.ts`（默认端口 80/443、IPv6 括号与压缩展开、255 字节校验、`socket.unshift(leftover)` 防粘包、清理 timeout 监听器）；新增 `packages/services/test/opencodeGoProxyFetch.test.ts`（本地回环 mock SOCKS5/HTTP）。
  - 修复 `vendorBalances.ts` 域名边界精确匹配防后缀绕过、`providerBalanceService.ts` 按原始索引稳定排序与单账号代理异常隔离；新增 `packages/services/test/providerBalanceService.test.ts`。
- **批次 5（目录服务、OpenCode Go UI 闭环与实时生成速率修复）**：
  - `opencodeGoCatalogService.ts` 改用 temp+rename 原子写缓存、修复过期磁盘缓存永久短路、有界读取响应体、代理 URL 纳入 `pending` 匹配；`opencodeGoCatalogRelay.ts` 支持空字符串显式清空代理；扩充 `opencodeGoCatalog.test.ts`。
  - `ProviderCardSections.tsx` 恢复 `opencode-go-pool` 协议格式选择器；`InlineEditableProviderCard.tsx` 为 4 个子区块补 `key={provider.providerId}`、引入 `providerRef` + 串行保存队列并清零 L613 Oxlint 告警；`V4ComposerToolbar.tsx` 徽章改按 `group.key` 识别、接入 `isCatalogModelVisible` 过滤（保留当前选中模型）并纳入 `customRecoveryEligible`；`SettingsPage.tsx` 为 `ProviderBalancePanel` 包裹 `localHostServices`；`ProviderBalancePanel.tsx` 修复多账号 key 冲突；`useOpencodeGoCatalog.ts` / `useProviderBalance.ts` 补请求代际防竞态与卸载守卫。
  - 实时生成速率：`shared/src/zcode-protocol-v4/telemetry.ts` 补 `turn.terminal` 无正文白名单；`zcodeAgentService.ts` 的 `getGenerationRateSignalEmitter` 补 `onDidRemoveLastListener` 回收；`ConversationTelemetryAttachment.tsx` 将 mode 纳入 scope key 并修复 StrictMode 下只读 lease 提前 dispose；`generationRateTracker.ts` 使用本地单调时钟、200ms 首帧门槛、LRU 同步清理 `activeBySession` 与 `turn.terminal` 终态清理；`ConversationTurnGenerationRate.tsx` 稳定 `useSyncExternalStore` 引用；新增 `packages/shared/test/generationRateSignal.test.ts` 与 `packages/ui/test/generationRateTracker.test.ts`。
- **批次 6（紫夜全平台纯色 + Linux Wayland、设置壳层与 Oxlint 告警清零）**：
  - `styles.css` 紫夜全平台纯色 + 补齐 19 个 Duskfox 语义 token；更新 `DESIGN.md`、`zh-CN.ts`/`en-US.ts`、`useTheme.test.ts`。
  - 新增 `desktopLinuxWaylandBootstrap.ts`、`desktopEarlyLinuxWaylandBootstrap.ts` 与 `desktopLinuxWaylandBootstrap.test.ts`。
  - `settingsSearchIndex.ts` & `SettingsSearch.tsx` 两项更新设置改为 `visibility: "vendorManifestUpdates"` 清零 L90 告警；`UpdateStatusDialogController.tsx` 补 `updateState?.downloadUrl` 依赖清零 L177 告警；`WindowsTopLeftLogo.tsx` 补回 `data-testid="settings-logo"`；`settingsNavigation.ts` 的 `isSettingsSectionId` 补 `"localRemote"`/`"personalPlan"`；`settingsPageConfig.ts` 的 `DESKTOP_ONLY_SETTINGS_SECTIONS` 补 `"localRemote"`/`"personalPlan"`；`ZCodeAboutLogo.tsx` SVG `<mask id>` 改用 `useId()`。
- **保留上游原样的静态资源备注**：
  - 空白页推荐提示 / 内置插件图标中指向 `cdn-zcode.z.ai` 的静态图标**按主人决策维持上游原样**，不做本地替换。
- **补记此前漏记的偏离文件**：
  - `packages/ui/src/settings/VendorServicesSection.tsx`、`packages/desktop/src/main/aboutWindow.ts`、`config/default.json`、`package-lock.json`、`scripts/build-windows-runtime-host.mjs`、`scripts/prebuilt-binary-extract.mjs`、`.github/workflows/{ci,macos-republish,pages,release,release-cli,upstream-watch}.yml`、`packages/desktop/src/main/desktop{Early,}LinuxWaylandBootstrap.ts`。
- **版本与文档发布**：版本号 `4.2.4` → `4.2.5`（`package.json` / `package-lock.json`），同步更新 `README.md`、`README.en.md`、`docs/index.html`、`docs/model-provider-opencode-go-plus-plan.md` 与 `docs/web-remote-control/local-lan-remote.md`；同步修正 `packages/web/test/conversationShareLandingPage.test.ts` 的品牌链接断言。

## 生成速率显示（2026-12-17 后增）

- `packages/ui/src/v4/telemetry/generation-rate/`（新受管模块 `generation-rate-renderer`）：消费既有 live 遥测事实，内存态计算当前会话主轮请求的流式估算与请求结束准确 TPS；不持久化、不改协议/CLI/services、不产生网络请求。
- `ConversationTelemetryAttachment`：每个 workspace attachment 持有一个 `GenerationRateStore`，在既有 `onFact` 订阅回调喂入事实，销毁时释放；暴露 `useScopedGenerationRateStore`。
- `V4ComposerModelControls` / `V4ComposerToolbar`：通过 `ModelConfigSelect.triggerBadge` 在模型名称旁显示 `tok/s`（流式估算与结束准确值）。
- `ConversationTurnGroup`：轮尾渲染当前会话的实时平均 TPS（按 `sourceCommandId ?? turnId` 加权汇总）。
- i18n：`zh-CN` / `en-US` 新增 `chat.generationRate.*`；`architecture-policy.yaml` 登记 `generation-rate-renderer`。
- 规格：`docs/ui/generation-rate-display.md`。

## v4.2.4 发布记录（2026-12-22）

- 修复移动端远控创建草稿会话报错「草稿会话创建失败，请重试」：
  - 根因：手机通过 HTTP 局域网 IP（如 `http://192.168.8.110:47825`）访问属于非安全上下文，浏览器不提供 `crypto.randomUUID()`；`createCommandEnvelope` 构造 `createSession` 时直接调用导致抛错，主机端未收到创建命令。
  - `packages/ui/src/v4/commandFactory.ts` / `composerDraftStore.ts`：改用 `@zcode/shared` 的 `createUuid()`（自带 `getRandomValues` / `Math.random` 降级）。
- 手机远控接入实时生成速率显示（模型名称旁徽标 + 轮尾实时平均 TPS）：
  - `packages/shared/src/zcode-protocol-v4/telemetry.ts`：新增 `generationRateSignalSchema` / `projectGenerationRateSignal`，从 `model.request.status` / `stream.chunk` / `model.request.metrics` 投影只读无正文白名单字段。
  - `IZCodeAgentService.onDynamicGenerationRateSignal`：`zcodeAgentService` 在收到 CLI 遥测通知时广播；`zcodeAgentConnectionScope` 放行终端客户端并支持 trusted-host-relay 转发；不复用 `onDynamicConversationTelemetryFact`，不接 reporter，不产生网络上报。
  - `ConversationTelemetryWorkspaceAttachment` 新增 `rateSignalEnabled`：手机远控不建 supervisor，仍持有 `GenerationRateStore` 并订阅该信号；`RootWorkspaceContent` 与 `V4ChatPane` 补齐远控标识、`remoteSessionId` 透传，保证 pane scope 与根 attachment 对齐；无 supervisor 的只读 lease 在最后引用释放时直接回收。
  - `GenerationRateTracker` / `GenerationRateStore` 接受完整遥测事实或只读信号两种输入。
- 规格：`docs/ui/generation-rate-display.md`（补充移动端数据流与非安全上下文约束）。
- 验证：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm docs:stale-phrases:check`、改动文件 `oxfmt --check` 通过；GenerationRateTracker 临时脚本验证只读信号喂入后流式估算与准确值正常（未做手机浏览器实机验证）。

## v4.2.3 发布记录（2026-12-20）

- 新增当前会话实时生成速率（仅内存态，不持久化、不改协议/CLI/services；轮尾为按轮加权平均而非逐请求列表）：
  - `packages/ui/src/v4/telemetry/generation-rate/`（新受管模块 `generation-rate-renderer`）：消费既有 live 遥测事实，流式估算（复用 `ESTIMATED_TOKEN_CHAR_DIVISOR`）与请求结束准确值（复用 `calculateOutputTps`），只统计 `main_turn` 主轮请求，过滤子代理与旁路请求，500ms 节流。
  - `ConversationTelemetryAttachment`：每个 workspace attachment 持有一个 `GenerationRateStore`，在既有 `onFact` 订阅回调喂入事实，销毁时释放。
  - `V4ComposerModelControls` / `V4ComposerToolbar`：模型名称旁显示 `tok/s` 徽标（流式 `~` 估算，结束后准确值）。
  - `ConversationTurnGroup`：轮尾显示当前会话本轮的实时平均 TPS（按 `sourceCommandId ?? turnId` 加权汇总，在途请求并入流式估算；不再逐请求列出胶囊）。
  - 文案：`zh-CN` / `en-US` 新增 `chat.generationRate.*`；架构策略登记 `generation-rate-renderer`。
- 修订（2026-12-20 重发）：轮尾由最初逐请求胶囊改为单行实时平均 TPS；`resolveTurnGenerationRateAverage` 汇总已完成请求 `outputTokens / generationDurationMs` 加在途估算。
- 修订（2026-12-22 移动端修复）：
  - 新增 `generationRateSignalSchema` / `projectGenerationRateSignal`（`packages/shared/src/zcode-protocol-v4/telemetry.ts`）与 `IZCodeAgentService.onDynamicGenerationRateSignal`：Window Host 从同一 CLI 遥测通知投影 `model.request.status` / `stream.chunk` / `model.request.metrics` 的无正文子集，连接作用域对终端客户端只读放行；不复用 `onDynamicConversationTelemetryFact`，不接 reporter，不产生网络上报。
  - `ConversationTelemetryWorkspaceAttachment` 新增 `rateSignalEnabled`：手机远控（`web-remote-replayable`）不建 supervisor，仍持有 `GenerationRateStore` 并订阅该只读信号；`V4ChatPane` 透传 `remoteSessionId`，保证 pane scope 与根 attachment 对齐。
  - `commandFactory.ts` / `composerDraftStore.ts` 改用 `@zcode/shared` 的 `createUuid()`（自带非安全上下文降级），修复手机通过 HTTP 局域网地址访问时没有 `crypto.randomUUID()` 导致 `createSession` 构造抛错、「草稿会话创建失败，请重试」的问题。
- 规格：`docs/ui/generation-rate-display.md`。
- 验证：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm docs:stale-phrases:check`、品牌检查全部通过；tracker 临时脚本实测流式估算/准确值/实时平均/旁路过滤通过（未跑桌面 GUI 实机交互）。

## v4.2.2 发布记录（2026-12-17）

在上游 v4.2.0 同步（v4.2.1）之后的自研增量发布：

- OpenCode Go 增强渠道内嵌设置与目录增强（`caa76d79`）：`catalogRefreshMinutes`、渠道级代理层、`probeConnection`、渠道卡片内嵌代理/缓存/测试连接/只读说明、逐账号额度只读列表、自动启用新模型状态机、倍率徽章；修复目录 baseUrl 调用点。
- 删除输入栏额度胶囊（`aa8c1575`）：移除 `OpencodeGoQuotaBadge` 与 `AppSettings.opencodeGoQuotaBadgeEnabled`；保留设置页「个人套餐」与渠道卡片内的逐账号额度只读列表。
- 自托管更新模式下隐藏两项无效设置（`aa8c1575`）：设置页与设置搜索索引隐藏「接受提前收到预览版更新」「自动下载并安装更新」（厂商 manifest 通道在 `selfHostedReleaseUpdates` 下已关闭，两项不生效）。
- 上游同步门禁规则写入 `AGENTS.md` 与本文档「同步流程」（`d8cdace5`）：合并上游后先跑绿全部门禁再推送/发布。

验证：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm docs:stale-phrases:check`、`python3 scripts/apply-brand-naming.py --check`、相关工程测试（opencodeGoCatalog / settingsPageConfig）、`pnpm --filter @zcode/desktop prepare:remote-v4`。

## v4.2.0 同步记录（2026-12-17）

上游一个 `chore: sync ZCode source v4.2.0` 提交（`82a618d4`），1315 文件、+137.7k/−14.7k，主题是 worktree 管理重构、Windows 运行时宿主更新签名、UI 主题与编码体验。根版本 `4.0.0` → `4.2.0`，本分支发布 `v4.2.1`。冲突 14 个文件：

- `README.md` / `README.en.md`：保留本分支带说明的更新记录风格（最近 5 条 + `<details>` 折叠），新增 2026-12-17 v4.2.0 同步条目。
- `apps/zcode-cli/packages/adapters/src/model/opencode-session.ts`：上游 v4.2 已自行支持 `/inference/go/` 前缀（注释：2026-12-01 实测 Gemini 路径不带会话头会 400 MissingSessionID），采用上游更通用的前缀判定（同时保留 `/zen/go/v1`）；本分支此前为 OpenCode Go 增强渠道补的 `/inference/go/v1` 修复与之合并。
- `apps/zcode-cli/packages/adapters/tests/runner-options.test.ts`：合并双方用例（本分支 `/inference/go/v1` + 上游 `/inference/go`、`/inference/go/google/v1beta`）。
- `architecture-policy.yaml`：保留本分支全部例外（OpenCode Go 增强渠道 9 项 + 局域网远控 3 项），追加保留上游新增 `official-glm54-model-id-catalog-edit`。
- `packages/desktop/src/main/autoUpdater.ts`：采用上游 `readWindowsAuthenticodeSignature` 改名（调用处已随上游更新），保留本分支 `checkSelfHostedRelease` 自有 Release 分流 import。
- `packages/desktop/src/main/index.ts`：保留本分支自足更新 enabled 条件（`ZCODE_AUTO_UPDATE_ENABLED || LIBRE_VENDOR_SERVICES.selfHostedReleaseUpdates`），合入上游新增 `onInstallVerificationFailed: () => openUpdateStatusWindow()`。
- `packages/ui/src/UpdateStatusDialog.tsx`：保留本分支 `downloadPageUrl`（自有 Release 只检测不下载，主按钮「前往下载」）分支，合入上游 `isBeforeDownload` 条件。
- `packages/ui/src/WelcomeScreen.tsx`：保留本分支登录模式初始值判据（`LIBRE_VENDOR_SERVICES.officialAccountLogin ? "providers" : "apiKey"`），合入上游语言初始化注释（`loginRegion` 逻辑）。
- `packages/ui/src/components/ai-elements/mermaid-block.tsx`、`message.tsx`：采用上游 `useResolvedTheme` / `MessageCodeThemeContext` 重构（已支持 `zai-dusk` 深色判定），删除本分支旧的 `resolveBrowserTheme` / `useSystemThemeRevision` / `resolveMessageCodeTheme` 函数。
- `packages/ui/src/i18n/locales/{zh-CN,en-US}.ts`：worktree 重构采用上游 `git.managedWorktree.manage.*`（旧 `dialog.*` 已无代码引用）；保留本分支品牌行（`error.not-managed` 的 ZCode-Libre、`mobilePushDescription`、`browser.desktopOnly`）并追加上游新增 `source-offline` / `otherBrowser.*` keys。
- `packages/ui/src/styles.css`：保留本分支紫夜主题（`theme-zai-dusk`）整块，合入上游 `--conversation-inset` 布局样式。

自动合并但需留意：

- 上游 v4.2 对 `apps/zcode-cli/packages/adapters/src/model/` 有大量改动（`model-execution.ts` +71、`runner.ts` +172、`transform.ts` +23，新增 `reasoning-history-normalization.ts`），与本分支 OpenCode Go 增强渠道（账号池/协议强制/图片预算/回放）自动合并；合并后全仓 typecheck 通过，OpenCode Go 回归 79 个测试通过。
- 新增 chokidar patch（`pnpm.patchedDependencies`），`pnpm install --frozen-lockfile` 已同步。
- 上游对 `packages/shared/src/{protocol,validationAppSettings,update}.ts` 的自动合并已保留本分支遥测/更新源/远控设置标记，`check:defaults` 通过。
- 品牌检查：上游新增文案 14 处 ZCode 已由 `scripts/apply-brand-naming.py --write` 改写，复检通过。

验证：`pnpm install --frozen-lockfile`、`pnpm bootstrap`、`pnpm typecheck`、`pnpm lint`、`pnpm check:defaults`、`pnpm architecture:check --changed`、品牌检查、OpenCode Go 回归测试（79/79）全部通过。

## v4.0.0 同步记录（2026-11-25）

上游一个 `chore: sync ZCode source v4.0.0` 提交（`a4b44451`），2209 文件、+149k/−24k。冲突 7 个文件：

- `package.json`：版本冲突，按上游版本号发布 `4.0.0`。
- `README.md` / `README.en.md`：保留本分支带说明的更新记录，新增 v4.0.0 条目。
- `packages/ui/src/WorkspaceHelpMenuButton.tsx`：采用上游 v4.0.0 的 fragment / `PreinstalledToolsDialog` 结构，重新套上本分支的 `LIBRE_VENDOR_SERVICES.feedback` 门禁（反馈、漏洞报告、产品建议入口隐藏）。
- `packages/ui/src/settings/settingsPageConfig.ts`：保留本分支 `vendorServices` 分区，合入上游新增 `remoteDevices` 分区。
- `packages/web/src/main.tsx`：保留 ZCode-Libre 页面标题与本地模式 auth 哨兵，回调回跳改用上游 `webAuthService.resolveCallbackReturnTo`。
- `scripts/engineering-test-files.json`：合并本分支策略/品牌测试清单与上游新增测试。

自动合并后需留意：

- `packages/desktop/src/main/index.ts`、`packages/shared/src/channels.ts`、`packages/services/src/node.ts` 的本分支标记仍在：`webRemoteControlLocal`、`RefreshWebRemoteControlLocalPairing`、`LIBRE_VENDOR_SERVICES`。
- 上游 v4.0.0 新增 `ClientConfigSnapshot.draftModelMigration`，本分支 `createDisabledClientConfigService` 补 `draftModelMigration: null` 以通过类型检查。
- 上游新增文案中的 ZCode 已由 `scripts/apply-brand-naming.py --write` 补齐（8 处）。
- 验证：`pnpm install --frozen-lockfile`、`pnpm bootstrap`、`pnpm typecheck`、`pnpm lint`、`check:defaults`、品牌检查均通过。

## v3.18.2 同步记录（2026-11-16）

上游一个 `chore: sync ZCode source v3.18.2` 提交（`fec97590`），主题是系统凭据存储与 Windows PowerShell 命令执行。冲突 3 个文件：

- `package.json`：版本冲突，按主人要求最终发布 `3.18.4`（同步上游 3.18.2 后继续 patch +1）。
- `README.md` / `README.en.md`：上游改了「更新」列表格式，与本分支带说明的更新记录冲突；保留本分支风格，补充 v3.18.2 同步、v3.18.3、v3.18.4 三条。

自动合并但需留意：

- `packages/desktop/src/main/index.ts`：上游新增 14 行（启动/凭据相关），与本分支遥测开关、局域网远控并存；合并后 `webRemoteControlLocal` 标记仍在，`check:defaults` 通过。
- `packages/shared/src/channels.ts`：上游改动与本地远控通道并存，`RefreshWebRemoteControlLocalPairing` 仍在。
- `packages/services/src/node.ts`、`setting/settingService.ts`：`LIBRE_VENDOR_SERVICES` 策略仍在。
- 上游新增的凭据安全测试、PowerShell 命令测试、E2E pending 用例随合并进入；`pnpm bootstrap`、`pnpm typecheck`、`pnpm lint` 均通过。

## v3.17.1 同步记录（2026-10-24）

上游一个 `chore: sync ZCode source` 提交（`a60ba6a7`，tag `v3.17.1`），5231 文件、+216k/−611k，含测试体系与打包链路重构。冲突 11 个内容冲突（另有一批上游删除 / 本地修改的测试），本次新增的同步注意点：

- **上游退役 App 业务单测**：`test:unit` / `test:unit:affected` 与 `scripts/run-affected-unit-tests.mjs` 被删除，改为 `test:engineering` / `test:engineering:affected`，由 `scripts/engineering-test-files.json` 明确清单，不再自动发现 `packages/**/test`。本分支保留的策略与品牌测试需要手动运行；关键策略测试已加入该清单（营销推送、客户端配置/场景、两个灰度 rollout）。
- **`verify:pre-push` 结构变化**：现在包含 `check-push-worktree`、`check:e2e-remote-targets`、`docs:stale-phrases:check`、`test:engineering:affected`，旧 `test:unit:affected` 不存在。同步时不要把本分支的 pre-push 链路改回旧命令。
- **请求校验 API 改名**：`readRequestVerificationConfig` → `readValidatedRequestVerificationConfig`，并新增 `ApiError`；Coding Plan provider 的 `getClientConfigs()` 仍保留本分支的 `officialClientConfig` 空配置短路。
- **桌面更新新增 Windows Authenticode 校验**：`autoUpdater.ts` 新增 `verifyWindowsAuthenticodeSignature` 导入；本分支的自有 Release 分流保留，合并时不要丢掉 `checkSelfHostedRelease`。
- **Settings 新增 `projects` 入口**：与个人套餐 `personalPlan` 并存，`SettingsPage` 不能只保留一边。
- **onboarding 欢迎页文案被上游移除**：`onboarding.dialog.*` / `onboarding.welcome.*` 在代码中已无引用，本分支按上游删除，只保留 `onboarding.wizard.label`。
- **新增 `/api/v1/client/configs` 下载边界**：`packages/provider-node/src/zcode-builtin-download.ts` 会读取内置 provider 配置，当前没有调用方；若后续接入，必须补 `officialClientConfig` 策略门禁，不能绕过本分支的客户端配置关闭。
- **上游删除的包内单测**：本分支保留了自己修改过的测试（品牌/策略断言），并把其中仍有效的加入 `scripts/engineering-test-files.json`；9 个与上游新实现不兼容的旧测试（`autoUpdaterReadyState`、`browserControlMainBridge`，以及 7 个依赖已移除的 `@testing-library/react` 的 UI 测试）已按上游退役删除。

## v3.16.2 同步记录（2026-10-20）

上游两个 `chore: sync ZCode source` 提交（`0a1fc56d`、`3c5b2276`），4579 文件、+365k/−125k，主题是远程连接 / source server 与工作区外壳重构。冲突 42 个文件，以下是本次新增的同步注意点：

- **`packages/shared` 的测试常量搬到了 `@zcode/shared/test-ids` 子路径**：`TID_*` 现在从 `@zcode/shared/test-ids` 导入，而 `DesktopCommandIds`、`LIBRE_VENDOR_SERVICES`、`ZAI_PROVIDER_ID`、`OAuthProviderMeta` 等仍来自 `@zcode/shared`。合并导入块时容易把两组混在一行，导致值导入自 test-ids 而运行时报错或 lint 重复声明。
- **`WorkspaceSidebar` 被整体重写**：`packages/ui/src/WorkspaceSidebar.tsx` 现在只是 `project-sidebar/index.js` 的再导出，旧实现与 `WorkspaceSidebar/WorkspaceSidebarCollapsedRail.tsx` 已被上游删除（本分支已接受删除）。侧边栏相关改动要落到 `packages/ui/src/project-sidebar/`。
- **上游自己也修了 web-share 别名**，但用的是「根入口精确匹配」；本分支保留正则子路径写法（`/^@zcode\/shared\/(.*)$/` → `packages/shared/src/$1`），因为它同时覆盖子路径导入，已在本地 `pnpm --filter @zcode/web-share build` 验证。合并时别被上游版本覆盖。
- **`prepare` 脚本新增 `pnpm build:cua`**：`pnpm install` 现在会额外构建 CUA（`packages/zcode-cua`，tsc --noEmit）。CI 的 `pnpm install --frozen-lockfile` 会跟着执行，安装时间变长属正常。
- **两个 relay 传输退避测试对运行时版本敏感**：`packages/desktop/test/webRemoteControlTransport.test.ts` 与 `packages/web/test/webRemoteControlTransportV2.test.ts` 与上游逐字节一致，但在 Node **24.18.0** 下有 2 个退避用例失败（仓库 `mise.toml` 锁定 **24.14.0**）。这两条属环境差异，不要在测试里放宽时限；按 `mise.toml` 用 24.14.0 复跑。
- **上游的 affected 测试脚本以 `origin/staging` 作首次推送基线**（`scripts/affected-unit-tests/scope.mjs` 的 `firstPushBase`，缺失时故意报错）。本分支没有 `staging` 分支，首次推 tag 时 pre-push 会因此失败；已改为按 `origin/staging` → `origin/main` 顺序回落，两者都缺失才报错。同步时若上游再改这段，注意保留下沉回落。
- 上游删除了 4 个 UI 测试（`interactionThemeTokens`、`modelConfigHelpCopy`、`onboardingWelcomeI18n`、`shared/test/pluginMarketplaces`）且无替代；本分支已接受删除，紫夜主题的覆盖改由 `styles.css` 相关断言与 `useTheme` 测试承担。

## 同步后自检

```bash
pnpm check:defaults                                    # 默认关闭项未被改回
python3 scripts/apply-brand-naming.py --check          # 品牌文案无遗留
grep -rn "dev.zcode.app" packages/desktop/scripts/     # 无残留上游 appId
grep -rn "initializeCrashCapture(logger, true)" packages/desktop/src/   # 无残留硬编码
grep -n "providerFamilyDomain ||" packages/ui/src/root/useProviderAvailabilityLoginEntryGuard.ts  # 门禁未被改回
git diff upstream/main --stat | tail -1                # 偏离规模是否符合预期
pnpm typecheck && pnpm lint
pnpm run test:engineering:affected                    # 推送钩子用的就是这条；全量核对再跑 pnpm test:engineering
pnpm run build:bootstrap                               # 桌面 Main 由 tsup 从源码打包，验证产物无自由变量引用
ls docs/index.html docs/promo/                         # 站点文件仍在；Pages 由 .github/workflows/pages.yml 发布，不再走 Jekyll
grep -c "ZCODE_TELEMETRY_ENABLED&&" packages/desktop/out/main/index.js  # 应为 0；非 0 说明 index.ts 丢了导入，启动会 ReferenceError 且不建主窗口
```

关键行为抽查（改动涉及产品路径，建议实机确认）：

```bash
pnpm dev:desktop
```

- 未配置任何模型时应进入登录页并**默认展示 API Key 表单**，不应出现 OAuth 渠道按钮。
- 填好 API Key 后重启，**不应再被登录页拦截**（这是第 8 节最重要的行为修正）。
- 应用左上角/侧栏收起态显示的是 ZCode-Libre 的渐变 Z，不是 z.ai 标志。
- 助手里不应出现"问题反馈/产品建议"；升级套餐入口点击无反应。
- 遥测默认关闭：不设 `ZCODE_TELEMETRY_ENABLED` 时，不应向 `zcode.z.ai` 或 ARMS 端点发出任何请求。
