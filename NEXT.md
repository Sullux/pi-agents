# Next Steps: External Messaging & Event Bridges

## Current Baseline

`page` core is a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Runtime & Control Plane**: Named contexts (`page context`), Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `inspect` / `last`), YAML template cascade (`page set` / `page settings ls`), multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Decoupled Skill Packs (`skills/`, `page skills`)**: Self-contained `skills/coordinate`, `skills/timer`, `skills/memory`, and `skills/email` backed by `@sullux/event-engine` (`node:sqlite` WAL).
- **Selective Memory v2 (`skills/memory` + `pi/extensions/memory-bridge.ts`)**: Snippet-first FTS5 retrieval, blended scoring, temporal navigation, live-window exclusion, implicit episode capture, and compaction-time distillation.
- **Event-Sourced Email Bridge (`skills/email`)**: Multi-folder IMAP sync/IDLE + resumable historical backfill via `@sullux/email-client`, optional `coms.db` ingestion, declarative event subscriptions (defaulting to allowlist fast-path + isolated triage + safe quarantine summaries), native IMAP `Drafts`, and built-in optional `memory` sync target.

---

## Up Next: Remaining External Bridges

- **WhatsApp & Webhook Adapters**:
  - Thin external listeners backed by `@sullux/event-engine` deduplicated SQLite ledgers and sender allowlists, translating trusted inbound events into `page follow <agent> --context "<Plugin>: <Instance>"` turns while keeping `page` core free of messaging-protocol SDKs.
