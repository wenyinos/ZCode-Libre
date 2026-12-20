import { createStore, type StoreApi } from "zustand/vanilla";
import type { ConversationTelemetryInput } from "@zcode/shared/zcode-protocol-v4";
import {
  GenerationRateTracker,
  EMPTY_GENERATION_RATE_SNAPSHOT,
  type GenerationRateSnapshot,
} from "./generationRateTracker.js";

export interface GenerationRateStore extends StoreApi<GenerationRateSnapshot> {
  handleFact(fact: ConversationTelemetryInput): void;
  dispose(): void;
}

/** 当前 workspace 内存态速率 store；由 ConversationTelemetryAttachment 唯一持有并喂 live facts。 */
export function createGenerationRateStore(): GenerationRateStore {
  const store = createStore<GenerationRateSnapshot>(
    () => EMPTY_GENERATION_RATE_SNAPSHOT,
  );
  const tracker = new GenerationRateTracker({
    onChange: (snapshot) => store.setState(snapshot),
  });
  return Object.assign(store, {
    handleFact: (fact: ConversationTelemetryInput) => tracker.handleFact(fact),
    dispose: () => tracker.dispose(),
  });
}
