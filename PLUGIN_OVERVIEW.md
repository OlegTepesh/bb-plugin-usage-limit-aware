## What you get

- **Agents that know their limits.** Every agent gets a `usage_limits` tool: percent used of each provider's 5-hour and weekly windows, and when each window resets. Before multi-step work, agents call it on their own and tell you in the thread when a window is marked NEAR LIMIT, so you can wait for the reset or switch provider.
- **Push thresholds.** On the plugin page, add as many rules as you need with **+ Add threshold**: a provider (or *Any provider*) and a percent. Each rule sends one push notification when a window crosses it, and again only after that window drops below. You start with one rule: any provider at 90%.
- **Command line.** `bb usage-limit-aware` prints the same snapshot; `--json` gives the raw data.

## Settings

- **Refresh interval** — how often limits are polled, 30 seconds by default.
- **Warning threshold** — windows at or above it are marked NEAR LIMIT, 90% by default.
- **Warn in chat** — turn it off to keep only push notifications; it applies to new agent sessions.
- **Push notifications** — the master switch for your push thresholds.

## How it works

A background service reads the usage data bb already collects for its Provider usage card and caches it. Agents, the CLI and the push rules all read that cache. No external service, account or API key.

## Requirements

- Providers whose usage bb reports, such as Claude Code and Codex.
- Pushes go through bb's built-in Push notifications plugin, which delivers to connected web and desktop clients and to registered mobile devices.
