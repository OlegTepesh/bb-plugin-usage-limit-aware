// bb-plugin-usage-limit-aware — settings UI: the push-threshold rule list.
//
// Compiled by `bb plugin build` into dist/app.js + dist/app.css. React and
// @get-bb/plugin-sdk/app come from the BB app at load time (never bundled).
// components/ui/ is vendored source from the BB registry (`npx shadcn add @bb/<name>`).
import { useCallback, useEffect, useState } from "react";
import type { KeyboardEvent } from "react";
import { toast } from "sonner";
import { definePluginApp, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import type { PushRule, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const ANY_PROVIDER = "__any__";
const MAX_RULES = 20;
const NEW_RULE_PERCENT = 90;

interface ProviderOption {
  id: string;
  label: string;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Rules from the server; every change is saved at once and rolled back on failure. */
function usePushRules() {
  const rpc = useRpc<typeof rpcContract>();
  const [rules, setRules] = useState<PushRule[] | null>(null);
  const [providers, setProviders] = useState<ProviderOption[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(() => {
    rpc.call("pushRules.get").then(
      (result) => {
        setRules(result.rules);
        setProviders(result.providers);
        setLoadError(null);
      },
      (cause) => setLoadError(errorMessage(cause)),
    );
  }, [rpc]);
  useEffect(load, [load]);

  const save = useCallback(
    (next: PushRule[]) => {
      const previous = rules;
      setRules(next);
      rpc.call("pushRules.set", { rules: next }).then(
        (result) => setRules(result.rules),
        (cause) => {
          setRules(previous);
          toast.error(`Could not save push thresholds: ${errorMessage(cause)}`);
        },
      );
    },
    [rpc, rules],
  );

  return { rules, providers, loadError, save };
}

function PercentInput({ value, onCommit }: { value: number; onCommit: (percent: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number(draft);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100) {
      if (parsed !== value) onCommit(parsed);
      return;
    }
    setDraft(String(value));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
  };

  return (
    <div className="relative w-20 shrink-0">
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        max={100}
        step={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        aria-label="Threshold percent"
        className="h-7 pr-6 text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-muted-foreground">
        %
      </span>
    </div>
  );
}

function RuleRow({
  rule,
  providers,
  onChange,
  onRemove,
}: {
  rule: PushRule;
  providers: ProviderOption[];
  onChange: (rule: PushRule) => void;
  onRemove: () => void;
}) {
  return (
    <li className="flex items-center gap-2 py-1">
      <Select
        value={rule.providerId ?? ANY_PROVIDER}
        onValueChange={(value) => onChange({ ...rule, providerId: value === ANY_PROVIDER ? null : value })}
      >
        <SelectTrigger aria-label="Provider" className="h-7 min-w-0 flex-1 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY_PROVIDER}>Any provider</SelectItem>
          {providers.map((provider) => (
            <SelectItem key={provider.id} value={provider.id}>
              {provider.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <PercentInput value={rule.percent} onCommit={(percent) => onChange({ ...rule, percent })} />
      <Button
        variant="ghost"
        size="icon"
        className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
        aria-label="Remove threshold"
        onClick={onRemove}
      >
        <Icon name="Trash2" className="size-4" />
      </Button>
    </li>
  );
}

function PushThresholdsSection() {
  const { rules, providers, loadError, save } = usePushRules();
  const { values } = useSettings();
  const pushEnabled = values?.pushNotifications !== false;

  if (loadError !== null) {
    return <p className="text-sm text-destructive">Could not load push thresholds: {loadError}</p>;
  }
  if (rules === null) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  const update = (index: number, rule: PushRule) => save(rules.map((r, i) => (i === index ? rule : r)));
  const remove = (index: number) => save(rules.filter((_, i) => i !== index));
  const add = () =>
    save([...rules, { id: crypto.randomUUID(), percent: NEW_RULE_PERCENT, providerId: null }]);

  return (
    <div className="flex flex-col gap-2">
      {!pushEnabled && (
        <p className="text-sm text-muted-foreground">Push notifications are off — turn them on above to use these thresholds.</p>
      )}
      <div className={cn("rounded-lg border border-border bg-card px-4 py-3", !pushEnabled && "opacity-60")}>
        {rules.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            No thresholds — you get no push notifications.
          </p>
        ) : (
          <ul className="flex flex-col">
            {rules.map((rule, index) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                providers={providers}
                onChange={(next) => update(index, next)}
                onRemove={() => remove(index)}
              />
            ))}
          </ul>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2 mt-1 h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={add}
          disabled={rules.length >= MAX_RULES}
        >
          <Icon name="Plus" className="size-4" />
          Add threshold
        </Button>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "push-thresholds",
    title: "Push thresholds",
    description: "Get one push each time a provider's 5-hour or weekly window crosses a threshold.",
    component: PushThresholdsSection,
  });
});
