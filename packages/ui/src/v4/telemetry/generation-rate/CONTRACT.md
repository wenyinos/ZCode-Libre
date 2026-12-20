# generation-rate-renderer

当前会话的实时生成速率展示 owner。只消费 live 遥测事实（`stream.chunk`、`model.request.status`、
`model.request.metrics`），在 renderer 内存中计算并保存，不落盘、不进入快照或恢复链路、不产生网络请求。

- 流式估算：主轮请求的 `stream.chunk.chunkLength` ÷ `ESTIMATED_TOKEN_CHAR_DIVISOR` ÷ 距首个 chunk 的耗时，
  最多每 500ms 更新；不计子代理（`parentToolCallId`）与标题、compact 等旁路请求。
- 准确值：`model.request.metrics` 的 `outputTokens` ÷（`durationMs - timeToFirstContentMs`），
  与 `calculateOutputTps`、`generationPump` 同口径；失败/重试不记录准确值。
- 唯一写者：每个 workspace telemetry attachment 持有一个 `GenerationRateStore`，在既有 `onFact` 订阅回调中喂入事实；
  组件只经 `useSyncExternalStore` 读取。
- 历史按 `sourceCommandId ?? turnId` 分轮保存当前运行期数据；刷新、切换 workspace 或重新加载后清空。

规格见 `docs/ui/generation-rate-display.md`。
