// bb-plugin-usage-limit-aware — gives coding agents the provider usage limits
// (5h / weekly windows) that bb's Provider usage card shows, and can push a
// notification when a window crosses the user's threshold.
//
// Source of truth is the builtin `bb--provider-usage` plugin's `getUsage` RPC.
// A background service refreshes it on a configurable interval; agents read the
// cached snapshot through the `usage_limits` tool or `bb usage-limit-aware`.
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const RPC_TIMEOUT_MS = 45_000;
const USAGE_PLUGIN_ID = "bb--provider-usage";
const PUSH_PLUGIN_ID = "push-notifications";
// KV keys: the user's push rules, and the (rule, window) pairs already pushed
// for, so each crossing notifies once.
const RULES_KEY = "push-rules";
const NOTIFIED_KEY = "notified-windows";
const MAX_RULES = 20;

// Appended to every thread's instructions (when chat warnings are on) so agents
// check limits on their own instead of waiting for the user to ask.
const AGENT_INSTRUCTIONS = [
  "Usage Limit Aware: before starting multi-step or long-running work, call the `usage_limits` tool.",
  "If any window is marked NEAR LIMIT, tell the user before proceeding: which provider and window,",
  "percent used, and when it resets; suggest waiting for the reset or switching to a provider with more headroom.",
].join(" ");

const windowSchema = z.looseObject({
  label: z.string(),
  usedPercent: z.number(),
  resetsAt: z.string().nullable(),
});
const usageSchema = z.looseObject({
  status: z.string(),
  accountEmail: z.string().nullable().optional(),
  planLabel: z.string().nullable().optional(),
  windows: z.array(windowSchema).optional(),
});
const providerSchema = z.looseObject({
  providerId: z.string(),
  displayName: z.string(),
  accountLabel: z.string().nullable(),
  signInHint: z.string().nullable().optional(),
  expiredHint: z.string().nullable().optional(),
  usage: usageSchema.nullable(),
});
const usageResultSchema = z.object({
  machines: z.array(
    z.looseObject({
      id: z.string(),
      displayName: z.string(),
      status: z.string(),
      error: z.string().nullable(),
      providers: z.array(providerSchema),
    }),
  ),
});
const pushResultSchema = z.looseObject({ ok: z.literal(true), channels: z.array(z.string()) });

// A push rule: notify when any window of `providerId` (null = every provider)
// crosses `percent`.
const pushRuleSchema = z
  .object({
    id: z.string().min(1).max(64),
    percent: z.number().int().min(1).max(100),
    providerId: z.string().min(1).max(128).nullable(),
  })
  .strict();
export type PushRule = z.infer<typeof pushRuleSchema>;
const pushRulesSchema = z.array(pushRuleSchema).max(MAX_RULES);
const DEFAULT_RULES: PushRule[] = [{ id: "default", percent: 90, providerId: null }];

export const rpcContract = defineRpcContract({
  "pushRules.get": {
    input: z.null(),
    output: z.object({
      rules: pushRulesSchema,
      providers: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
  },
  "pushRules.set": {
    input: z.object({ rules: pushRulesSchema }).strict(),
    output: z.object({ rules: pushRulesSchema }),
  },
});
type UsageResult = z.infer<typeof usageResultSchema>;
type Provider = z.infer<typeof providerSchema>;

interface Snapshot {
  data: UsageResult | null;
  fetchedAt: number | null;
  lastError: string | null;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    // An abort that already fired never dispatches again; without this check
    // the service would sleep the full interval and miss bb's stop deadline.
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

function formatDuration(ms: number): string {
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60_000);
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  const m = minutes % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function formatProvider(p: Provider, now: number, warnPercent: number): string[] {
  const u = p.usage;
  const header = [p.displayName, u?.accountEmail ?? p.accountLabel, u?.planLabel]
    .filter(Boolean)
    .join(" · ");
  if (u === null) return [`${header}: no data`];
  if (u.status !== "ok") {
    const hint = u.status === "expired" ? p.expiredHint : p.signInHint;
    return [`${header}: ${u.status}${hint ? ` (${hint})` : ""}`];
  }
  const windows = (u.windows ?? []).map((w) => {
    const reset =
      w.resetsAt === null
        ? ""
        : `, resets in ${formatDuration(Date.parse(w.resetsAt) - now)} (${w.resetsAt})`;
    const flag = w.usedPercent >= warnPercent ? " — NEAR LIMIT" : "";
    return `  ${w.label}: ${w.usedPercent}% used${reset}${flag}`;
  });
  return [header, ...windows];
}

function formatSnapshot(s: Snapshot, now: number, warnPercent: number): string {
  if (s.data === null || s.fetchedAt === null) {
    return s.lastError === null
      ? "Usage limits not loaded yet; retry in a few seconds."
      : `Usage limits unavailable: ${s.lastError}`;
  }
  const lines = [
    `Usage limits (updated ${Math.round((now - s.fetchedAt) / 1000)}s ago; NEAR LIMIT at ≥ ${warnPercent}%)`,
  ];
  if (s.lastError !== null) lines.push(`WARNING: last refresh failed: ${s.lastError}`);
  for (const machine of s.data.machines) {
    if (machine.providers.every((p) => p.usage?.status === "not_installed")) continue;
    lines.push("", `## ${machine.displayName}${machine.error ? ` (${machine.error})` : ""}`);
    for (const p of machine.providers) {
      if (p.usage?.status === "not_installed") continue;
      lines.push(...formatProvider(p, now, warnPercent));
    }
  }
  return lines.join("\n");
}

export default async function plugin(bb: BbPluginApi) {
  const snapshot: Snapshot = { data: null, fetchedAt: null, lastError: null };
  const settings = bb.settings.define({
    refreshIntervalSeconds: {
      type: "number",
      label: "Refresh interval (seconds)",
      description: "How often usage limits are polled. Applies from the next poll.",
      experimental_schema: z.number().int().min(5).max(3600),
      default: 30,
    },
    warnThresholdPercent: {
      type: "number",
      label: "Warning threshold (%)",
      description: "Windows at or above this usage are marked NEAR LIMIT.",
      experimental_schema: z.number().min(1).max(100),
      default: 90,
    },
    chatWarnings: {
      type: "boolean",
      label: "Warn in chat",
      description:
        "Agents check limits before multi-step work and warn you in the thread when a window is NEAR LIMIT. Applies to new agent sessions.",
      default: true,
    },
    pushNotifications: {
      type: "boolean",
      label: "Push notifications",
      description: "Master switch for the push thresholds below.",
      default: true,
    },
  });
  // Cached so the synchronous instructions callback can read it.
  let current = await settings.get();
  settings.onChange((next) => {
    current = next;
  });

  function render(): string {
    return formatSnapshot(snapshot, Date.now(), current.warnThresholdPercent);
  }

  async function sendPush(title: string, body: string): Promise<boolean> {
    try {
      const result = await bb.sdk.plugins.callRpc({
        pluginId: PUSH_PLUGIN_ID,
        method: "notifications.send",
        input: { title, body },
        outputSchema: pushResultSchema,
      });
      bb.log.info(`push "${title}" reached: ${result.channels.join(", ") || "no channels"}`);
      return true;
    } catch (error) {
      bb.log.warn(`push failed, retrying next poll: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  async function loadRules(): Promise<PushRule[]> {
    const stored = await bb.storage.kv.get<unknown>(RULES_KEY);
    if (stored === undefined) return DEFAULT_RULES;
    const parsed = pushRulesSchema.safeParse(stored);
    if (!parsed.success) throw new Error(`stored push rules are invalid: ${parsed.error.message}`);
    return parsed.data;
  }

  // Push once per (rule, window) upward crossing; again only after the window
  // drops below that rule. Providers without fresh data keep their marks, so a
  // transient provider error does not re-notify. Key: rule|machine|provider|window.
  async function notifyCrossings(data: UsageResult): Promise<void> {
    if (!current.pushNotifications) return;
    const rules = await loadRules();
    const notified = new Set((await bb.storage.kv.get<string[]>(NOTIFIED_KEY)) ?? []);
    const reported = new Set<string>();
    const above = new Set<string>();
    const now = Date.now();
    for (const machine of data.machines) {
      for (const p of machine.providers) {
        if (p.usage?.status !== "ok") continue;
        reported.add(`${machine.id}|${p.providerId}`);
        for (const rule of rules) {
          if (rule.providerId !== null && rule.providerId !== p.providerId) continue;
          for (const w of p.usage.windows ?? []) {
            if (w.usedPercent < rule.percent) continue;
            const key = `${rule.id}|${machine.id}|${p.providerId}|${w.label}`;
            if (!notified.has(key)) {
              const reset = w.resetsAt === null ? "" : ` · resets in ${formatDuration(Date.parse(w.resetsAt) - now)}`;
              const sent = await sendPush(
                `${p.displayName}: ${w.label} at ${w.usedPercent}%`,
                `${machine.displayName}${reset} · crossed ${rule.percent}%`,
              );
              if (!sent) continue;
            }
            above.add(key);
          }
        }
      }
    }
    const ruleIds = new Set(rules.map((r) => r.id));
    const unreported = [...notified].filter((key) => {
      const [ruleId, machineId, providerId] = key.split("|");
      return ruleIds.has(ruleId) && !reported.has(`${machineId}|${providerId}`);
    });
    await bb.storage.kv.set(NOTIFIED_KEY, [...above, ...unreported]);
  }

  // bb's usage-capable providers, for the push-rule provider picker; rules that
  // name a provider bb no longer lists keep it as an option.
  async function providerOptions(rules: PushRule[]): Promise<{ id: string; label: string }[]> {
    const options = new Map<string, string>();
    for (const p of await bb.sdk.providers.list({ capability: "usage" })) options.set(p.id, p.displayName);
    for (const rule of rules) {
      if (rule.providerId !== null && !options.has(rule.providerId)) options.set(rule.providerId, rule.providerId);
    }
    return [...options].map(([id, label]) => ({ id, label }));
  }

  bb.rpc.register(rpcContract, {
    async "pushRules.get"() {
      const rules = await loadRules();
      return { rules, providers: await providerOptions(rules) };
    },
    async "pushRules.set"({ rules }) {
      await bb.storage.kv.set(RULES_KEY, rules);
      return { rules };
    },
  });

  async function refresh(signal: AbortSignal): Promise<void> {
    try {
      const providers = await bb.sdk.providers.list({ capability: "usage" });
      const data = await bb.sdk.plugins.callRpc({
        pluginId: USAGE_PLUGIN_ID,
        method: "getUsage",
        input: {
          force: true,
          machineIds: null,
          providerIds: providers.map((p) => p.id),
          maxAgeMs: 0,
        },
        outputSchema: usageResultSchema,
        signal: AbortSignal.any([signal, AbortSignal.timeout(RPC_TIMEOUT_MS)]),
      });
      snapshot.data = data;
      snapshot.fetchedAt = Date.now();
      snapshot.lastError = null;
    } catch (error) {
      if (signal.aborted) return;
      snapshot.lastError = error instanceof Error ? error.message : String(error);
      bb.log.warn(`usage refresh failed: ${snapshot.lastError}`);
      return;
    }
    try {
      await notifyCrossings(snapshot.data);
    } catch (error) {
      bb.log.warn(`threshold notification failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  bb.background.service("refresh-usage", {
    async start(signal) {
      while (!signal.aborted) {
        await refresh(signal);
        await sleep(current.refreshIntervalSeconds * 1000, signal);
      }
    },
  });

  bb.agents.contributeInstructions(() => (current.chatWarnings ? AGENT_INSTRUCTIONS : null));

  bb.agents.registerTool({
    name: "usage_limits",
    description:
      "Current subscription usage limits of the coding agents (Claude Code, Codex, ...): " +
      "percent used of the 5-hour and weekly windows and when each resets. Windows past the " +
      "user's warning threshold are marked NEAR LIMIT.",
    presentation: {
      label: { pending: "Checking usage limits", completed: "Checked usage limits" },
    },
    parameters: z.object({}),
    async execute() {
      return render();
    },
  });

  bb.cli.register({
    name: "usage-limit-aware",
    summary: "Show coding agents' current usage limits (5h / weekly)",
    commands: [
      {
        name: "show",
        summary: "Print current usage limits (default command)",
        usage: "bb usage-limit-aware [--json]",
      },
    ],
    async run(argv) {
      const unknown = argv.filter((a) => a !== "--json" && a !== "show");
      if (unknown.length > 0) {
        return { exitCode: 1, stderr: "Usage: bb usage-limit-aware [--json]" };
      }
      if (argv.includes("--json")) {
        return { exitCode: 0, stdout: JSON.stringify(snapshot) };
      }
      return { exitCode: 0, stdout: render() };
    },
  });
}
