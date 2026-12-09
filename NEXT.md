# Next Steps: External Messaging & Event Bridges

## Current Baseline

`page` core is a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Runtime & Control Plane**: Named contexts (`page context`), Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `inspect` / `last`), YAML template cascade (`page set` / `page settings ls`), multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Decoupled Skill Packs (`skills/`, `page skills`)**: Self-contained `skills/coordinate`, `skills/timer`, and `skills/memory` backed by `@sullux/event-engine` (`node:sqlite` WAL).
- **Selective Memory v2 (`skills/memory` + `pi/extensions/memory-bridge.ts`)**:
  - Snippet-first FTS5 retrieval + `get --lines`, blended scoring (BM25 + recency + usefulness + `preferContext`), temporal navigation (`--walk`, `around`), and live-window exclusion (`--exclude-session-since`).
  - Opt-in Pi runtime bridge (`memory-bridge`, enabled in `templates/assistant.yaml`) for prompt-cache-safe run-start recall, error-time pitfall hints, implicit `agent_settled` episode capture, and compaction-time durable memory distillation + post-compact re-seeding.

---

## Up Next: External Messaging & Event Bridges

- **WhatsApp, Email (IMAP/IDLE), and Webhook Adapters**:
  - Always-on thin external listeners (where connection protocols require persistent sockets) backed by `@sullux/event-engine` deduplicated SQLite ledgers and strict sender allowlists.
  - Translate trusted inbound events into `page follow <agent> --context "<Plugin>: <Instance>"` turns, keeping `page` core completely free of messaging-protocol SDKs.
