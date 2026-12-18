# Next Steps: Remaining Channel Bridges & CLI Polish

## Current Baseline

`page` core is a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Runtime & Control Plane**: Named contexts (`page context`), Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `inspect` / `last`), YAML template cascade (`page set` / `page settings ls`), multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Unified Event Bus (`skills/events`)**: Profile-scoped `@sullux/event-engine-daemon` + `@sullux/event-engine-api-plugin` (UDS + HTTP/SSE) hosting `@sullux/event-engine-schedules-plugin`, `@sullux/event-engine-communications-plugin`, and optional `@sullux/event-engine-email-plugin`, plus durable SSE `hooks`/`router` and `events msg` inter-agent messaging over `coms.interaction.emitted`.
- **Event-Sourced Skill Packs (`skills/`, `page skills`)**:
  - `skills/timer`: Wired onto `@sullux/event-engine-schedules-plugin` and the profile `events` daemon (`--event`, `--follow`, `--cmd`, plus `--standalone` local SQLite).
  - `skills/email`: Hosted on the profile `events` daemon via `@sullux/event-engine-communications-plugin` (`coms_*` + FTS5 + `coms_drafts`), `@sullux/event-engine-email-plugin` (`email_messages`, `email_sync_state`), `<profile>/.page/email/config.yaml`, and the `skills/email` triage/allowlist plugin (`email.triage.needed`, `email.allowed`, `email.quarantined`).
  - `skills/memory` & `pi/extensions/memory-bridge.ts`: Snippet-first FTS5 retrieval, blended scoring, temporal navigation, live-window exclusion, implicit episode capture, compaction distillation, and best-effort `memory.*` bus telemetry.
  - `skills/coordinate`: Standalone GitHub collaboration loop (`coord` + `gh-loop`).

---

## Up Next

- **Additional Transport Bridges**: WhatsApp, Slack, and webhook adapters onto `@sullux/event-engine-communications-plugin` (`coms.channel`, `coms.conversation`, `coms.interaction.emitted`, `coms.draft.*`).
- **`page tail`**: Live session output tailing CLI command.
- **Coordinate Split (Future)**: Optional separation of `gh-coordinate` from generic bus-based `coordinate`.
