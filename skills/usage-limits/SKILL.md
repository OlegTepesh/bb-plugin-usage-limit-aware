---
name: usage-limits
description: Check the coding agents' subscription usage limits (Claude Code, Codex 5-hour and weekly windows) before starting long or expensive work, or when the user asks about remaining limits.
---

# Usage limits

The Usage Limit Aware plugin periodically refreshes the provider usage limits
(the same data as bb's Provider usage card).

- Call the `usage_limits` tool, or run `bb usage-limit-aware` (`--json` for raw data).
- Each window shows percent used and when it resets. Snapshot age is in the header;
  a `WARNING` line means the last refresh failed and the data is stale.
- A window marked `NEAR LIMIT` (the user's warning threshold, shown in the header):
  tell the user before starting large work, or suggest switching to a provider
  with more headroom.
