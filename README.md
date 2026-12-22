# Usage Limit Aware

Let agents check their usage limits and warn you before long work hits a cap.
A quality-of-life plugin: the agent in every thread gets live access to each provider's 5-hour and weekly usage percentages, and you can get a push notification when a window crosses one of your thresholds.

The data is the same as bb's Provider usage card.

- Background service polls the builtin `bb--provider-usage` plugin's `getUsage`
  RPC (`force: true`) and caches the snapshot.
- Agent tool `usage_limits` and CLI `bb usage-limit-aware [--json]` return the cached snapshot.
- Every thread's agent instructions tell agents to call `usage_limits` before
  multi-step work and to warn you when a window is `NEAR LIMIT` — no need to ask.
- Push thresholds (plugin page → **Push thresholds**): a list of rules, each a
  provider (or *Any provider*) and a percent. Add as many as you need with **+ Add threshold**.
  Each rule pushes once when a window crosses it (web, desktop, mobile via bb's
  `push-notifications` plugin), and again only after the window drops below.
  Default: one rule, any provider at 90%.
- Settings (`bb plugin config usage-limit-aware set <key> <value>`, or the plugin page):
  - `refreshIntervalSeconds` — poll interval, default 30 (5–3600); applies from the next poll.
  - `warnThresholdPercent` — windows at or above it are marked `NEAR LIMIT`, default 90 (1–100).
  - `chatWarnings` — agents check limits and warn you in the thread, default on; applies to new agent sessions.
  - `pushNotifications` — master switch for the push thresholds, default on.

## Install

```
bb plugin install git:https://github.com/OlegTepesh/bb-plugin-usage-limit-aware.git@^2.0.0
bb usage-limit-aware
```

From a local checkout: `bb plugin install .`

## Upgrading from 1.x

- The `pushThresholdPercent` setting is replaced by the push-threshold list; you start with one rule at 90%.
- The `usage-limits` skill is removed; the always-on agent instruction replaces it.

## License

MIT
