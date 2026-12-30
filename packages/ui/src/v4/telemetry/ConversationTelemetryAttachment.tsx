import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import type { ConversationTelemetryInput } from "@zcode/shared/zcode-protocol-v4";
import { resolveWorkspaceTelemetryDetail, type IPlatformService } from "@zcode/shared";
import { createConversationTelemetryService, type IServiceAccessor } from "@zcode/services";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { ConversationTelemetrySupervisor } from "@/v4/telemetry/conversationTelemetrySupervisor.js";
import {
  createGenerationRateStore,
  type GenerationRateStore,
} from "@/v4/telemetry/generation-rate/contract.js";

interface ConversationTelemetryAttachmentScope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

interface ConversationTelemetryAttachmentValue {
  scope: ConversationTelemetryAttachmentScope;
  /** 仅桌面提供；手机远控为 null，仅提供 generationRateStore。 */
  supervisor: ConversationTelemetrySupervisor | null;
  generationRateStore: GenerationRateStore;
  foregroundEnabled: boolean;
}

interface SupervisorRegistryEntry {
  key: string;
  logicalScopeKey: string;
  mode: "telemetry" | "rate-only";
  /** 仅桌面创建；手机远控（web-remote-replayable）为 null，不安装 reporter。 */
  supervisor: ConversationTelemetrySupervisor | null;
  generationRateStore: GenerationRateStore;
  refCount: number;
  subscription: { dispose(): void } | null;
  stale: boolean;
  workspaceDetached: boolean;
  disposeTimer: ReturnType<typeof setTimeout> | null;
}

interface SupervisorLease {
  entry: SupervisorRegistryEntry;
  release(): void;
}

const serviceGenerationIds = new WeakMap<object, number>();
let nextServiceGenerationId = 1;
const supervisorRegistry = new Map<string, SupervisorRegistryEntry>();

function serviceGenerationId(service: object): number {
  const existing = serviceGenerationIds.get(service);
  if (existing !== undefined) return existing;
  const created = nextServiceGenerationId;
  nextServiceGenerationId += 1;
  serviceGenerationIds.set(service, created);
  return created;
}

function attachmentScopeKey(
  scope: ConversationTelemetryAttachmentScope,
  service: object,
  mode: "telemetry" | "rate-only",
): string {
  const workspaceKey = scope.workspaceIdentity?.trim() || scope.workspacePath;
  return [
    scope.remoteSessionId ?? "__base__",
    workspaceKey,
    serviceGenerationId(service),
    mode,
  ].join("\u0000");
}

function logicalAttachmentScopeKey(scope: ConversationTelemetryAttachmentScope): string {
  const workspaceKey = scope.workspaceIdentity?.trim() || scope.workspacePath;
  return [scope.remoteSessionId ?? "__base__", workspaceKey].join("\u0000");
}

function sameScope(
  left: ConversationTelemetryAttachmentScope,
  right: ConversationTelemetryAttachmentScope,
): boolean {
  return (
    (left.remoteSessionId ?? "__base__") === (right.remoteSessionId ?? "__base__") &&
    (left.workspaceIdentity?.trim() || left.workspacePath) ===
      (right.workspaceIdentity?.trim() || right.workspacePath)
  );
}

function acquireSupervisor(
  scope: ConversationTelemetryAttachmentScope,
  services: IServiceAccessor,
  platform: Pick<IPlatformService, "reportArmsCustomEvent" | "reportTelemetryEvent"> | null,
): SupervisorLease {
  const mode: "telemetry" | "rate-only" = platform ? "telemetry" : "rate-only";
  const logicalScopeKey = logicalAttachmentScopeKey(scope);
  const key = attachmentScopeKey(scope, services.zcodeAgentService, mode);
  // service generation 换代时，零引用旧 supervisor 立即销毁；仍被 pane 使用的旧代标 stale，
  // 等末位 lease 释放再清理。不能让旧/新 generation 同时长期订阅同一 workspace。
  for (const [candidateKey, candidate] of supervisorRegistry) {
    if (candidate.logicalScopeKey !== logicalScopeKey || candidateKey === key) {
      continue;
    }
    if (candidate.mode !== mode) {
      continue;
    }
    supervisorRegistry.delete(candidateKey);
    candidate.stale = true;
    if (candidate.refCount === 0) disposeSupervisorEntry(candidate);
  }
  let entry = supervisorRegistry.get(key);
  if (entry) {
    if (entry.disposeTimer) {
      clearTimeout(entry.disposeTimer);
      entry.disposeTimer = null;
    }
    entry.refCount += 1;
  } else {
    entry = {
      key,
      logicalScopeKey,
      mode,
      // 手机远控 attachment 只读生成速率信号：不创建遥测 supervisor，不产生网络上报。
      supervisor: platform
        ? new ConversationTelemetrySupervisor({
            platform,
            workspaceScopeKey: key,
            workspaceTelemetryDetail: resolveWorkspaceTelemetryDetail(scope),
          })
        : null,
      generationRateStore: createGenerationRateStore(),
      refCount: 1,
      subscription: null,
      stale: false,
      workspaceDetached: false,
      disposeTimer: null,
    };
    supervisorRegistry.set(key, entry);
  }
  let released = false;
  return {
    entry,
    release: () => {
      if (released) return;
      released = true;
      entry.refCount -= 1;
      if (entry.refCount > 0) return;
      if (entry.stale || entry.workspaceDetached) {
        disposeSupervisorEntry(entry);
        return;
      }
      // StrictMode 开发态会紧接着卸载并重新挂载同一 memoized lease；延迟一个宏任务再销毁只读条目，
      // 防止刚建好的 generationRateStore 被误 dispose 后永久失效。
      if (!entry.supervisor) {
        if (entry.disposeTimer) clearTimeout(entry.disposeTimer);
        entry.disposeTimer = setTimeout(() => {
          entry.disposeTimer = null;
          if (entry.refCount === 0) {
            disposeSupervisorEntry(entry);
          }
        }, 0);
      }
    },
  };
}

function disposeSupervisorEntry(entry: SupervisorRegistryEntry): void {
  if (entry.disposeTimer) {
    clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
  if (supervisorRegistry.get(entry.key) === entry) {
    supervisorRegistry.delete(entry.key);
  }
  entry.subscription?.dispose();
  entry.subscription = null;
  entry.supervisor?.dispose();
  entry.generationRateStore.dispose();
}

/** 窗口/测试销毁边界；生产 page 生命周期结束时不保留 orphan subscription。 */
export function disposeConversationTelemetrySupervisors(): void {
  for (const entry of supervisorRegistry.values()) {
    disposeSupervisorEntry(entry);
  }
  supervisorRegistry.clear();
}

/**
 * Root tab 事实源裁决 workspace detach。切 task/切 tab 不会移除 scope；真正关闭最后一个
 * workspace tab 才标记 detached，零引用立即销毁，有存量 pane 则等其 release 后销毁。
 */
export function reconcileConversationTelemetryWorkspaceScopes(
  scopes: readonly ConversationTelemetryAttachmentScope[],
): void {
  const attachedKeys = new Set(scopes.map(logicalAttachmentScopeKey));
  for (const entry of supervisorRegistry.values()) {
    entry.workspaceDetached = !attachedKeys.has(entry.logicalScopeKey);
    if (entry.workspaceDetached && entry.refCount === 0) {
      disposeSupervisorEntry(entry);
    }
  }
}

function ensureSupervisorSubscription(
  entry: SupervisorRegistryEntry,
  scope: ConversationTelemetryAttachmentScope,
  services: IServiceAccessor,
): void {
  if (entry.subscription) return;
  const telemetryService = createConversationTelemetryService(services.zcodeAgentService);
  const factEvent = telemetryService.onFact({
    workspacePath: scope.workspacePath,
    ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
  });
  entry.subscription = factEvent((fact: ConversationTelemetryInput) => {
    entry.generationRateStore.handleFact(fact);
    entry.supervisor?.handleFact(fact);
  });
}

/**
 * 手机远控没有遥测 supervisor，但需要同一份只读生成速率信号；
 * 信号只含 model.request.status / stream.chunk / model.request.metrics 的无正文子集。
 */
function ensureGenerationRateSignalSubscription(
  entry: SupervisorRegistryEntry,
  scope: ConversationTelemetryAttachmentScope,
  services: IServiceAccessor,
): void {
  if (entry.subscription) return;
  const signalEvent = services.zcodeAgentService.onDynamicGenerationRateSignal?.({
    workspacePath: scope.workspacePath,
    ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
  });
  if (!signalEvent) return;
  entry.subscription = signalEvent((signal) => {
    entry.generationRateStore.handleFact(signal);
  });
}

const ConversationTelemetryAttachmentContext =
  createContext<ConversationTelemetryAttachmentValue | null>(null);

/**
 * 窗口 workspace/service attachment：生命周期高于 pane 和 SessionDataLayer keep-warm。
 * Web/mobile 不创建 supervisor，也不安装 reporter/subscription。
 */
export function ConversationTelemetryWorkspaceAttachment({
  enabled,
  rateSignalEnabled = false,
  foregroundEnabled = true,
  services,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  children,
}: ConversationTelemetryAttachmentScope & {
  enabled: boolean;
  /** 手机远控等无桌面遥测 supervisor 的环境：订阅只读生成速率信号，不产生上报。 */
  rateSignalEnabled?: boolean;
  foregroundEnabled?: boolean;
  services: IServiceAccessor;
  children: ReactNode;
}) {
  const platform = useOptionalPlatform();
  const scope = useMemo<ConversationTelemetryAttachmentScope>(
    () => ({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
    }),
    [remoteSessionId, workspaceIdentity, workspacePath],
  );
  const lease = useMemo(() => {
    const agentService = services.zcodeAgentService as object | null | undefined;
    if (!agentService) return null;
    if (enabled && platform) {
      // Bug 根因：Root 的隔离渲染和远端 service 准备阶段可能尚无 PlatformProvider 或 agent service。
      // telemetry 是旁路能力，不能因依赖未就绪阻断 workspace 主界面；依赖齐备后再按 generation 建 lease。
      return acquireSupervisor(scope, services, platform);
    }
    if (!enabled && rateSignalEnabled) {
      // 手机远控只读生成速率信号，不创建 telemetry supervisor，不安装 reporter。
      return acquireSupervisor(scope, services, null);
    }
    return null;
  }, [enabled, platform, rateSignalEnabled, scope, services]);
  const supervisor = lease?.entry.supervisor ?? null;

  useEffect(() => {
    if (!lease) return undefined;
    if (supervisor) ensureSupervisorSubscription(lease.entry, scope, services);
    else ensureGenerationRateSignalSubscription(lease.entry, scope, services);
    return () => {
      lease.release();
    };
  }, [lease, scope, services, supervisor]);

  const value = useMemo<ConversationTelemetryAttachmentValue | null>(
    () =>
      lease
        ? {
            scope,
            supervisor,
            generationRateStore: lease.entry.generationRateStore,
            foregroundEnabled,
          }
        : null,
    [foregroundEnabled, lease, scope, supervisor],
  );
  return (
    <ConversationTelemetryAttachmentContext.Provider value={value}>
      {children}
    </ConversationTelemetryAttachmentContext.Provider>
  );
}

/** pane 使用自己的 ready service/scope 覆盖 context；Web 根 attachment 为 null 时保持 no-op。 */
export function ConversationTelemetryPaneAttachment({
  services,
  scope,
  children,
}: {
  services: IServiceAccessor;
  scope: ConversationTelemetryAttachmentScope;
  children: ReactNode;
}) {
  const parentAttachment = useContext(ConversationTelemetryAttachmentContext);
  const parentHasSupervisor = parentAttachment?.supervisor != null;
  return (
    <ConversationTelemetryWorkspaceAttachment
      enabled={parentHasSupervisor}
      rateSignalEnabled={parentAttachment !== null && !parentHasSupervisor}
      foregroundEnabled={parentAttachment?.foregroundEnabled ?? false}
      services={services}
      workspacePath={scope.workspacePath}
      workspaceIdentity={scope.workspaceIdentity}
      remoteSessionId={scope.remoteSessionId}
    >
      {children}
    </ConversationTelemetryWorkspaceAttachment>
  );
}

export function useScopedConversationTelemetrySupervisor(
  scope: ConversationTelemetryAttachmentScope,
): ConversationTelemetrySupervisor | null {
  const attachment = useContext(ConversationTelemetryAttachmentContext);
  return attachment && sameScope(attachment.scope, scope) ? attachment.supervisor : null;
}

export function useScopedGenerationRateStore(
  scope: ConversationTelemetryAttachmentScope,
): GenerationRateStore | null {
  const attachment = useContext(ConversationTelemetryAttachmentContext);
  return attachment && sameScope(attachment.scope, scope) ? attachment.generationRateStore : null;
}

export function useScopedConversationTelemetryForegroundEnabled(
  scope: ConversationTelemetryAttachmentScope,
): boolean {
  const attachment = useContext(ConversationTelemetryAttachmentContext);
  return Boolean(attachment && attachment.foregroundEnabled && sameScope(attachment.scope, scope));
}
