---
name: email
description: Event-sourced IMAP/SMTP email archive, agent triage quarantine, and native Drafts bridge hosted on the profile events daemon.
---

# Email Skill

Multi-folder IMAP/SMTP email archive and safety-gated agent bridge hosted on the profile `events` daemon (`<profile>/.page/events/events.db`), combining `@sullux/event-engine-communications-plugin`, `@sullux/event-engine-email-plugin`, and the `skills/email` triage plugin (`email_triage`, `email_allowlist`).

Account credentials live in `<profile>/.page/email/config.yaml` (override with `--config` or `PAGE_EMAIL_CONFIG`). Running `email` automatically registers `<profile>/.page/email/config.yaml` and the triage plugin with `<profile>/.page/events/config.yaml` and ensures the `events` daemon is running.

> **CLI Invocation**: Inside `page`, `email` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `email` is not found, invoke `node <SKILL_DIR>/scripts/email.js ...` directly.

## Core Safety Model

- **Allowlist fast-path**: Senders/domains on `email allowlist` trigger `email.allowed` immediately so subscribed inbox agents receive them in `Email: <account>`.
- **Isolated triage**: Unknown senders stay `pending` and emit `email.triage.needed` (metadata only, no raw body) for a triage agent in `Email Triage: <account>`.
- **Quarantine isolation**: `email quarantine <id> --summary "..."` emits `email.quarantined` with only metadata + a safe abstract summary; raw body and headers are withheld from event payloads and redacted by `email read` unless `--raw` is passed.
- **Draft-first outbound**: `email draft` emits `coms.draft.save.requested` and appends a native threaded message to IMAP `Drafts`. Direct SMTP `email send` is disabled unless `allowSend: true` in config and `--confirm-send` is passed.

## Commands

```bash
email sync [--folder <name> | --all-folders] [--backfill] [--limit 100] [--coms-db <path>]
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
email draft [reply <id>] --body "..." [--to a@b.com] [--subject "..."] [--local-only]
email send --to a@b.com --subject "..." --body "..." --confirm-send
```

## Reactive Agent Routing (`events hooks`)

Because all email events live on the profile `events` daemon, subscribe triage, inbox, or memory hooks directly over SSE:

```bash
events hooks add --id email-triage --type email.triage.needed --follow Triage --context "Email Triage: {{account}}"
events hooks add --id email-inbox --type email.allowed --follow Aria --context "Email: {{account}}"
events hooks add --id email-quarantined --type email.quarantined --follow Aria --context "Email: {{account}}"
events router start
```
