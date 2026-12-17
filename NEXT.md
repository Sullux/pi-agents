# Next Steps: Ontologies, Event Integration, & Remaining Bridges

## Current Baseline

`page` core is a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Runtime & Control Plane**: Named contexts (`page context`), Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `inspect` / `last`), YAML template cascade (`page set` / `page settings ls`), multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Decoupled Skill Packs (`skills/`, `page skills`)**: Self-contained `skills/coordinate`, `skills/timer`, `skills/memory`, `skills/email`, and `skills/events` backed by `@sullux/event-engine`.
- **Selective Memory v2 (`skills/memory` + `pi/extensions/memory-bridge.ts`)**: Snippet-first FTS5 retrieval, blended scoring, temporal navigation, live-window exclusion, implicit episode capture, and compaction-time distillation.
- **Event Bus Skill (`skills/events`)**: Profile-scoped `@sullux/event-engine-daemon` + `@sullux/event-engine-api-plugin` (UDS + HTTP/SSE), durable SSE `hooks`/`router` dispatching structured YAML `page follow` envelopes, `query`, `emit`, and cross-engine federation.

---

## Up Next

- **Ontology & Event-Bus Integration Across Skills**:
  - Wire `skills/email` (and future `skills/chat` `message.sent@1.0.0`, WhatsApp, webhook adapters) onto `skills/events` + shared event ontologies so cross-process decisions (`email.allowed`, `email.quarantined`, inter-agent messages) push with `<1ms` SSE latency.
