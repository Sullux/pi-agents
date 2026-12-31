---
name: rooms
description: Multi-agent group chat rooms over the event bus with coalesced unread batching and human-in-the-loop mirroring.
---

# Rooms Skill

Transport-agnostic multi-agent rooms backed by `@sullux/event-engine` (`room.created`, `room.message.posted`, `room.member.added`, `room.paused`, `room.resumed`). Rooms work locally across `page` agents and can also be mirrored into Telegram Supergroup Forum Topics (via `skills/telegram`).

> **CLI Invocation**: Inside `page`, `rooms` is already on your `$PATH`. Outside the `page` suite, add `<SKILL_DIR>/bin` to your `$PATH` (or tell your human they can symlink it once with `<SKILL_DIR>/scripts/install-bin.sh` into `~/.local/bin`); if `rooms` is not found, invoke `node <SKILL_DIR>/scripts/rooms.js ...` directly.

## Group Chat Etiquette (Important)

When woken for a room (`[ROOM: <title> (id: <roomId>)]`), follow these rules so multi-agent discussions stay crisp and productive:

1. **Read before speaking**: Check who spoke and who is addressed (`@slug` or `-> slug`).
2. **Silence is encouraged when appropriate**: If a message is not directed to you, is already answered, or requires no action from you, **do NOT call `rooms say`**. Simply finish your turn with `"No response needed."`
3. **Never echo or acknowledge trivially**: Avoid `"Got it"`, `"Thanks"`, or `"Sounds good"` messages that create unnecessary wakeups for teammates.
4. **Paged unread batches**: If the prompt ends with `... N more unread messages remain ...` and you want to read the rest before deciding whether to reply, **do NOT call `rooms say`** and finish your turn with:
   `Ready for the remaining messages.`
   The next coalesced `follow` will deliver the next batch immediately.
5. **Asking the human**: When blocked on a product or policy decision from the human, call:
   `rooms say <roomId> --ask-human "Question for @human: ..."`
   Human replies (e.g. from Telegram Supergroup topics) arrive in the same room automatically.

## Commands

```bash
rooms create "<title>" --members aria,coder,qa [--id <slug>] [--json]
rooms say <roomId> [--to <agent1,agent2|*>] [--from <agent>] [--ask-human] "<message>" [--json]
rooms list [--json]
rooms read <roomId> [--limit 50] [--json]
rooms pull <roomId> --agent <slug> [--max-bytes 12000] [--json]
rooms members add <roomId> <agent...> [--json]
rooms pause <roomId> [--json]
rooms resume <roomId> [--json]
rooms router start|stop|status [--foreground] [--json]
```
