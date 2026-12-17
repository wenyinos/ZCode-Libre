import { useEffect, useState } from "react";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { TECHNICAL_INPUT_ATTRIBUTES } from "@/lib/technicalInputAttributes.js";

/** 与 provider schema 的 opencode-go-pool accounts 对齐的本地形状。 */
export interface OpencodeGoPoolAccountDraft {
  id: string;
  name: string;
  apiKey?: string | null;
  enabled?: boolean | null;
}

const MAX_ACCOUNTS = 20;

function createAccountId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID().replaceAll("-", "").slice(0, 32);
  }
  return `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * OpenCode Go 增强渠道的账号池编辑器。
 *
 * 账号按顺序轮询调度；enabled=false 的账号保留配置但不参与请求。
 * 保存走 Provider 的通用 onSave 链路（personal overlay 稀疏写入）。
 */
export function OpencodeGoPoolAccountsEditor({
  accounts,
  readOnly,
  onChange,
}: {
  accounts: readonly OpencodeGoPoolAccountDraft[];
  readOnly?: boolean;
  onChange: (accounts: OpencodeGoPoolAccountDraft[]) => void;
}) {
  const { intl } = useZCodeIntl();
  const [draft, setDraft] = useState<OpencodeGoPoolAccountDraft[]>([
    ...accounts,
  ]);
  const [dirty, setDirty] = useState(false);

  // 外部保存成功后的权威值刷新本地草稿；有未保存编辑时不覆盖用户输入。
  useEffect(() => {
    if (!dirty) setDraft([...accounts]);
  }, [accounts, dirty]);

  const update = (next: OpencodeGoPoolAccountDraft[]) => {
    setDraft(next);
    setDirty(true);
  };

  const commit = () => {
    const cleaned = draft
      .map((account) => ({ ...account, name: account.name.trim() }))
      .filter((account) => account.name.length > 0);
    onChange(cleaned);
    setDirty(false);
  };

  return (
    <div className="space-y-2" data-testid="opencode-go-pool-accounts">
      <div className="flex items-center justify-between">
        <label className="block text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.accounts",
          })}
        </label>
        <span className="text-ui-xs text-muted-foreground">
          {intl.formatMessage(
            { id: "settings.modelProvider.opencodeGoPool.accountCount" },
            { count: draft.length, max: MAX_ACCOUNTS },
          )}
        </span>
      </div>
      {draft.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.empty",
          })}
        </p>
      ) : null}
      <div className="space-y-2">
        {draft.map((account, index) => (
          <div
            key={account.id}
            className="flex items-center gap-2 rounded-md border border-border/60 p-2"
          >
            <Input
              {...TECHNICAL_INPUT_ATTRIBUTES}
              size="lg"
              className="h-8 w-32 shrink-0"
              placeholder={intl.formatMessage({
                id: "settings.modelProvider.opencodeGoPool.accountName",
              })}
              value={account.name}
              readOnly={readOnly}
              disabled={readOnly}
              onChange={(event) => {
                const next = [...draft];
                next[index] = { ...account, name: event.target.value };
                update(next);
              }}
            />
            <Input
              {...TECHNICAL_INPUT_ATTRIBUTES}
              type="password"
              size="lg"
              className="h-8 flex-1"
              placeholder={intl.formatMessage({
                id: "settings.modelProvider.opencodeGoPool.accountKey",
              })}
              value={account.apiKey ?? ""}
              readOnly={readOnly}
              disabled={readOnly}
              onChange={(event) => {
                const next = [...draft];
                next[index] = { ...account, apiKey: event.target.value };
                update(next);
              }}
            />
            <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
              <Switch
                checked={account.enabled !== false}
                disabled={readOnly}
                aria-label={intl.formatMessage({
                  id: "settings.modelProvider.opencodeGoPool.enabled",
                })}
                onCheckedChange={(checked) => {
                  const next = [...draft];
                  next[index] = { ...account, enabled: checked };
                  update(next);
                }}
              />
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={readOnly}
              aria-label={intl.formatMessage({
                id: "settings.modelProvider.opencodeGoPool.removeAccount",
              })}
              onClick={() =>
                update(draft.filter((row) => row.id !== account.id))
              }
            >
              <Trash2Icon className="size-4" />
            </Button>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={readOnly || draft.length >= MAX_ACCOUNTS}
          onClick={() =>
            update([
              ...draft,
              {
                id: createAccountId(),
                name: `${intl.formatMessage({ id: "settings.modelProvider.opencodeGoPool.defaultName" })} ${draft.length + 1}`,
                apiKey: "",
                enabled: true,
              },
            ])
          }
        >
          <PlusIcon className="size-4" />
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.addAccount",
          })}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={readOnly || !dirty}
          onClick={commit}
        >
          {intl.formatMessage({ id: "common.save" })}
        </Button>
      </div>
      <p className="text-ui-xs text-muted-foreground">
        {intl.formatMessage({
          id: "settings.modelProvider.opencodeGoPool.hint",
        })}
      </p>
    </div>
  );
}
