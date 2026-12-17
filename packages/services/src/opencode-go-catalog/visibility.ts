/**
 * OpenCode Go 增强渠道的模型可见性状态机。
 *
 * 参考实现：dsh-opencode-go 0.7.3 的 docs/state-sync.md「模型目录」（MIT）。
 * 语义：
 * - modelVisibility 是用户手动选择，优先级最高且永远保留；
 * - autoEnableNewModels 开启时新模型默认显示；关闭时只显示 knownModelIds；
 * - 关闭瞬间用完整目录生成 knownModelIds；重新开启时，当前目录中不在 knownModelIds
 *   且无手动设置的模型记入 deferredModelIds（保持关闭），随后清空 knownModelIds。
 * 关闭期间新增、重新开启前已下架的模型不会记入 deferred（重新上架时按新模型处理）。
 */

export interface ModelVisibilityState {
  readonly autoEnableNewModels?: boolean | null;
  readonly modelVisibility?: Readonly<Record<string, boolean>> | null;
  readonly knownModelIds?: readonly string[] | null;
  readonly deferredModelIds?: readonly string[] | null;
}

export interface CatalogVisibilityModel {
  readonly id: string;
  readonly deprecated?: boolean;
}

function manualVisibility(
  state: ModelVisibilityState,
  modelId: string,
): boolean | undefined {
  return state.modelVisibility?.[modelId];
}

/** 单个模型是否显示在选择器中。 */
export function isCatalogModelVisible(
  model: CatalogVisibilityModel,
  state: ModelVisibilityState,
): boolean {
  const manual = manualVisibility(state, model.id);
  if (manual !== undefined) return manual;
  if (model.deprecated === true) return false;
  const deferred = state.deferredModelIds?.includes(model.id) ?? false;
  if (deferred) return false;
  if (state.autoEnableNewModels !== false) return true;
  return state.knownModelIds?.includes(model.id) ?? false;
}

/** 可见模型列表（保持目录顺序）。 */
export function visibleCatalogModels(
  models: readonly CatalogVisibilityModel[],
  state: ModelVisibilityState,
): CatalogVisibilityModel[] {
  return models.filter((model) => isCatalogModelVisible(model, state));
}

/** 关闭自动启用：用完整目录记录已知模型。 */
export function disableAutoEnable(
  catalogIds: readonly string[],
): Pick<ModelVisibilityState, "knownModelIds"> {
  return { knownModelIds: [...catalogIds] };
}

/**
 * 重新开启自动启用：当前目录中不在 knownModelIds 且无手动设置的模型进入 deferred；
 * knownModelIds 清空。目录中不存在的旧模型自然遗忘。
 */
export function enableAutoEnable(input: {
  readonly catalogIds: readonly string[];
  readonly state: ModelVisibilityState;
}): Pick<ModelVisibilityState, "knownModelIds" | "deferredModelIds"> {
  const known = new Set(input.state.knownModelIds ?? []);
  const deferred = new Set(input.state.deferredModelIds ?? []);
  for (const id of input.catalogIds) {
    if (known.has(id)) continue;
    if (manualVisibility(input.state, id) !== undefined) continue;
    deferred.add(id);
  }
  return { knownModelIds: [], deferredModelIds: [...deferred] };
}

/** 手动切换一个模型的显示状态（写入 modelVisibility，并从 deferred 移除）。 */
export function setCatalogModelVisibility(
  state: ModelVisibilityState,
  modelId: string,
  visible: boolean,
): Pick<ModelVisibilityState, "modelVisibility" | "deferredModelIds"> {
  return {
    modelVisibility: { ...state.modelVisibility, [modelId]: visible },
    deferredModelIds: (state.deferredModelIds ?? []).filter(
      (id) => id !== modelId,
    ),
  };
}
