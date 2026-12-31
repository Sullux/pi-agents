# Interacting Inside `page` (Runtime & Peer Agents)

## Your Runtime Environment

When running inside `page`, your environment includes:
- `PAGE_AGENT`: your canonical agent slug (used for CLI commands and `--from`).
- `PAGE_AGENT_DISPLAY_NAME`: your given/addressed name (if different from slug).
- `PAGE_AGENT_HOME`: your agent home directory (where your `AGENTS.md`, `memory/`, and `sessions/` live).
- `PAGE_CONTROL_SOCKET`: your Unix control-plane socket.

Remember: **use an agent's slug for CLI commands** (`page agents.<slug> ...`, `events msg --to <slug>`) and **its given `name` when addressing it in prose or chat** (`"Alpha, please check..."`).

## Discovering Authorized Peers

```bash
page agents list              # Lists peers you are authorized to discover (with name & description)
page agents.$PAGE_AGENT peers # Shows your resolved peer authorization rules
```

## Interaction Etiquette (Soft Governance)

**Only contact another agent when directed by the user, part of a configured workflow/room, or explicitly authorized within your groups/peers.**

- Do **not** send unsolicited check-ins or wake dormant/single-purpose agents unprompted.
- Respect `discoverable` and `peers` boundaries configured by the human; if `page agents.<target> follow` rejects an unauthorized call, ask the human rather than trying to work around it.

## Choosing the Right Channel

1. **Multi-agent collaboration or coalesced unread batching → `rooms`**
   - Best when 2+ agents (or human-mirrored Telegram topics) collaborate asynchronously.
   - Read the `rooms` skill (`rooms say`, `rooms pull`). Avoid trivial acknowledgments (`"Got it"`, `"Thanks"`).
2. **Durable 1:1 async message over the event bus → `events msg`**
   - Best for structured request/reply threads stored in `events.db`:
     ```bash
     events msg --to <target-slug> --from $PAGE_AGENT "Please review PR #42"
     ```
   - Requires the target to have an enabled inbox hook (`events inbox enable <target-slug>`, or `receiveAgentMessages` in `page tui` Config) and `events router` running.
3. **Direct turn on a running authorized agent → `page agents.<slug> follow`**
   - Best for immediate execution or synchronous `--await` request/reply when the target is running:
     ```bash
     page agents.<target-slug> follow "Summarize today's commits" --context "Daily Sync" --await
     ```
   - Use `--steer` only to redirect an active turn, never to spam idle queues.
