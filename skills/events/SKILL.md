---
name: events
description: Profile-scoped event bus daemon, SSE subscription router, inter-agent coms messaging, and schedules/email/coms plugin host.
---

# Events Skill

Profile-scoped `@sullux/event-engine-daemon` + `@sullux/event-engine-api-plugin` (UDS + optional TCP/Bearer SSE) hosting:

- `@sullux/event-engine-schedules-plugin` (persistent cron, interval, and one-shot `schedule.*` triggers)
- `@sullux/event-engine-communications-plugin` (`coms.channel`, `coms.conversation`, `coms.interaction`, `coms.draft`, FTS5)
- Optional `@sullux/event-engine-email-plugin` and custom plugins declared in `events/config.yaml`.

> **CLI Invocation**: Inside `page`, `events` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `events` is not found, invoke `node <SKILL_DIR>/scripts/events.js ...` directly.

## Commands

```bash
# Profile daemon lifecycle (auto-started on local UDS emit/query/subscribe)
events daemon start [--host 127.0.0.1 --port 7420 --token <secret>]
events daemon status [--json]
events daemon stop

# Publish & query events
events emit <type[@version]> --payload '{"key":"val"}'
events emit <type> --data key=val --dedup <id>
events query [--type "email.*"] [--where account=work] [--limit 50]

# Inter-agent messaging over coms.interaction.emitted (type: "agent")
events msg --to researcher --from assistant "Please review PR #42"
events inbox enable researcher
events inbox status researcher
events hooks add --for-agent researcher --context "Agent Inbox"

# Live SSE subscriptions & persistent hooks router (defaults to from=now)
events subscribe --type "email.allowed" --follow Aria --context "Email: {{account}}"
events hooks add --id inbox --type email.allowed --follow Aria --context "Email: {{account}}"
events hooks add --id email-mem --type email.allowed --exec "memory record ..."
events router start
```
