# 生成速率显示（当前会话内存态）

## 目标与边界

在当前会话实时展示主轮模型请求的生成速率，不持久化、不进入快照或恢复链路、不产生网络请求。
刷新、切换 workspace 或重载后数据自然清空；展示数据仅在 renderer 内存中按当前 workspace 保留。

- 流式估算：`stream.chunk.chunkLength ÷ ESTIMATED_TOKEN_CHAR_DIVISOR(3) ÷ 距本请求首个 chunk 的耗时 × 1000`，每个请求最多每 500ms 更新一次。
- 请求结束准确值：`model.request.metrics` 的 `outputTokens ÷ (durationMs - timeToFirstContentMs)`，复用 `calculateOutputTps` 与扩展宿主 `generationPump` 同一口径；缺失必要字段、失败或重试不产生准确值。
- 只统计 `querySource === "main_turn"` 的主轮请求；`parentToolCallId` 子代理 chunk、标题生成、compact、subagent 等旁路请求不计入。

## 所有者与数据流

```text
CLI live facts（model.request.status / stream.chunk / model.request.metrics）
  → 桌面：ConversationTelemetryAttachment 的 onFact 订阅
      ├─ GenerationRateStore.handleFact（唯一内存写者）
      └─ ConversationTelemetrySupervisor.handleFact（既有遥测，已不变）
  → 手机远控：同一 attachment 不建 supervisor，订阅只读事件 onDynamicGenerationRateSignal
      └─ GenerationRateStore.handleFact（仅三类无正文事实，不产生遥测上报）
  → 模型名称旁 ComposerGenerationRateBadge（useSyncExternalStore）
  → 轮尾 ConversationTurnGenerationRate（按 sourceCommandId ?? turnId 的实时平均）
```

- `packages/ui/src/v4/telemetry/generation-rate/`：`GenerationRateTracker` 纯计算、`createGenerationRateStore` 内存 store、两个展示组件；公开入口为 `contract.ts`。
- `ConversationTelemetryAttachment` 在桌面既有 workspace 订阅回调里同时喂给速率 store；手机远控（`web-remote-replayable`）不创建 supervisor，仍由 attachment 持有速率 store 并订阅 `IZCodeAgentService.onDynamicGenerationRateSignal`。该信号由 Window Host 从同一 CLI 遥测通知转发，字段只含上列三类无正文元数据，连接作用域对终端客户端只读放行；不复用 `onDynamicConversationTelemetryFact`，不安装 reporter，不产生网络上报。
- attachment 销毁时 store 一并清理，按 workspace scope 隔离。
- `V4ComposerModelControls` 通过 `ModelConfigSelect` 的 `triggerBadge` 渲染模型名称旁的速率徽标；`ConversationTurnGroup` 在轮尾操作栏前渲染本轮实时平均 TPS。

## 展示规则

- 模型名称旁：流式阶段显示 `~52.1 tok/s`（弱化色，tooltip 标明“输出中估算”）；请求结束后显示准确值；无数据时不渲染。
- 轮尾平均与模型旁徽标互不替代：轮尾汇总整轮，模型旁只反映最近一次主轮请求。
- 工具栏收成纯图标（`group-data-[composer-model-icon=true]/toolbar`）时隐藏徽标，不改变收缩顺序。
- 轮尾实时平均：按本轮（`sourceCommandId ?? turnId`）加权汇总——已完成请求用 `outputTokens / generationDurationMs` 累加，正在输出时并入当前请求的流式估算（`~` 前缀 + tooltip 标注「含当前请求实时估算」）；显示一个平均 `tok/s`，不再逐请求列出多个胶囊。hover/aria 给出参与汇总的请求数、输出 token 与生成用时；没有数据时不渲染。
- 失败请求不进入历史；重试重置流式估算；下一个请求开始后徽标从历史准确值切回流式估算。
- 手机远控通过 HTTP 局域网地址访问属于非安全上下文，没有 `crypto.randomUUID()`；命令构造与草稿 ID 统一使用 `@zcode/shared` 的 `createUuid()`（自带降级），保证移动端可以正常创建草稿会话。

## 验证

- 工程门禁：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`、`pnpm check:defaults`、`pnpm docs:stale-phrases:check`。
- 运行时验收需在桌面本机发送消息，观察流式阶段徽标、请求结束准确值、同轮多请求轮尾历史、失败/重试不记录及刷新后清空；不以静态检查替代运行时确认。
