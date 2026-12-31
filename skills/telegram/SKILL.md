---
name: telegram
description: Per-agent Telegram bot control plane with lazy Forum Topics, inline buttons, media/voice attachments, and typing indicators backed by @sullux/event-engine-telegram-plugin.
---

# Telegram Skill

Mobile control plane for persistent `page` agents over per-agent Telegram bots, hosted on the profile `events` daemon (`@sullux/event-engine-telegram-plugin` + `@sullux/event-engine-files-plugin` + `@sullux/page-telegram-bridge`).

Bot tokens, allowlisted Telegram user IDs, and agent mappings live in `<profile>/.page/telegram/config.yaml` (override with `--config` or `PAGE_TELEGRAM_CONFIG`).

> **CLI Invocation**: Inside `page`, `telegram` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `telegram` is not found, invoke `node <SKILL_DIR>/scripts/telegram.js ...` directly.

## Features & Architecture

- **Strict User Allowlist**: `@sullux/event-engine-telegram-plugin` drops inbound updates from non-allowlisted `allowedUserIds` before any `coms.*` event enters the bus, and guards outbound DMs against non-allowlisted user IDs.
- **Lazy Private-Chat Forum Topics**: Each Telegram conversation/topic maps 1:1 to a `page` context (`telegram_context_bindings` via `telegram.context.bound`). New Telegram topics automatically create & bind a matching `page` context (when `autoCreateContexts: true`).
- **`dispatched`-Driven Typing Indicators**: `telegram bridge` uses `page agents.<slug> follow --context <ctx> --await --stream-events --json` and only emits `telegram.typing.requested` once `{ event: "dispatched" }` fires, refreshing every 4 seconds until the turn settles.
- **Zero-Boilerplate Auto-Reply + Rich Controls**: Conversational `assistantText` replies are dispatched automatically via `coms.interaction.dispatch.requested` unless the agent already dispatched an explicit message/edit during that turn (or replied `NO_REPLY`). Use `telegram send` / `telegram edit` for inline buttons, files, photos, or voice notes.

## Quick Setup

```bash
# 1. Configure a bot (store token directly or via env var)
telegram bot add my-assistant --agent my-assistant --token-env TELEGRAM_ASSISTANT_TOKEN --allow-user 123456789 --topic-mode lazy

# 2. Start the profile events daemon + Telegram bridge
telegram bridge start
telegram bridge status
```

## Commands

```bash
telegram bot add <id> --agent <slug> [--token <tok> | --token-env <VAR>] [--allow-user <uid>...]
telegram bot list
telegram bot remove <id>

telegram bridge start|stop|status [--foreground]
telegram bots
telegram topics [--bot <id>]
telegram bind --bot <id> --conversation <id> --agent <slug> --context <ctx>

telegram send [--bot <id>] [--to <uid>] [--context <ctx> | --conversation <id>] [--file <path>] [--voice <path>] [--photo <path>] [--buttons '[[{"text":"Approve","callback_data":"approve"}]]'] [--topic-title "Topic"] "<text>"
telegram edit [--bot <id>] --message-id <tgMsgId> [--conversation <id> | --context <ctx>] [--buttons <json>] ["<text>"]
telegram typing [--bot <id>] [--conversation <id> | --context <ctx>]
telegram media <ref|interactionId>
```
