# Next Steps: Remaining Channel Bridges & TUI Console

## Current Baseline

`page` core is a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Consistent Noun-Verb CLI & Slug Engine**: Standardized `page <noun-path> <verb>` grammar (`profiles`, `templates`, `agents`, `agents.<slug>`, `agents.<slug>.contexts.<ctx>`, `skills`, `agents.<slug>.skills`), lowercase slug normalization with collision checks, inline YAML `set`/`unset`, and universal `--json` / NDJSON output.
- **Detached Background Runtime & Control Plane**: Detached `--mode rpc` supervisor by default (`--interactive` / `-i` for TTY), named contexts, Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `status` / `last`) with cross-`cwd` live context switching and `--stream-events`, YAML template cascade, multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Session `.jsonl` Observability**: `turns`, `read`, `search`, Unix-style `tail [-f]`, and standalone `page format` stdin filter.
- **Unified Event Bus (`skills/events`)**: Profile-scoped `@sullux/event-engine-daemon` + `@sullux/event-engine-api-plugin` (UDS + HTTP/SSE) hosting `@sullux/event-engine-schedules-plugin`, `@sullux/event-engine-communications-plugin`, and `@sullux/event-engine-email-plugin`, plus durable SSE `hooks`/`router` and `events msg` inter-agent messaging over `coms.interaction.emitted`.
- **Multi-Agent `@sullux/tui` Dashboard (`page tui`)**: Keyboard-first (`NAV`/`EDIT` + Gmail `g,<x>` sequences + SGR mouse/wheel) terminal console built on `@sullux/tui@1.1.0`, shared `formatEntryModel` structured spans, live `tailSessionFile` + `ControlClient` composer, and decoupled `SkillTuiPlugin` packs (`events`, `coordinate`, `email`, `telegram`, `timer`).

---

## Up Next

- **Additional Transport Bridges**: WhatsApp, Slack, and webhook adapters onto `@sullux/event-engine-communications-plugin`.
- **Additional Skill TUI Plugins**: Interactive triage/reply modals and `memory` timeline/search inspector plugin.
