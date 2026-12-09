# Next Steps: Selective Memory (v2) & External Bridges

## Current Baseline

`page` core is now a decoupled, general-purpose runtime and control plane for persistent Pi agents:

- **Runtime & Control Plane**: Named contexts (`page context`), Unix-socket FIFO control (`steer` / `follow` / `interrupt` / `inspect` / `last`), YAML template cascade (`page set` / `page settings ls`), multi-root `AGENTS.md` walk (`context-roots.ts`), and mid-run `turn_end` compaction (`auto-compact.ts`).
- **Decoupled Skill Packs (`skills/`, `page skills`)**: Self-contained `skills/coordinate`, `skills/timer`, and `skills/memory` (v1 explicit ledger + FTS5) backed by `@sullux/event-engine` (`node:sqlite` WAL).

---

## Up Next: Memory v2 — Selective Statefulness ("Good" → "Great")

Goal: Give frontier-model agents an effective working memory larger than Pi's active context window by combining **implicit episodic capture**, **compaction-time semantic distillation**, **snippet-first retrieval with recency/usefulness scoring**, **temporal navigation**, and **prompt-cache-safe injection**—while keeping working context overhead `< 2%` and query latency `< 5ms`.

### Phase M1: `skills/memory` Core & CLI Upgrades (Standalone, Zero Pi Coupling)

All storage, ranking, slicing, and timeline logic lives inside `skills/memory/` so the skill remains 100% standalone (installable via `npx skills` without `page`).

1. **Snippet-First Search & Line-Sliced Retrieval (`lib/store.js`, `lib/cli.js`)**
   - Update `memory search` to return compact **excerpts** rather than full bodies:
     - Use FTS5 `snippet()` (or line-centered context: matching line ±1 line with `...` markers) capped at a configurable `--snippet-chars` (default ~240 chars).
     - Include metadata (`id`, `key`, `kind`, `tags`, `timestamp`, `score`, `lines`) so the agent can judge relevance before loading full text.
   - Extend `memory get <id|key>` with `--lines <start..end>` (e.g., `--lines 1..40`) so long entries can be paged on demand.

2. **Usefulness / Repetition Ledger & Blended Scoring (`lib/store.js`, `lib/cli.js`)**
   - Add event types `memory.recalled` (implicit/search exposure) and `memory.attended` (materially useful) to the `@sullux/event-engine` ledger, projecting `recall_count`, `last_recalled_at`, `useful_count`, and `last_useful_at` onto `memories`.
   - Add `memory touch <id|key>` CLI verb (plus automatic `attended` credit when `get` or `update` follows a `search`).
   - Replace pure FTS rank ordering with a blended score combining:
     - **Match strength**: normalized FTS5 `bm25` score.
     - **Recency**: exponential time decay based on `max(updated_at, last_useful_at)`.
     - **Repetition / usefulness**: log-scaled `useful_count` + `recall_count`.
     - **Kind prior** (for implicit queries): prioritize `pitfall` / `decision` / `preference` / `fact` over raw `episode` entries.

3. **Temporal Navigation (`--walk`, `--around`, `--before`, `--after`)**
   - Support relative time-walking from any anchor entry (`--key <k>` or `--id <id>`):
     - `--walk -1d` / `+6h` (shift anchor timestamp) or `--walk -5` / `+5` (step by sequence), paired with `--window <dur>` (e.g., `--key 1138 --walk -1d --window 12h --tags prettier`).
   - Support bounded filters `--before <iso|dur>` and `--after <iso|dur>` on `search` and `list`.
   - Add `memory around <id|key> [--before 30m --after 30m | --prev 5 --next 5]` to reconstruct causal neighborhood around any memory or episode.

4. **Provenance Fields & Live-Window Exclusion**
   - Add optional metadata columns: `source` (`explicit` | `episode` | `compaction`), `session_id`, `entry_id`, and `compaction_epoch`.
   - Support `--exclude-session-since <sessionId>:<ts>` on `search` so implicit memory lookup skips any entry recorded in the current session **since the last compaction** (already present in working context)—eliminating self-echo loops cleanly while shrinking the candidate set.

### Phase M2: Pi Runtime Memory Bridge (`pi/extensions/memory-bridge.ts` + `auto-compact.ts`)

Optional Pi extension wiring `skills/memory` into Pi's lifecycle hooks without modifying Pi core or breaking `skills/memory` standalone usage.

1. **Implicit Episode Capture (`agent_settled`)**
   - On `agent_settled`, deterministically write a compact `kind: episode` entry (`source: episode`, `session_id`, `entry_id`, `context`):
     - User prompt (stripping any injected `[Relevant Memory]` block) + condensed assistant response + touched files / executed tool names.
     - Explicitly omit raw `read` file dumps and verbose tool stdout so FTS5 stays high-signal (`< 5ms` write, `0` LLM calls).

2. **Compaction-Time Semantic Distillation (`auto-compact.ts` + `session_compact`)**
   - Extend `buildCompactionSummaryPrompt` in `src/runtime/compactionPolicy.js` to include an optional `### Durable Memories` section (JSON or structured lines: `kind`, `key`, `tags` with 3–6 conceptual keywords/synonyms to bridge lexical gaps, and `text`) inside the **single** summarization LLM call already executed at compaction.
   - On `session_compact`, `memory-bridge.ts` parses those distilled entries into `memory.db` (`source: compaction`), records the compaction summary itself as a high-level chapter `episode`, advances `lastCompactionAt`, and clears the session's `injectedIds` epoch set.

3. **Prompt-Cache-Safe Implicit Injection (`before_agent_start` & Post-Compact Re-Seed)**
   - On `before_agent_start` (run boundary only—never between inner tool-call turns, preserving provider prompt-cache hits):
     - Construct an implicit query from `(prompt) + (active context / cwd basename) + (recently touched file basenames)`.
     - Query `memory.db` excluding entries recorded in the current session since `lastCompactionAt` (`--exclude-session-since`) and excluding `injectedIds` from the current epoch.
     - Enforce a **strict minimum score threshold** (inject `0` tokens on low-signal prompts like `"ok"` / `"proceed"`) and a hard budget (**top 3–5 snippets, `<= ~400` tokens**).
     - Return the block as `before_agent_start.message` (`custom_message` appended at the tail before the new prompt) so the cached prefix up to the previous turn remains untouched.
   - Immediately after `session_compact`, re-seed top `preference` / `decision` / `pitfall` memories for the active `context` into the post-compaction window.

4. **Cheap Usefulness Signals & Error-Time Tool Hints**
   - When an agent inspects (`memory get`), updates (`memory update`), touches (`memory touch`), or visibly references an injected memory's key/file path in its settled turn, emit `memory.attended` (`useful_count +1`, reset recency).
   - Optional `tool_result` hook: when `bash` or `edit` returns an error matching a high-score `pitfall` entry (by file basename or command token), append a 1-line `[Memory hint: <key>]` nudge.

5. **Template Integration & Skill Docs**
   - Wire `memory-bridge.ts` into `templates/assistant.yaml` (and evaluate for `gh-collaborator.yaml`).
   - Update `skills/memory/SKILL.md` with guidance on snippet search, `get --lines`, `touch`, and `--walk` / `around`.

---

## Subsequent Milestone: External Messaging & Event Bridges

After Memory v2:

- **WhatsApp, Email (IMAP/IDLE), and Webhook Adapters**: Always-on thin external listeners (where connection protocols require persistent sockets) backed by `@sullux/event-engine` deduplicated SQLite ledgers and strict sender allowlists, translating trusted inbound events into `page follow <agent> --context "<Plugin>: <Instance>"` turns.
