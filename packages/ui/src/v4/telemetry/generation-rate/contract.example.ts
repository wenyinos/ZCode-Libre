import { createGenerationRateStore } from "./contract.js";

/** 仅内存态的当前会话生成速率 store；消费方按 sessionId/turnKey 读取。 */
export function createGenerationRateForTest() {
  return createGenerationRateStore();
}
