import { RefreshCwIcon } from "lucide-react";
import type {
  OpencodeGoCatalogModel,
  ModelVisibilityState,
} from "@zcode/services";
import { isCatalogModelVisible } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useOpencodeGoCatalog } from "@/hooks/useOpencodeGoCatalog.js";

function formatContextWindow(value: number | undefined): string | undefined {
  if (value === undefined || value <= 0) return undefined;
  if (value >= 1_000_000) {
    const millions = value / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}K`;
  return String(value);
}

function formatPrice(model: OpencodeGoCatalogModel): string | undefined {
  if (model.free) return undefined;
  if (!model.price) return undefined;
  return `$${model.price.input}/$${model.price.output} · M`;
}

/**
 * OpenCode Go 增强渠道的模型目录区块。
 *
 * 展示目录（名称、上下文、价格/免费）、刷新、在选择器中显示/隐藏与"添加到模型列表"。
 * 目录数据来自桌面本机服务；Web 端服务不可用时仅显示错误，不影响其他区块。
 */
export function OpencodeGoCatalogSection({
  providerId,
  addedModelIds,
  visibilityState,
  readOnly,
  onAddModel,
  onVisibilityChange,
}: {
  providerId: string;
  addedModelIds: ReadonlySet<string>;
  visibilityState: ModelVisibilityState;
  readOnly?: boolean;
  onAddModel: (model: OpencodeGoCatalogModel) => void;
  onVisibilityChange: (modelId: string, visible: boolean) => void;
}) {
  const { intl } = useZCodeIntl();
  const { snapshot, loading, error, refresh } = useOpencodeGoCatalog(
    providerId,
    true,
  );

  return (
    <div className="space-y-2" data-testid="opencode-go-pool-catalog">
      <div className="flex items-center justify-between gap-2">
        <label className="block text-ui-base text-foreground-subtle">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.catalog",
          })}
        </label>
        <div className="flex items-center gap-2">
          {snapshot ? (
            <span className="text-ui-xs text-muted-foreground">
              {snapshot.live
                ? intl.formatMessage(
                    {
                      id: "settings.modelProvider.opencodeGoPool.catalogUpdated",
                    },
                    { time: new Date(snapshot.fetchedAt).toLocaleTimeString() },
                  )
                : intl.formatMessage({
                    id: "settings.modelProvider.opencodeGoPool.catalogStale",
                  })}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={readOnly === true || loading}
            onClick={() => void refresh(true)}
          >
            <RefreshCwIcon
              className={loading ? "size-4 animate-spin" : "size-4"}
            />
            {intl.formatMessage({
              id: "settings.modelProvider.opencodeGoPool.catalogRefresh",
            })}
          </Button>
        </div>
      </div>
      {error ? (
        <p className="text-ui-sm text-destructive">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.catalogError",
          })}
          ：{error}
        </p>
      ) : null}
      {!error && snapshot && snapshot.models.length === 0 ? (
        <p className="text-ui-sm text-muted-foreground">
          {intl.formatMessage({
            id: "settings.modelProvider.opencodeGoPool.catalogEmpty",
          })}
        </p>
      ) : null}
      {snapshot && snapshot.models.length > 0 ? (
        <div className="max-h-72 space-y-1 overflow-y-auto rounded-md border border-border/60 p-2">
          {snapshot.models.map((model) => {
            const added = addedModelIds.has(model.id);
            const visible = isCatalogModelVisible(model, visibilityState);
            return (
              <div
                key={model.id}
                className="flex items-center gap-2 rounded-sm px-1 py-1 hover:bg-hover"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-ui-sm text-foreground">
                      {model.name ?? model.id}
                    </span>
                    {model.free ? (
                      <span className="rounded bg-success/10 px-1 text-ui-xs text-success">
                        {intl.formatMessage({
                          id: "settings.modelProvider.opencodeGoPool.catalogFree",
                        })}
                      </span>
                    ) : null}
                    {model.deprecated ? (
                      <span className="rounded bg-warning/10 px-1 text-ui-xs text-warning">
                        {intl.formatMessage({
                          id: "settings.modelProvider.opencodeGoPool.catalogDeprecated",
                        })}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
                    <span className="truncate">{model.id}</span>
                    {formatContextWindow(model.contextWindow) ? (
                      <span>{formatContextWindow(model.contextWindow)}</span>
                    ) : null}
                    {formatPrice(model) ? (
                      <span>{formatPrice(model)}</span>
                    ) : null}
                  </div>
                </div>
                <Switch
                  checked={visible}
                  disabled={readOnly}
                  aria-label={intl.formatMessage({
                    id: "settings.modelProvider.opencodeGoPool.catalogVisibility",
                  })}
                  onCheckedChange={(checked) =>
                    onVisibilityChange(model.id, checked)
                  }
                />
                {added ? (
                  <span className="text-ui-xs text-muted-foreground">
                    {intl.formatMessage({
                      id: "settings.modelProvider.opencodeGoPool.catalogAdded",
                    })}
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={readOnly}
                    onClick={() => onAddModel(model)}
                  >
                    {intl.formatMessage({
                      id: "settings.modelProvider.opencodeGoPool.catalogAdd",
                    })}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
