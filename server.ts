// bb-plugin-usage-limit-aware — gives coding agents the provider usage limits
// (5h / weekly windows) that bb's Provider usage card shows.
//
// Source of truth is the builtin `bb--provider-usage` plugin's `getUsage` RPC.
// A background service refreshes it on a configurable interval; agents read the
// cached snapshot through the `usage_limits` tool or `bb usage-limit-aware`.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const RPC_TIMEOUT_MS = 45_000;
const USAGE_PLUGIN_ID = "bb--provider-usage";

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
      description: "Windows at or above this usage are marked NEAR LIMIT; agents warn the user before large work.",
      experimental_schema: z.number().min(1).max(100),
      default: 90,
    },
  });

  async function render(): Promise<string> {
    const { warnThresholdPercent } = await settings.get();
    return formatSnapshot(snapshot, Date.now(), warnThresholdPercent);
  }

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
    }
  }

  bb.background.service("refresh-usage", {
    async start(signal) {
      while (!signal.aborted) {
        await refresh(signal);
        const { refreshIntervalSeconds } = await settings.get();
        await sleep(refreshIntervalSeconds * 1000, signal);
      }
    },
  });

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
      return { exitCode: 0, stdout: await render() };
    },
  });
}
