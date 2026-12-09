---
name: timer
description: Event-sourced SQLite timers, delayed wakeups, and cron alarms for Pi agents. Use whenever the user asks to be reminded later, schedule a follow-up check, pause/cancel a scheduled task, or defer work cleanly without sleeping inside a shell.
---

# Timer: Event-Sourced Timers & Alarms

Schedule one-shot delays, exact timestamps, fixed intervals, or 5-field cron alarms backed by `@sullux/event-engine` SQLite (`$PAGE_AGENT_HOME/timers/timers.db` by default, or `~/.config/page/timers.db`).

When at least one active timer exists, an on-demand watcher sleeps precisely until the next deadline (re-arming immediately if an earlier timer is added) and exits cleanly as soon as the queue is empty—leaving zero idle daemon running.

## Invocation

Resolve the absolute path to this skill directory (`TIMER_SKILL_DIR`) and run:

```bash
TIMER="node <TIMER_SKILL_DIR>/scripts/timer.js"
```

## Common Commands

### Schedule a deferred wakeup for yourself (`page follow`)

```bash
$TIMER set --in 15m --follow "$PAGE_AGENT" --label "CI check" --msg "Check if PR #42 CI checks passed"
$TIMER set --at "2026-12-01T09:00:00Z" --follow "$PAGE_AGENT" --context "Email: work" --msg "Review morning inbox"
```

### Schedule an arbitrary command or recurring cron

```bash
$TIMER set --in 30s --cmd "echo due"
$TIMER set --every 1h --if-missed skip --cmd "my-sync-script"
$TIMER set --cron "0 9 * * 1-5" --follow "$PAGE_AGENT" --msg "Weekday standup prep"
```

### Inspect, pause, resume, or cancel

```bash
$TIMER list
$TIMER list --all --json
$TIMER pause <id>
$TIMER resume <id> --in 5m
$TIMER cancel <id> --reason "no longer needed"
$TIMER log --limit 20
```

## Notes

- **Idempotency**: Every timer occurrence is deduplicated (`fire:<id>#<occurrenceAt>`), so restarts or missed-wakeup recovery never double-fire the same occurrence.
- **No `sleep` hacks**: Prefer `$TIMER set` over background `sleep && ...` commands so reminders survive shell exits and stay inspectable and cancellable.
