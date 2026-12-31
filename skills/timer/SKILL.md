---
name: timer
description: Event-sourced timers, reminders, and recurring cron alarms backed by @sullux/event-engine-schedules-plugin and the profile events bus.
---

# Timer Skill

Persistent, event-sourced timers and cron schedules powered by `@sullux/event-engine-schedules-plugin` (`schedule.registered`, `schedule.triggered`, `schedule.completed`, `schedule.missed`, `schedule.paused`, `schedule.resumed`, `schedule.cancelled`).

By default, `timer` emits schedule events directly to the active profile's `events` daemon (`events` runs `@sullux/event-engine-schedules-plugin` and dispatches `timer.follow.requested` / `timer.exec.requested` / custom `--event` triggers with zero separate polling daemon). Use `--db <path>` or `--standalone` for isolated local SQLite mode.

> **CLI Invocation**: Inside `page`, `timer` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `timer` is not found, invoke `node <SKILL_DIR>/scripts/timer.js ...` directly.

## Commands

```bash
# Schedule a one-shot follow-up to an agent via the events bus
timer set --in 30m --follow Alpha --context "Email: work" --msg "Check if reply arrived"

# Schedule a recurring cron check emitting an arbitrary event onto the bus
timer set --cron "0 9 * * 1-5" --event coms.sync.requested --payload '{"account":"work"}' --label "Weekday sync"

# Schedule an interval command with missed-execution skip policy
timer set --every 15m --cmd "echo heartbeat" --if-missed skip

# Inspect & manage schedules
timer list [--all] [--json]
timer pause <id>
timer resume <id> [--in 10m]
timer cancel <id> [--reason "no longer needed"]
timer log [--limit 25] [--json]
```

## Notes

- Ensure `events router start` is running for `--follow` and `--cmd` timer triggers on the profile `events` daemon.
- `--standalone` / `--db <path>` runs `schedules-plugin` locally with `timer watch` / `timer tick`.
