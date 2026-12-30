# OpenCode Go 增强渠道（opencode-go-pool）实施计划

> 状态：**实施中（2026-12-17 第一轮完成）**。各阶段完成状态与偏差见文末「实施记录」。
>
> 参考实现：`~/MyWork/dsh-opencode-go` 0.7.3（DSH 插件 dsh-opencode-go，MIT，主人自有项目）。
> 行为基准：参考项目 `docs/state-sync.md` 的状态同步契约与 `README.md` 的功能口径。

## 结论

在现有 provider 体系内新增一种 access 类型 `opencode-go-pool`（「OpenCode Go 增强」渠道），把参考项目的账号池、额度、模型目录、传输增强等特性带入本项目：

1. **原有接入渠道完全不变**。`api-key` 等既有 access 类型行为零改动；用户仍可用普通 API Key 接 opencode.ai，走现有单 key 链路。
2. 增强特性只对 `access.type === "opencode-go-pool"` 的 provider 生效，行为与参考项目对齐。
3. **花费统计不做**（本地价格表、cost 计算、Console CSV 用量报表）——已由 CCSwitch 覆盖，比本方案更全。
4. 不另起独立子系统：模型选择、请求执行、上下文管理全部复用现有 provider 链路，增强逻辑作为该 access 类型的专属行为挂入。

## 背景：参考项目特性与本项目现状差距

| 特性          | 参考项目实现                                                                                                                   | 本项目现状                                                                                                                                      | 处置                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 多账号池      | 20 账号上限、会话亲和（哈希缓存 4096 条持久化）、负载分散（in-flight + 活跃会话 + 额度压力）、限流/额度/凭据冷却换号、切号通知 | `ApiKeyAccessConfig` 单 `apiKey` 字段，无凭据池；429 只退避重试不换号（`runner-retry.ts`）                                                      | **Phase 1 移植**                                                   |
| 额度查询      | `/usage` 5h/周/月窗口、身份化缓存、在飞合并、过期标记、输入栏胶囊                                                              | Provider Balance 已覆盖 opencode-go（`vendorBalances.ts`），但只在设置页「个人套餐」展示；输入栏旁 `contextUsage.tsx` 聚合层对 API Key 用户为空 | **Phase 2 移植**（展示位置）                                       |
| 模型目录      | `{baseURL}/models` 远端发现 + 缓存、可见性状态机（autoEnable/known/deferred）、价格与倍率徽章                                  | 静态配置（builtin JSON + personal config），无远端目录、无价格元数据                                                                            | **Phase 3 移植**（仅本渠道）                                       |
| 用量/花费统计 | 会话级事件流折叠 + 价格计算 + Console CSV 全局聚合                                                                             | App Usage 已有按天/模型 token 统计；无花费                                                                                                      | **不做**，CCSwitch 覆盖                                            |
| 传输增强      | HTTP/SOCKS5 代理、瞬时错误重试、错误脱敏、AMBIGUOUS_DELIVERY 断线重发保护                                                      | 429 退避完善；无代理 dispatcher、无"已发出未确认"区分、错误透传未脱敏                                                                           | **Phase 4 移植**                                                   |
| 图片预算      | 数量/字节预算窗口（超限保留最近图片后缀）、网关错误学习                                                                        | 已有 8 附件上限 + 2000px/5MB 压缩（Jimp）；无历史图片预算窗口                                                                                   | **Phase 5 移植**                                                   |
| 增量续接      | contentKey 校验后复用历史 output items（store=false 客户端回放）                                                               | 无                                                                                                                                              | **Phase 5**（实测不支持服务端 previous_response_id，改客户端回放） |

关键挂点与端点（已核实）：

- agent 侧凭据取用：`apps/zcode-cli/packages/adapters/src/model/model-execution.ts:374` `resolveApiKey(providerConfig)` 直接读 `access.apiKey`——选号逻辑在此分流。
- access schema：`packages/provider/src/config/provider-data-schema.ts` `providerAccessDataSchema` 为 discriminatedUnion，新增变体即可。
- 参考项目默认端点 `https://opencode.ai/inference/go/v1`；本项目 `vendorBalances.ts:54` 识别旧路径 `/zen/go`——渠道识别两者都收。
- 目录端点 `{baseURL}/models`（gzip、缓存文件 + sourceURL 一致性校验）；额度端点 `{baseURL}/usage`。

## 非目标

- 花费统计：不做本地价格表、不做 cost/microCents 计算、不做 Console CSV（`/console/api/v2/usage/export`）聚合与用量报表页（CCSwitch 覆盖）。
- 不改任何既有 access 类型的行为与 schema。
- 不做通用多厂商凭据池（多 Key 轮换仅限 OpenCode Go 渠道，不推广到其他 provider）。
- **增量续接仅限 OpenCode Go 渠道**：客户端回放状态校验不推广到其他 provider/渠道（实测 OpenCode Go 不支持服务端 previous_response_id）。
- CLI TUI 第一版不做额度面板与账号管理界面；CLI 侧只保证切号发生时请求结果文案明确（桌面与 Web UI 全量做）。
- 不替代云端能力，不涉及官方账号登录。

## 渠道设计

### 渠道识别

- 唯一判据：`access.type === "opencode-go-pool"`。
- `api.baseUrl` 必须指向 OpenCode Go 端点（hostname `opencode.ai` 且 pathname 含 `/go/`；`/inference/go/v1` 与 `/zen/go/v1` 均接受）。schema 校验时拒绝其他 baseUrl，避免误配。

### 配置结构（provider_config.json 个人 provider）

```jsonc
{
  "opencode-go-plus": {
    "group": "standard-personal",
    "access": {
      "type": "opencode-go-pool",
      "accounts": [
        { "id": "a1", "name": "主号", "apiKey": "sk-…", "enabled": true },
        { "id": "a2", "name": "备号", "apiKey": "sk-…", "enabled": false },
      ],
      "proxyUrl": "socks5://…",
      "autoEnableNewModels": true,
      "modelVisibility": { "deepseek-v4.1-flash": true },
    },
    "api": {
      "type": "openai-chat-completions",
      "baseUrl": "https://opencode.ai/inference/go/v1",
    },
    "personalModelIds": [],
    "modelOrder": [],
  },
}
```

- `accounts`：1–20 个；`id`/`name`/`apiKey` 非空，重复 key 拒绝（对齐参考项目 `assertAccounts` + `duplicateOf` 提示）。
- `knownModelIds` / `deferredModelIds` 为内部状态字段，由可见性状态机维护（见 Phase 3），用户不手编。
- key 明文存配置文件，与现有 `api-key` 渠道一致（决策点 ①，见风险节）。

### 状态所有者

| 状态                     | 所有者                                                   | 位置                             | 对齐参考项目                                     |
| ------------------------ | -------------------------------------------------------- | -------------------------------- | ------------------------------------------------ |
| 账号池（亲和/负载/冷却） | agent 进程内，每进程独立统计                             | CLI adapters `opencode-go-pool/` | `affinity.ts` / `load.ts` / `failover.ts`        |
| 会话→账号绑定            | 内存 Map + 哈希缓存文件（4096 条 LRU，只存哈希不存 key） | agent 侧缓存文件                 | `affinity.ts`（`go.sessions.json` 同构）         |
| 额度快照（5h/周/月）     | 服务层，身份化缓存 + 在飞合并                            | services                         | `usage.ts`（`GoUsageService`）                   |
| 模型目录 + 可见性        | 配置 + 缓存文件，代际拒绝旧响应                          | services                         | `catalog.ts` + state-sync「模型目录」节          |
| 切号通知                 | agent 产生 → protocol 事件 → UI toast                    | protocol + ui                    | `GoAccountSwitch`（quota/rate-limit/credential） |

## 分阶段实施

### Phase 0：spec + 架构登记（0.5 天）

| 项     | 内容                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| spec   | 本文档升级为正式 spec：补验收场景矩阵（网关/凭据/默认账号变化时的缓存失效表，照搬参考项目 state-sync.md 的表格）                                 |
| 协议   | `packages/shared/src/zcode-protocol/index.ts` 新增 RPC 与事件：额度读取、目录刷新、账号池状态读取、切号通知事件                                  |
| schema | `packages/provider/src/config/provider-data-schema.ts` 新增 `opencodeGoPoolAccessDataSchema`（sparse + complete 两档，对齐现有 access 变体写法） |
| 登记   | `UPSTREAM.md` 新增第 16 节（OpenCode Go 增强渠道，逐项记录偏离）；`architecture-policy.yaml` 补 unmanaged-new-file 例外                          |
| 验证   | `pnpm check:defaults`、typecheck、lint、`architecture:check --changed`                                                                           |

### Phase 1：渠道接入 + 多账号池（核心，2–3 天）

**agent 侧**（`apps/zcode-cli/packages/adapters/src/model/opencode-go-pool/` 新目录）：

- `accountPool.ts`：
  - 选号：新会话选压力最小账号（in-flight 请求数 + 近 5 分钟活跃会话 + 额度压力百分比，额度快照仅用 2 分钟内的）；已有会话沿用原账号。
  - agent 侧额度快照：选号前惰性刷新 `/usage`（2 分钟有效、10s 超时；失败退化为仅 in-flight + 会话数选号，不阻塞请求），对齐参考项目"调度只用最近 2 分钟快照"。
  - 冷却：rate-limit 默认 15s（尊重 Retry-After）、quota 5min、凭据拒绝 5min；冷却中的账号不参与选号。
  - 换号条件：**仅在请求未发出输出、未计费、未中止时**才自动换号重试（对齐 `failover.ts` 的 `accountFallback` 语义：RATE_LIMIT→rate-limit、QUOTA→quota、AUTH/MISSING/INVALID_CREDENTIAL→credential）。
  - 亲和缓存：session→账号哈希绑定，4096 条 LRU，持久化到 agent 缓存目录；网关、账号 ID、key 任一不匹配时不恢复旧绑定。
- 切号通知：换号成功后经 protocol 事件上报 `{fromRef, toRef, reason, at}`，UI toast 提示。

**挂点**：`model-execution.ts` 的 `resolveApiKey` 分流——`opencode-go-pool` 走选号；请求结束/取消/提前关流时释放 in-flight 计数。

**UI**：设置页 provider 分区为该类型渲染账号列表管理（增删改、启停、冷却状态、重复 key 提示、当前绑定会话数），参考 `Accounts.tsx` 结构；i18n zh/en。

**验证**：CLI adapters 独立测试入口覆盖选号/冷却/亲和/换号条件纯函数；typecheck/lint/architecture。

### Phase 2：额度服务 + 输入栏胶囊（1 天）

- services 新增 OpenCode Go 额度服务（`/usage` 拉取，5h/周/月窗口 + 重置时间 + rate-limited 状态）：
  - 身份化缓存：key + baseUrl + 代理一致性校验，不一致即失效。
  - 在飞合并（同身份并发只发一次）、10s 新鲜期、30s 过期标记、手动刷新取代旧请求、迟到响应不覆盖新刷新。
  - 可重试错误保留旧读数并带过期标记；不可重试错误清空。
- UI：`packages/ui/src/chat-input-toolbar/contextUsage.tsx` 聚合层加「OpenCode Go」段（仅增强渠道激活时渲染）；胶囊点击展开窗口进度条 + 重置倒计时，复用 `ProviderBalancePanel` 的 `BalanceWindowRow` 样式。
- 额度展示与多账号的关系（已定夺）：
  - 输入栏胶囊显示**当前会话绑定账号**的额度，切号后跟随新账号（对齐参考项目 `activeRef` 语义）。
  - 设置页「个人套餐」分区对 pool 类型 provider **按账号逐行展示**全部账号的 5h/周/月窗口，为 Phase 1 账号管理页提供状态列。
  - 现有 ProviderBalance 的 opencode-go 单 key 分支保留，普通 `api-key` 渠道继续用它。

**验证**：额度解析与缓存策略纯函数测试；UI 渲染手动验证（真实 key）。

### Phase 3：模型目录 + 可见性 + 徽章（1.5 天）

- services 目录服务：
  - `{baseURL}/models` 拉取：gzip、1MiB 响应上限、缓存文件（version + sourceURL 一致性校验）、成功 5 分钟内复用、失败 15s 退避、请求代际记录（网关/代理/代际不匹配拒绝旧响应）、传输失败保留已知条目并标过期、有效空目录清空。
  - 解析 `GoModel`：contextWindow、maxTokens、deprecated、releaseDate、inputModalities、price（含 tiers）、goMonthlyUsage。
- 可见性状态机（对齐 state-sync「模型目录」节）：
  - `autoEnableNewModels` 切换：先记录设置版本再刷新目录；刷新失败/过期数据/版本冲突取消写入；成功后开关与目录快照按原设置版本一次写入。
  - 关闭时用完整目录生成 `knownModelIds`；重新开启时仅将不在其中且无手动设置的模型追加进 `deferredModelIds`，随后清空 `knownModelIds`。
  - 优先级：配置不完整不可用 → `modelVisibility` 手动选择 → 已弃用与 deferred 关闭 → 其余按 autoEnable。
- UI：目录管理页（上下文/最大输出/输入模态对比、显示隐藏开关、免费徽章、Go 月额度折算倍率徽章）；`ComposerModelMenu` 模型项加免费/倍率徽章。
  - 价格与倍率数据全部来自目录端点，**不做本地价格表、不做花费计算**；倍率徽章如不需要可砍（决策点 ③）。

**验证**：目录解析/可见性状态机纯函数测试（对齐参考项目 `catalog.spec` 场景）。

### Phase 4：传输增强（1 天）

- 代理：undici `ProxyAgent` / `Socks5ProxyAgent`（仅增强渠道请求走 dispatcher；dispatcher 生命周期管理对齐 `transport.ts` 的 retire 模式）。
- AMBIGUOUS_DELIVERY：`runner-generate.ts` attempt 循环记录请求发出（收到响应头/首字节置位）；流中断且已置位时终止重试预算，错误文案明确提示"上一条请求可能已执行，为避免重复计费已停止自动重试"。
- 错误脱敏：`redaction.ts` 移植——错误信息中的 key、完整 URL 剔除后再展示/记日志（含 HTML 标签、控制字符清理与 256 字符截断）。

**验证**：脱敏与 AMBIGUOUS_DELIVERY 判定纯函数测试；代理连通性手动验证。

### Phase 5：图片预算 + 增量续接（1.5–2 天，放最后）

- 预算窗口（`retainedImages` 移植）：agent 消息组装时对 inline 图片做数量/字节预算（websocket 25/15MiB、http 50/30MiB 窗口），**保留最近后缀**——重放更长对话不会找回早前丢弃的图；原附件与聊天记录不变。
- 网关错误学习：从 429 错误文本提取图片数量限制（仅识别明确绑定图片数量的表述）并按会话/路由记忆（Map 512 条上限），后续请求提前裁剪。
- **增量续接（2026-12-17 实测后方案调整）**。实测结论：OpenCode Go 网关明确拒绝服务端存储（`store: true` → "OpenCode doesn't store responses"；`previous_response_id` → "include earlier output in the input instead"），响应头也不返回响应 ID（只有 `x-opencode-log-id`/`x-zen-model`；响应体 `id: "resp_..."` 仅作诊断）。因此原 `previous_response_id` 服务端续接**不可行**，改为客户端回放状态校验：
  - replayState 信封：每轮 assistant 消息完成后在消息上记录 `{ response: { kind, version, api, model, provider, contentKey, contextChars, usage }, blocks }`；下轮组装请求时校验（provider/model/api 匹配、`contentKey` 与消息内容一致——内容被编辑即降级）。
  - **复用而非续接**：校验通过的历史 assistant 内容按 output items（含 reasoning encrypted_content 与工具调用）回放；校验失败自动降级为全量历史重发并告警，**降级不报错、不中断对话**。
  - `contextBudget`：用 replayState 里的实测 `usage.totalTokens` + 字符差估算上下文 token，用于 maxTokens 预算。
  - 请求层接线仍需 core 消息模型持久化 replayState 并提供写回通道（当前未完成）。

**验证**：预算窗口纯函数测试（对齐参考项目 `retainedImages` 用例：同后缀不变式）；replayState 校验/降级纯函数测试（5 个通过）；服务端续接已实测排除（直连与 127.0.0.1:7890 代理复现一致）。

### Phase 5 最终实施方案（2026-12-17 补充，**已实施**）

**目标**：仅对 `opencode-go-pool` 渠道提供"增量能力"，内置渠道零改动。经实测修订后的最终定义：**统一 Responses 协议 + 客户端 output items 回放**，不使用 `previous_response_id`/`store:true`（网关禁止）。

**实施状态（2026-12-17）**：✅ 已完成

- `model-execution.ts` 的 `toAiSdkProviderConfig`：pool 类型强制 `apiFormat="openai-responses"`（kind openai），忽略 provider 配置的协议；内置渠道保持原逻辑。
- 设置页 `shouldShowProviderApiFormat`：pool 类型隐藏 API 格式选择。
- `opencode-go-wire.test.ts` 新增 pool 契约用例（16/16 通过）：断言 `/responses` 端点、`store:false`、无 `previous_response_id`、加密推理作为 input reasoning item 回放。

**实测依据**：

1. OpenCode Go `/responses` 端点对 6/7 个对话模型可用（deepseek-v4.1-flash、glm-5.3、mimo-v2.6-flash、hy4-flash、minimax-m3.1-flash、deepseek-v4.1-flash-fast 均 200；systemone 决策类不参与）。
2. 客户端回放加密推理被接受：subq-savant-1.4-free 第一轮返回 reasoning item（`encrypted_content`），将其与 message item 作为第二轮 input 发送 → 200、无错误。
3. 参考项目的 WS+`previous_response_id` 增量依赖 `@opencode/ai` SDK checkpoint（mock 测试），真实网关拒绝服务端存储，故不移植 WS 层。

**改动设计**：

| #   | 改动                                                                                                       | 落点                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | pool 渠道强制 Responses 协议（忽略 provider 配置的 api.type）                                              | `model-execution.ts` 的 `toAiSdkProviderConfig`：pool 类型固定 `kind:"openai"` + `providerOptions.apiFormat="openai-responses"`；设置页对 pool 隐藏 API 格式选择（固定显示 Responses） |
| 2   | 请求保持 `store:false`（已全局强制，pool 天然继承）                                                        | `withOpenAiResponsesReplayOptions`（现有）                                                                                                                                             |
| 3   | 历史回放：加密 reasoning（按 itemId/密文）+ 文本 + 工具调用按 output items 回放；无密文 reasoning 自动删除 | `transform.ts` 的 `toOpenAiResponsesReplayContent`（现有，store=false 分支）                                                                                                           |
| 4   | 降级：编辑历史/切模型/无密文 → 自动清理不可回放块，仅文本回放                                              | 现有清理逻辑 + `signedReasoningReset`（现有）                                                                                                                                          |
| 5   | reason 回放内容校验（可选增强）：contentKey 校验仅在有密文且疑似编辑时启用                                 | `replay-state.ts`（已有纯逻辑，不新增 core 字段）                                                                                                                                      |

**明确不做**：不移植 WebSocket 传输；不发送 `previous_response_id`/`store:true`；不新增 core 消息字段（利用已有 providerOptions 持久化）；不改任何内置渠道逻辑。

**验证计划**：扩展 `opencode-go-wire.test.ts`（wire 级断言：pool 请求走 `/responses`、`store:false`、无 `previous_response_id`、加密 reasoning 作为 input items 发送）；真机多轮会话（subq 有密文 / deepseek 无密文两场景）；全仓 typecheck/lint/architecture/check:defaults。

**工期**：约 1–2 天（协议强制 0.5 天 + wire 测试适配 0.5 天 + 真机验证 0.5 天）。

## 贯穿性工作

- 每阶段收尾顺序：`UPSTREAM.md` 记录 → `pnpm check:defaults` → typecheck → lint → `architecture:check --changed`。
- 测试策略：CLI adapters 独立测试入口覆盖纯函数（选号/冷却/亲和、目录解析/可见性、额度缓存、脱敏、预算窗口）；App 业务单测不恢复；工程门禁走 `pnpm test:engineering <文件>`。
- 发布：每完成一个 Phase 可按上游版本号节奏发 patch，禅道同步记录。
- i18n：所有新 UI 文案 zh/en 同步。

## 风险与决策点（已全部定夺，2026-12-17）

| #   | 项           | 结论                                                                                                                                                                         | 依据                                                               |
| --- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| ①   | key 存储方式 | **明文存 provider_config.json**，与现有 `api-key` 渠道一致；后续如需加密全渠道一起迁 credentialService                                                                       | 渠道间一致；CLI 独立运行不依赖 Desktop 密钥环                      |
| ②   | 增量续接     | **方案调整（实测）**：OpenCode Go 不存储响应，`store: true`/`previous_response_id` 被拒；改为**客户端回放状态校验**（store=false + input 回放历史 output items），仅限本渠道 | 2026-12-17 实测：直连与代理均报 "OpenCode doesn't store responses" |
| ③   | 倍率徽章     | **保留**。数据来自目录端点（非本地价格表、非花费计算），用于选模型时看额度消耗速度                                                                                           | 零维护成本，选型刚需                                               |
| ④   | 额度展示     | 胶囊跟随**当前会话绑定账号**；「个人套餐」对 pool 类型**按账号逐行展示**                                                                                                     | 对齐参考项目 `activeRef` 语义                                      |
| ⑤   | CLI TUI 范围 | 第一版不做 TUI 额度面板/账号管理，只保证切号文案明确                                                                                                                         | 桌面/Web UI 全量做，CLI 界面体系差异大                             |
| ⑥   | 目录模型接入 | 远端目录模型作为**动态模型集**直接参与 resolver 合并（不写 `personalModelIds`），可见性由状态机控制                                                                          | 对齐参考项目语义，避免目录与手动配置互相踩踏                       |
| ⑦   | 端点路径     | 参考项目 `inference/go/v1` 与本项目 vendorBalances 已识别的 `zen/go` 都收                                                                                                    | OpenCode 改过路径                                                  |
| ⑧   | 上游同步     | access schema 扩展改上游文件，冲突按"保留本分支偏离 + 合入上游新结构"处理；新文件走 architecture 例外                                                                        | 既有流程                                                           |

剩余实施风险（非决策）：

- 增量续接已实测确认 OpenCode Go 不支持服务端存储（见 Phase 5）；客户端回放接线依赖 core 消息模型扩展，单独立项。
- 切号通知需要 protocol 事件通道（agent → renderer），Phase 1 开工前核实现有通知通道复用方式。

工期合计：Phase 0–4 约 6–7.5 个工作日；Phase 5 约 1.5–2 天（续接已定保留）。

## 验收场景（实施时逐项补状态）

| 场景            | 期望行为                                                                       | 参考                          |
| --------------- | ------------------------------------------------------------------------------ | ----------------------------- |
| 新会话选号      | 选压力最小账号；同会话后续请求沿用原账号                                       | state-sync「账号池」          |
| 限流换号        | 429 且未发出输出 → 冷却原号 + 换号重试；已发出输出/已计费 → 不换，正常报错     | `failover.ts`                 |
| 凭据错误        | AUTH/无效 key → 冷却 5min，替代请求成功后才重新绑定                            | `accountFallback`             |
| 停用账号        | 解除绑定；在飞请求可完成                                                       | state-sync                    |
| 额度身份切换    | 换 key/换 baseUrl/换代理 → 旧读数失效；同 key 重复读取 10s 内合并              | state-sync「Web 额度」        |
| 目录刷新失败    | 已知条目保留并标过期；旧代际响应拒绝写入                                       | state-sync「模型目录」        |
| autoEnable 切换 | 刷新失败/版本冲突取消写入；known/deferred 语义与参考一致                       | state-sync                    |
| 断线重发        | 请求已发出未确认 → 停止自动重试，明确提示                                      | `AMBIGUOUS_DELIVERY`          |
| 回放复用        | 历史可复用时按 output items 回放（store=false）；上下文预算按实测 usage 估算   | `replay.ts` / `contextBudget` |
| 续接降级        | 编辑过历史消息、provider/model 不匹配或切号后 → 自动降级全量重发，不报错不中断 | `replayBlocks` degrade        |
| 图片超预算      | 保留最近后缀；重放更长对话不找回已丢图                                         | `retainedImages`              |
| 错误脱敏        | 错误信息不含 key 与完整 URL                                                    | `redaction.ts`                |

## 实施记录（2026-12-17 第一轮）

| 阶段    | 状态                            | 产物与验证                                                                                                                                                                                                                                                                                                                                                                    |
| ------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 0 | ✅ 完成                         | access schema/配置类/resolver 三路序列化；UPSTREAM.md §16；architecture 例外（6 项）。`pnpm typecheck`、`architecture:check --changed` 通过                                                                                                                                                                                                                                   |
| Phase 1 | ✅ 完成（会话亲和简化）         | `account-pool.ts`（轮询/冷却/Retry-After）、`pool-fetch.ts`（逐请求选号 + Authorization 覆盖 + 失败冷却）、`model-execution.ts` 接入；设置页 `OpencodeGoPoolAccountsEditor` + i18n；8 个单测通过                                                                                                                                                                              |
| Phase 2 | ✅ 完成                         | Provider Balance 对 pool 逐账号展开（`providerBalanceService.ts`）、双端点回退（`vendorBalances.ts`）；输入栏胶囊已在第三轮后按主人要求删除                                                                                                                                                                                                                                      |
| Phase 3 | ⚠️ 部分完成                     | 目录服务（拉取/解析/缓存/代际）+ 可见性状态机 + 8 个测试通过；**目录管理页 UI 与 resolver 动态模型合并未做**（模型仍按 personalModelIds 进入选择器）                                                                                                                                                                                                                          |
| Phase 4 | ✅ 完成（错误脱敏沿用现有机制） | 渠道级 `proxyUrl`（proxy-agent 支持 http/https/socks5）、`opencodeGoPool` 标记、AMBIGUOUS_DELIVERY（流已创建且无错误 chunk 时停止自动重放）。错误脱敏沿用现有 `sanitizeModelNetworkHeaders`，未新增通用文本脱敏。**追加修复**：`isOpenCodeGoBaseUrl` 识别 `/inference/go/v1`（实测该端点要求 `x-opencode-session`，原实现只识别 `/zen/go/v1` 会 400 MissingSessionID）        |
| Phase 5 | ✅ 完成（最终方案）             | 图片预算窗口 + 网关错误学习 + 8 个测试；增量能力按最终方案实施：pool 渠道强制 Responses 协议（`toAiSdkProviderConfig`）+ 客户端 output items 回放（复用现有 `toOpenAiResponsesReplayContent`）+ 设置页隐藏 API 格式选择 + wire 契约测试 16/16 通过（/responses、store=false、无 previous_response_id、加密推理回放）。真机实测：subq 加密推理回放 200、deepseek responses 200 |

已确认的偏差（如实记录，后续迭代）：

1. **会话亲和**：v1 为轮询 + 冷却过滤，未持久化 session→账号绑定（参考项目 `go.sessions.json`）。
2. **切号通知**：当前仅写入日志（`OpenCode Go 账号已冷却`），未接入 protocol 事件与 UI toast。
3. **目录模型动态合并**：目录服务与可见性状态机已就绪，但 resolver 仍按 `personalModelIds` 执行；目录管理页 UI（浏览/一键添加/显示隐藏）未实现。
4. **增量能力（已实施最终方案）**：实测 OpenCode Go 不存储响应，服务端 `previous_response_id` 不可行；按"统一 Responses 协议 + 客户端 output items 回放"实施（pool 渠道强制 responses、设置页隐藏格式选择、wire 测试锁定契约）。`replay-state.ts` 的 contentKey 校验作为可选增强保留，不阻塞主链路。
5. **目录管理页 / 模型选择器徽章**：未实现，Phase 3 的 UI 部分留待下一轮。

## 实施记录（2026-12-17 第三轮：内嵌渠道设置）

> 本轮按「全部设置项直接内嵌到 OpenCode Go 增强渠道卡片」实施，不新增独立设置分区，不引入参考项目的外观页。

**已完成的设置 UI 接线**：

| 区块（均在渠道卡片内）     | 设置项                                                                                                  | 落点                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 账号池（原有）             | 增删/启停/保存账号                                                                                       | `OpencodeGoPoolAccountsEditor`                                                                          |
| 渠道设置（内嵌）           | 代理地址（staged 保存）、目录缓存分钟（1–10080，默认 60）、测试连接（不发送 API Key）                    | `OpencodeGoPoolAdvancedSettings` + `getCatalog`/`probeConnection`                                       |
| 渠道设置（只读说明）       | 传输协议（HTTP SSE；说明 WebSocket 不可用原因）、增量能力（客户端回放，不依赖 WS、不减少上传体积）、流空闲超时与重试策略（全局控制） | 同组件只读行                                                                                            |
| 逐账号额度（内嵌）         | 按账号只读 5h/周/月剩余百分比 + 刷新                                                                    | `OpencodeGoPoolQuotaList`                                                                                |
| 模型目录（增强）           | 生效 Base URL 修复、自动启用新模型开关（known/deferred 状态机）、全部显示/隐藏、手动设置标记、倍率徽章 | `OpencodeGoCatalogSection` + `InlineEditableProviderCard` 状态机接线                                     |
| 模型菜单徽章（原有）       | 免费 / 价格徽章（传生效 baseUrl）                                                                        | `V4ComposerToolbar`                                                                                     |

**数据层改动**：

- `opencode-go-pool` access 新增 `catalogRefreshMinutes`（schema / 类 / resolver / 目录服务 / Node 端解析）。
- `IOpencodeGoCatalogService` 新增 `probeConnection`；`getCatalog` 新增 `refreshMinutes` 与 `proxyUrl`。
- `packages/services/src/opencode-go-catalog/opencodeGoProxyFetch.ts`：渠道级代理层（http/https 用 undici `ProxyAgent`，socks5 用 `node:net` 连接器对接 undici `Agent`），供目录、探测与额度查询共用；不新增依赖。
- `providerBalanceService.ts`：`opencode-go-pool` 额度查询使用渠道级 `proxyUrl`。

**验证**：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm test:engineering`（opencodeGoCatalog 10 个用例 + settingsPageConfig + localServicesRemoteAuthority）、`pnpm --filter @zcode/desktop prepare:remote-v4` 全部通过。

**仍保留的边界（与上一轮一致）**：

- 会话亲和仍为轮询 + 冷却过滤；切号通知仍只写日志。
- 目录模型仍通过「添加」写入个人模型列表，resolver 不做隐式动态合并。
- 参考项目的外观页、WebSocket 传输、用量/花费统计明确不做。
- 输入栏额度胶囊已按主人要求删除（仅保留设置页「个人套餐」与渠道卡片内的逐账号额度只读列表）。


## 后续增强（2026-12-20：当前会话实时生成速率）

与 OpenCode Go 渠道相互独立、不改协议与 CLI 的纯 renderer 展示：

- 新增当前会话主轮请求的实时 `tok/s`：模型名称旁流式阶段显示估算（`~`），请求结束显示服务商口径准确值；轮尾按 `sourceCommandId ?? turnId` 显示该轮实时平均（已完成请求加权汇总 + 在途估算）。
- 仅内存态，刷新或切换工作区后清空；不持久化、不新增网络请求和遥测上报。
- 手机远控通过只读 `onDynamicGenerationRateSignal` 信号复用同一速率计算与展示，不建遥测 supervisor；移动端命令构造改用带非安全上下文降级的 `createUuid()`。
- 规格：`docs/ui/generation-rate-display.md`；发布 `v4.2.3`，移动端修复随 `v4.2.4` 发布。

## v4.2.5 审查修订（2026-12-30）

- 取消 `model-execution.ts` 强制覆写 `apiFormat: "openai-responses"`，恢复设置页 `ProviderCardSections` 的协议格式选择器。
- `pool-fetch.ts` 适配多协议鉴权头（`authorization` / `x-api-key` / `x-goog-api-key`）与 429/401/403 池内即时换号，429 响应体限读 16 KiB，修复 `Retry-After` 空白字符串解析。
- 移除未接线的死代码：`replay-state.ts`、`opencode-go-replay-state.test.ts`、对应 `architecture-policy.yaml` 例外，以及 `image-budget.ts` 中的 `parseImageCountLimit` / `ImageLimitMemo`。
- `V4ComposerToolbar.tsx` 接入 `isCatalogModelVisible` 过滤（保留当前选中模型）并按 `group.key` 匹配目录徽章。
- 修复 `opencodeGoProxyFetch.ts`（默认端口、IPv6 展开、255 字节校验、防粘包 `unshift` 与 timeout 清理），补全本地回环 mock SOCKS5/HTTP 单测 `opencodeGoProxyFetch.test.ts`。
