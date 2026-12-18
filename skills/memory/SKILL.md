---
name: memory
description: Event-sourced SQLite + FTS5 long-term memory for Pi agents. Use to store, search (snippet-first with recency/usefulness scoring), navigate temporally, update, and forget durable facts, decisions, pitfalls, preferences, and episodes across compactions and context switches.
---

# Memory: Event-Sourced Long-Term Agent Memory

Store, search, navigate, update, and forget durable knowledge in `$PAGE_AGENT_HOME/memory/memory.db` (backed by `@sullux/event-engine` + SQLite FTS5).

## Invocation

Resolve the absolute path to this skill directory (`MEMORY_SKILL_DIR`) and run:

```bash
MEM="node <MEMORY_SKILL_DIR>/scripts/memory.js"
```

## Common Commands

### Record facts, preferences, decisions, or pitfalls

```bash
$MEM record "Charles prefers Prettier with no semicolons and 80-char width" --key style.prettier --kind preference --tags style,prettier
$MEM record "pitcairn-portal deploys via ./deploy.sh" --context "GitHub: Sullux/pitcairn-portal" --kind fact --tags deploy
```

- Using `--key <k>` makes the memory upsertable: recording again with the same `--key` supersedes the previous value cleanly while keeping full history in the event ledger.

### Snippet-first search & progressive retrieval

```bash
$MEM search "prettier"
$MEM search "deploy" --context "GitHub: Sullux/pitcairn-portal" --min-score 0.25
$MEM get style.prettier
$MEM get long-note --lines 20..50 --touch
```

- `search` ranks results by **FTS5 BM25 match + recency + usefulness/repetition** and returns compact excerpts (matching line ±1) for longer entries.
- Use `get <id|key> --lines <start..end>` to read full or sliced entries on demand, and `touch <id|key>` (or `--touch`) when a recalled memory was materially useful (updating its repetition count and resetting its recency timestamp).

### Temporal navigation

```bash
# Walk 1 day before anchor key 1138 within a 12h window, filtered by tag
$MEM search --key 1138 --walk -1d --window 12h --tags prettier

# Walk 5 recorded entries before/after an anchor
$MEM search --key 1138 --walk -5

# Inspect the chronological neighborhood around any memory or episode
$MEM around 1138 --before 30m --after 30m
$MEM around 1138 --prev 5 --next 5
```

### Update, forget, or audit

```bash
$MEM update style.prettier "Updated preference..."
$MEM touch style.prettier --reason "applied formatting"
$MEM forget <id|key> --reason "no longer applies"
$MEM log --limit 20
$MEM export
```

## Event Bus Telemetry & Reactive Hooks

When a profile `events` daemon is running (`events.sock` or `PAGE_EVENTS_URL`), `memory` mirrors lifecycle (`memory.recorded`, `memory.updated`, `memory.forgotten`, `memory.recalled`, `memory.attended`) and `memory-bridge` (`memory.episode.captured`, `memory.distilled`) telemetry best-effort onto the bus without blocking standalone operation.

To feed other domain events (such as `email.allowed`) into long-term memory without cross-skill coupling, register an `events` hook:

```bash
events hooks add --id email-to-memory --type email.allowed --exec "memory record \"Allowed email from {{from}}: {{subject}}\" --key email:{{emailId}} --tags email"
```

## When to Record Memory

- User preferences, recurring corrections, or communication rules
- Environment facts, pitfalls, account IDs, or workspace conventions learned during a project
- Before major context shifts or when wrapping up a long task
