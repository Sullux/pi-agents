---
name: memory
description: Event-sourced SQLite + FTS5 long-term memory for Pi agents. Use to store, search (snippet-first with recency/usefulness scoring), navigate temporally, update, and forget durable facts, decisions, pitfalls, preferences, and episodes across compactions and context switches.
---

# Memory: Event-Sourced Long-Term Agent Memory

Store, search, navigate, update, and forget durable knowledge in `$PAGE_AGENT_HOME/memory/memory.db` (backed by `@sullux/event-engine` + SQLite FTS5).

> **CLI Invocation**: Inside `page`, `memory` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `memory` is not found, invoke `node <SKILL_DIR>/scripts/memory.js ...` directly.

## Common Commands

### Record facts, preferences, decisions, or pitfalls

```bash
memory record "Charles prefers Prettier with no semicolons and 80-char width" --key style.prettier --kind preference --tags style,prettier
memory record "pitcairn-portal deploys via ./deploy.sh" --context "GitHub: Sullux/pitcairn-portal" --kind fact --tags deploy
```

- Using `--key <k>` makes the memory upsertable: recording again with the same `--key` supersedes the previous value cleanly while keeping full history in the event ledger.

### Snippet-first search & progressive retrieval

```bash
memory search "prettier"
memory search "deploy" --context "GitHub: Sullux/pitcairn-portal" --min-score 0.25
memory get style.prettier
memory get long-note --lines 20..50 --touch
```

- `search` ranks results by **FTS5 BM25 match + recency + usefulness/repetition** and returns compact excerpts (matching line ±1) for longer entries.
- Use `get <id|key> --lines <start..end>` to read full or sliced entries on demand, and `touch <id|key>` (or `--touch`) when a recalled memory was materially useful (updating its repetition count and resetting its recency timestamp).

### Temporal navigation

```bash
# Walk 1 day before anchor key 1138 within a 12h window, filtered by tag
memory search --key 1138 --walk -1d --window 12h --tags prettier

# Walk 5 recorded entries before/after an anchor
memory search --key 1138 --walk -5

# Inspect the chronological neighborhood around any memory or episode
memory around 1138 --before 30m --after 30m
memory around 1138 --prev 5 --next 5
```

### Update, forget, or audit

```bash
memory update style.prettier "Updated preference..."
memory touch style.prettier --reason "applied formatting"
memory forget <id|key> --reason "no longer applies"
memory log --limit 20
memory export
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
