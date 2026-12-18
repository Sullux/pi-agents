---
name: email
description: Event-sourced IMAP/SMTP email archive, triage router, and native Drafts bridge built on @sullux/event-engine-communications-plugin and @sullux/event-engine-email-plugin.
---

# Email Skill

Multi-folder IMAP/SMTP email archive and safety-gated agent bridge backed by `@sullux/event-engine-communications-plugin` (`coms_channels`, `coms_conversations`, `coms_interactions`, `coms_interactions_fts`, `coms_drafts`), `@sullux/event-engine-email-plugin` (`email_messages`, `email_sync_state`), and the local `email-triage` projection (`email_triage`, `email_allowlist`).

## Core Safety Model

- **Allowlist fast-path**: Senders/domains on `email allowlist` get `email.allowed` immediately and route straight to `Email: <account>`.
- **Isolated triage**: Unknown senders stay `pending` and route first to read-only `Email Triage: <account>`.
- **Quarantine isolation**: `email quarantine <id> --summary "..."` emits `email.quarantined` with only metadata + safe abstract summary; raw body and headers are withheld from inbox agents and redacted by `email read` unless `--raw` is passed.
- **Draft-first outbound**: `email draft` creates a `coms.draft.saved` record and appends a native threaded message to IMAP `Drafts`. Direct SMTP `email send` is disabled by default unless `allowSend: true` in config and `--confirm-send` is passed.

## Commands

```bash
email sync [--folder <name> | --all-folders] [--backfill] [--coms-db <path>]
email watch --agent <name> [--triage-agent <name>] [--once]
email search "<query>" [--folder <f>] [--trust <status>] [--limit 15]
email read <id|messageId> [--lines 1..80] [--raw]
email thread <id|conversationId>
email folders
email folder create <name>
email flag <id> [--add \\Seen,\\Flagged] [--remove \\Seen]
email move <id> <targetFolder>
email allow <id> [--reason "..."]
email quarantine <id> --summary "<safe summary>" [--reason "..."]
email allowlist <add|remove|list> [@domain.com|user@domain.com]
email draft [reply <id>] --body "..." [--to a@b.com] [--subject "..."]
email send --to a@b.com --subject "..." --body "..." --confirm-send
```

## Bus Integration

Pass `--events` (or `PAGE_EMAIL_EVENTS=1`, or `--endpoint <url>`) to mirror emitted `email.*` and `coms.*` events directly onto the profile's `events` daemon so `events hooks` can trigger agents, memory recording, or remote forwarders in real time without polling.
