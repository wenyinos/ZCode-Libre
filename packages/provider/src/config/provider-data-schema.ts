import { z } from "zod";
import { sparseShape } from "@zcode/shared/config-schema";

export const providerApiTypeDataSchema = z.enum([
  "anthropic-messages",
  "openai-chat-completions",
  "openai-responses",
  // 2026-12-01 新增 Google 原生协议，见 apps/zcode-cli/docs/design/v2/model/google-gemini-protocols.md
  "google-interactions",
  "google-generative-ai",
]);
export const providerGroupDataSchema = z.enum([
  "standard-personal",
  "zai-family",
  "bigmodel-family",
]);
export const zhipuAccountModeDataSchema = z.enum([
  "start-plan",
  "individual-coding-plan",
  "team-coding-plan",
  "off-peak",
  // 加速卡访问类别；与 zcodeProviderAccountAccessSchema.mode 同值，改动需同步两处。
  "highspeed",
]);
export const providerVisibilityDataSchema = z.enum(["visible", "hidden"]);
export const providerLogoDataSchema = z
  .object({ type: z.literal("builtin"), key: z.string().min(1) })
  .strict();

const nonBlankRequiredString = z.string().refine((value) => value.trim().length > 0, {
  message: "必填配置不能为空",
  params: { configIssueCode: "required-field-missing" },
});

export const apiKeyAccessDataSchema = z
  .object({
    type: z.enum(["api-key", "zhipu-coding-plan-api-key"]),
    apiKey: z.string().nullable().optional(),
    apiKeyManagementUrl: z.string().url().nullable().optional(),
  })
  .strict();

/**
 * OpenCode Go 增强渠道（opencode-go-pool）的账号池条目。
 * 与参考项目 dsh-opencode-go 的 GoAccount 对齐：id 为稳定标识，name 仅展示；
 * enabled=false 的账号不参与调度但保留配置。apiKey 明文与既有 api-key 渠道一致。
 */
export const opencodeGoPoolAccountDataSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(80),
    apiKey: z.string().nullable().optional(),
    enabled: z.boolean().nullable().optional(),
  })
  .strict();

const opencodeGoProxyUrlSchema = z
  .string()
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "socks5:";
      } catch {
        return false;
      }
    },
    { message: "代理地址必须是 http/https/socks5 URL" },
  )
  .nullable()
  .optional();

/**
 * OpenCode Go 增强渠道的 access 配置。仅凭 type 判别，与其他 access 变体互斥；
 * 普通 api-key 渠道行为不变。knownModelIds/deferredModelIds 为目录可见性状态机内部字段。
 */
export const opencodeGoPoolAccessDataSchema = z
  .object({
    type: z.literal("opencode-go-pool"),
    accounts: z.array(opencodeGoPoolAccountDataSchema).max(20).readonly().nullable().optional(),
    proxyUrl: opencodeGoProxyUrlSchema,
    /** 目录缓存时长（分钟，1–10080）；缺省 60。手动刷新始终立即更新。 */
    catalogRefreshMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
    autoEnableNewModels: z.boolean().nullable().optional(),
    modelVisibility: z.record(z.string(), z.boolean()).readonly().nullable().optional(),
    knownModelIds: z.array(z.string().min(1)).readonly().nullable().optional(),
    deferredModelIds: z.array(z.string().min(1)).readonly().nullable().optional(),
  })
  .strict();
export const completeOpencodeGoPoolAccessDataSchema = opencodeGoPoolAccessDataSchema.extend({
  accounts: z
    .array(
      opencodeGoPoolAccountDataSchema.extend({
        apiKey: nonBlankRequiredString,
        enabled: z.boolean().nullable().optional(),
      }),
    )
    .min(1)
    .max(20)
    .readonly(),
});
export const completeApiKeyAccessDataSchema = apiKeyAccessDataSchema.extend({
  apiKey: nonBlankRequiredString,
});

export const completeZhipuAccountAccessDataSchema = z
  .object({
    type: z.literal("zhipu-account"),
    accountType: z.enum(["zai", "bigmodel"]),
    mode: zhipuAccountModeDataSchema,
    entitled: z.boolean(),
  })
  .strict();
export const zhipuAccountAccessDataSchema = z
  .object({
    ...sparseShape(completeZhipuAccountAccessDataSchema.shape),
    type: completeZhipuAccountAccessDataSchema.shape.type,
  })
  .strict();
export const providerAccessDataSchema = z.discriminatedUnion("type", [
  apiKeyAccessDataSchema,
  zhipuAccountAccessDataSchema,
  opencodeGoPoolAccessDataSchema,
]);
export const completeProviderAccessDataSchema = z.discriminatedUnion("type", [
  completeApiKeyAccessDataSchema,
  completeZhipuAccountAccessDataSchema,
  completeOpencodeGoPoolAccessDataSchema,
]);

export const completeProviderApiDataSchema = z
  .object({
    type: providerApiTypeDataSchema,
    baseUrl: nonBlankRequiredString.pipe(z.string().url()),
    headers: z.record(z.string(), z.string()).readonly().nullable().optional(),
  })
  .strict();
export const providerApiDataSchema = z
  .object({
    ...sparseShape(completeProviderApiDataSchema.shape),
    baseUrl: z.string().url().nullable().optional(),
  })
  .strict();
// Personal 允许暂存编辑中的 endpoint；完整 schema 仍拒绝，且只影响该 Provider 的准入。
export const personalProviderApiDataSchema = providerApiDataSchema.extend({
  baseUrl: z.string().nullable().optional(),
});

const modelIdsDataSchema = z.array(z.string().min(1)).readonly().nullable().optional();
export const providerConfigDataSchema = z
  .object({
    group: providerGroupDataSchema.nullable().optional(),
    logo: providerLogoDataSchema.nullable().optional(),
    access: providerAccessDataSchema.nullable().optional(),
    api: providerApiDataSchema.nullable().optional(),
    builtinModelIds: modelIdsDataSchema,
    personalModelIds: modelIdsDataSchema,
    modelOrder: modelIdsDataSchema,
    visibility: providerVisibilityDataSchema.nullable().optional(),
  })
  .strict();
export const completeProviderConfigDataSchema = providerConfigDataSchema.extend({
  group: providerGroupDataSchema,
  access: completeProviderAccessDataSchema,
  api: completeProviderApiDataSchema,
});

export const providerTemplateNameMapDataSchema = z
  .object({
    "zh-CN": z.string().min(1).optional(),
    "en-US": z.string().min(1).optional(),
  })
  .strict();
export const providerTemplateDataSchema = z
  .object({
    templateId: z.string().min(1),
    templateNameMap: providerTemplateNameMapDataSchema,
    config: providerConfigDataSchema,
  })
  .strict();
