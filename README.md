# Usage Limit Aware

Let agents check their usage limits and warn you before long work hits a cap.

Headless BB plugin: gives coding agents the current provider usage limits
(5h / weekly windows — the data of bb's Provider usage card).

- Background service polls the builtin `bb--provider-usage` plugin's `getUsage`
  RPC (`force: true`) and caches the snapshot.
- Agent tool `usage_limits` and CLI `bb usage-limit-aware [--json]` return the cached snapshot.
- `skills/usage-limits` tells agents when to check.
- Settings (`bb plugin config usage-limit-aware set <key> <value>`, or the plugin page):
  - `refreshIntervalSeconds` — poll interval, default 30 (5–3600); applies from the next poll.
  - `warnThresholdPercent` — windows at or above it are marked `NEAR LIMIT`, default 90 (1–100).

## Install

```
bb plugin install git:https://github.com/OlegTepesh/bb-plugin-usage-limit-aware.git@^1.0.0
bb usage-limit-aware
```

From a local checkout: `bb plugin install .`

## License

MIT
