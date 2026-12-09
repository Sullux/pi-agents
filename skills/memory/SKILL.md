---
name: memory
description: Event-sourced SQLite + FTS5 long-term memory for Pi agents. Use to store and recall user preferences, project decisions, facts, and cross-session episodes so knowledge survives compactions and context switches.
---

# Memory: Event-Sourced Long-Term Agent Memory

Store, search, update, and forget durable knowledge in `$PAGE_AGENT_HOME/memory/memory.db` (backed by `@sullux/event-engine` + SQLite FTS5).

## Invocation

Resolve the absolute path to this skill directory (`MEMORY_SKILL_DIR`) and run:

```bash
MEM="node <MEMORY_SKILL_DIR>/scripts/memory.js"
```

## Common Commands

### Record facts, preferences, or decisions

```bash
$MEM record "Charles prefers Prettier with no semicolons and 80-char width" --key style.prettier --kind preference --tags style,prettier
$MEM record "pitcairn-portal deploys via ./deploy.sh" --context "GitHub: Sullux/pitcairn-portal" --kind fact --tags deploy
```

- Using `--key <k>` makes the memory upsertable: recording again with the same `--key` supersedes the previous value cleanly while keeping full history in the event ledger.

### Search & recall

```bash
$MEM search "prettier"
$MEM search "deploy" --context "GitHub: Sullux/pitcairn-portal"
$MEM list --kind preference
$MEM get style.prettier
```

### Update, forget, or audit

```bash
$MEM update style.prettier "Updated preference..."
$MEM forget <id|key> --reason "no longer applies"
$MEM log --limit 20
$MEM export
```

## When to Record Memory

- User preferences, recurring corrections, or communication rules
- Environment facts, account IDs, or workspace conventions learned during a project
- Before major context shifts or when wrapping up a long task
