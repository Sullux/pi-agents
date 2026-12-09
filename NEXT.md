# Next Steps: Generalizing `page` into an Agent Control Plane

## 1. Vision

`page` today is evolving from a single-purpose GitHub swarm orchestrator into a **general-purpose runtime and control plane for Pi agents**—able to host coding collaborators, inbox/email assistants, WhatsApp/notification responders, scheduled watchers, and ad-hoc assistants (similar in capability to Hermes Agent), while staying true to `page`'s core philosophy:

- **Minimal & Auditable**: Vanilla Node.js core, no heavy frameworks, no monolithic daemon absorbing third-party SDKs.
- **Skill + CLI Discipline**: Novel capabilities (GitHub coordination, memory, timers, WhatsApp, email) live as standalone CLIs paired with Pi skills that invoke `page` and other CLIs under the hood.
- **Interactive TUI First**: Agents remain observable in live Pi TUI sessions rather than hidden behind headless wrappers.
- **Green-Field Clarity**: Cleanly separate the **agent runtime** from **workload plugins** (such as the GitHub collaboration loop), without carrying legacy shorthand compromises forward.

---

## 2. Key Architectural Decisions & Reasoning

### 2.1 Long-Lived Pi Sessions Over Per-Turn Process Respawning

**Previous design:** `Runner` spawned `pi` with `PI_AUTO_EXIT=1` for a single turn, waited for process exit, scraped `.jsonl` files off disk (`SessionActivityProbe`) to infer whether tools or edits ran, slept in `waitInterruptible()`, and respawned `pi` for the next cycle. Worse, `isNewTask` and `progressGuard` (`forceFreshSession`) periodically dropped `--continue` and started completely fresh Pi sessions mid-project.

**New design:**

- `page start <agent>` launches a **long-lived interactive Pi session**.
- Sessions within a single project or role are **never wiped or abandoned**. Pi's context management and `auto-compact.ts` already preserve learned codebase familiarity, architectural decisions, and compact checkpoints across long horizons—resetting sessions mid-project discards that value.
- Turn completion, assistant output, and tool/edit telemetry are observed **in-process** by a Pi extension (`control-bridge.ts`) rather than scraped from `.jsonl` files on disk.

### 2.2 Named Contexts as First-Class Citizens (`page context`)

Because an agent may work across multiple projects or wear multiple hats over time (coding on different repos, triaging email, handling reminders), **context** becomes an explicit, named entity managed by `page`:

- **Naming convention:** `"<Plugin Name>: <Instance Name>"`, using canonical identifiers rather than local aliases:
  - `"GitHub: Sullux/pitcairn-portal"` (not `pp`)
  - `"GitHub: Sullux/pi-agents"`
  - `"Email: sullux@gmail.com"`
- **Why full names:** Plugins and external callers always have programmatic access to the canonical instance name (e.g., `owner/repo` or account address), and it remains meaningful across profiles and machines.
- **Storage & Pi binding:** Each agent gets a dedicated `--session-dir` (`<agentHome>/sessions/`), and `page` maintains a context index mapping each context name to its Pi session file/ID and working directory (`cwd`).
- **Pi `cwd` constraint:** Pi binds every session permanently to the `cwd` where it was created (tools, `@path` references, and project `AGENTS.md` resolve from it). Therefore, each named context pairs `(name, sessionFile, cwd)`. Switching between contexts that share a `cwd` can happen in-place via Pi's `ctx.switchSession()`; contexts with different `cwd`s either target dedicated agent processes or trigger a clean relaunch in the target `cwd`.
- **CLI surface:**
  ```bash
  page context list <agent>
  page context create <agent> "<name>" [--cwd <path>]
  page context use <agent> "<name>"
  page context rename <agent> "<old>" "<new>"
  ```

### 2.3 In-Process Control Plane (`control-bridge.ts` + Unix Domain Sockets)

Once an agent runs as a persistent Pi session, external callers (humans in another terminal, sibling agents on the same machine, alarms, webhook listeners, and workload loops like `gh loop`) communicate with it through three first-class control verbs—`page steer`, `page follow`, and `page interrupt`—over a per-agent Unix domain socket (`<agentHome>/.control.sock` via Node's built-in `node:net`).

#### The Three Peer Control Verbs

- **`page steer <agent> "<msg>"`** — _Real-time course correction_:
  - Matches pressing `Enter` in the Pi TUI while the agent is working.
  - If idle, starts a turn immediately. If busy, injects mid-run right after the current tool call (`pi.sendUserMessage(msg, { deliverAs: 'steer' })`) to redirect the active run in real time.
  - With `--await`, blocks until that run settles (`agent_settled` + post-compaction idle) and returns the response + telemetry.
- **`page follow <agent> "<msg>"`** — _Sequential follow-up task_:
  - Matches `Alt+Enter` in the Pi TUI: never interrupts an active tool chain; waits for the current task to complete before running.
  - Managed via the **Option 2 FIFO turn queue** (below) so each follow-up runs in its own isolated turn and settles individually.
  - With `--await`, blocks until this specific queued request completes its own turn (`agent_settled` + post-compaction idle) and returns its isolated response + telemetry. This is the primary primitive for `gh loop`, timers, and sequential automation.
- **`page interrupt <agent> "<msg>"`** — _Immediate preemption_:
  - Aborts the active operation (`ctx.abort()`) so the interrupting instruction takes over immediately.
  - Any `--await` caller attached to the aborted in-flight run receives `{ aborted: true, ... }` immediately rather than hanging.
  - **Default behavior (surgical):** Cancels only the currently executing request; the interrupt message **jumps to the front of the queue** and executes next, after which any remaining queued items proceed in order.
  - **Queue-clearing flag (`--cancel` / `--clear-queue`):** Cancels the in-flight request **and** flushes all pending queued items (returning `{ aborted: true, cancelled: true }` to their `--await` callers) before running the interrupt message.
  - With `--await`, blocks until the interrupting run settles and returns its response + telemetry.

All three commands accept `--await`, `--context "<name>"`, and `--json` (`{ ok, aborted, assistantText, hadToolUse, hadEdit }`). When `--context "<name>"` is supplied, the bridge ensures the intended named context is active before delivering the message.

#### Why Option 2 Queueing for Sequential Requests

- **Rejected (Option 1 — Shared Run / Batch Settle):** Injecting multiple incoming `--await` requests into the _same_ active Pi run and resolving all callers simultaneously when `agent_settled` fires bleeds unrelated callers together.
- **Chosen (Option 2 — Internal FIFO Turn Queue):**
  - `control-bridge.ts` maintains an internal **FIFO request queue** for `follow` (and any queued turns).
  - Only one queued request runs at a time. Each waits for the active run to reach `agent_settled` **and** finish any post-settlement compaction triggered by `auto-compact.ts` (`ctx.isIdle()`), then returns **that specific request's isolated response and telemetry** to its caller before popping and starting the next queued item.
  - If a waiting CLI client disconnects (e.g., `Ctrl+C`) before its queued request begins, the bridge drops that request cleanly instead of executing orphaned work.

### 2.4 Extracting `gh loop` as an External Plugin

With `page follow --await` (and `steer`/`interrupt`) and named contexts in place, the GitHub collaboration loop (`gh loop`) no longer needs to live inside the Pi process supervisor:

- **`page start <agent> [--context "<name>"]`** starts the agent's Pi session with `auto-compact.ts` and `control-bridge.ts` loaded. It has **zero GitHub or project coupling**.
- **`gh loop`** (`page loop gh <agent> <repo-or-alias>`) is a decoupled loop that:
  1. Ensures the context `"GitHub: <owner>/<repo>"` exists (pointing at the agent's repo clone `cwd`).
  2. Polls `preflight.js` (`checkBacklogAvailability`), handling rate limits and empty/busy backoffs.
  3. Sends `page follow <agent> --context "GitHub: <owner>/<repo>" --await --json "<prompt>"`.
  4. Evaluates `progressGuard` on the returned in-process telemetry (backing off on idle spins _without_ wiping the session), waits cooldown, and loops.
- Taking a **green-field approach**: `page start` is not overloaded with backwards-compatible `<project>` shorthands that conflate starting an agent runtime with running a GitHub polling loop.

### 2.5 Declarative Agent Configuration, Computed Prompts & Templates

#### Agent Home vs. Session CWD

- **`home`** (default `<profileRoot>/<agent>`, e.g., `~/agents/Alpha`): The agent's persistent home directory (`PAGE_AGENT_HOME` in child env). Holds agent-local helper scripts, cloned project folders, temp files, `memory/`, and agent-level `AGENTS.md`, isolating agents from each other without overriding the OS user's `HOME`.
- **`cwd`**: A per-**Context** property stored in `contexts.json`. If an agent config or CLI specifies `context:` / `cwd:`, outer-to-inner precedence applies cleanly; if `page start <agent>` runs with neither, it defaults to `"Workspace: default"` at `cwd = agent.home`.

#### Base Prompt vs. Computed Prompt

- **Base prompt**: Pi's lean built-in system prompt (`preamble`, `tools`, `rules`, `docs`). `page` leaves the base prompt **untouched**.
- **Computed prompt**: The union of relevant `AGENTS.md` / `.agents/AGENTS.md` instruction files plus optional template `instructions:` (string or array of strings), assembled into Pi's `<project_context>` section.
- **Multi-root `AGENTS.md` walking (Pi extension)**:
  - Pi natively walks ancestors from `cwd` only, and ignores `.agents/AGENTS.md` directories.
  - A `page` Pi extension hooking `before_agent_start` walks both `D/AGENTS.override.md` / `D/AGENTS.md` and `D/.agents/AGENTS.md` (skipping `CLAUDE.md`) upward from `cwd` **and** from each configured `contextRoots` entry (default `[agent.home]`).
  - Checked directories and resolved files are deduplicated by canonical `realpath` so shared ancestors (e.g., `~/.agents/AGENTS.md`) are never included twice, and updates take effect automatically on the next turn without losing Pi's prompt-cache prefix when unchanged.

#### Configurable Agent Schema & Inheritance

- Parsed with the `yaml` package (`extends:` inheritance, additive merge for lists like `skills`, `extensions`, `contextRoots`, `instructions`, `compaction.preserve`, with `!item` exclusions when a child removes an inherited item).
- Supported fields:
  - `name`, `model`, `thinking`
  - `home`, `context`, `cwd`, `contextRoots`
  - `instructions` (string or array of strings injected into computed prompt)
  - `skills`, `extensions`, `env`
  - `compaction`:
    - `thresholdTokens` (default **`225000`** — absolute cost-driven threshold)
    - `maxContextTokens` (optional virtual window ceiling to fix inaccurate provider limits or enforce cost caps like `512000`)
    - `thresholdPercent` (safety ceiling default `80`, or explicit % override when configured without `thresholdTokens`)
    - `preserve` (array of capability-specific preservation bullets merged into the compaction summary prompt)
- Explicitly omitted: `tools` (Pi's small default toolset + prompt guidance is preferred) and `models` cycling (`Ctrl+P`; model selection is handled via YAML, `page set`, and CLI flags).
- **Precedence (outer → inner):** `built-in defaults -> parent template(s) -> child template -> profile defaults -> agent YAML -> CLI flags`.
- **Symlink- & Sync-Friendly Separation**:
  - Declarative config (`<profileRoot>/.page/templates/*.yaml`, `<profileRoot>/.page/agents/<agent>.yaml`, `AGENTS.md`) stays separated from ephemeral/machine runtime state (`sessions/`, `contexts.json`, `.control.sock`), and `page` resolves symlinks transparently (plus optional config directory pointers) so configs and prompts can live in a Git dotfiles repo or Obsidian vault.

#### Mid-Run Compaction & Capability Preservation (`auto-compact.ts`)

- **Cost-driven absolute default (`225000` tokens)** + optional `maxContextTokens` ceiling and `80%` overflow safety net.
- **Generalized compaction summary template**: preserves Goal, Active Context/Workspace, Progress, Key Decisions, Next Steps, plus all `compaction.preserve` items declared by active templates/capabilities. Capabilities needing programmatic hooks on `session_before_compact` or `session_compact` simply provide a Pi extension via `extensions:`.
- **Mid-run `turn_end` compaction + continuation**: Because capable models can run long multi-step tool chains within a single request, `auto-compact.ts` checks token usage at `turn_end` (a natural break between LLM calls). If exceeded mid-workflow (tool calls still pending), it coordinates with `control-bridge.ts` via `pi.events`, invokes `ctx.compact()` (which keeps recent turns via `keepRecentTokens`), and resumes with a continuation turn—without dropping or prematurely resolving the caller's `--await` handle.

---

## 3. Phased Roadmap

### Phase 1: Control Plane, Named Contexts, and Extracted `gh loop` _(Done — `23df59d`)_

1. **Named Contexts (`src/context/`, `page context`)**: per-agent sessions under `<agent>/sessions/`, context registry (`name`, `sessionFile`, `cwd`, `active`), `page context list|create|use|rename`.
2. **In-Process Bridge (`pi/extensions/control-bridge.ts`, `src/bridge/`)**: Unix domain socket control plane, Option 2 FIFO turn queue, `steer`, `follow`, `interrupt` (surgical vs `--cancel`/`--clear-queue`), `switch_context`, and in-process telemetry.
3. **CLI Commands (`page start`, `page steer`, `page follow`, `page interrupt`)**: decoupled persistent Pi launch and peer control verbs with `--await`, `--context`, and `--json`.
4. **Extract `gh loop` (`page loop gh`)**: decoupled GitHub preflight/backoff/`progressGuard` loop driving the agent via `page follow --await` with zero mid-project session resets.

### Phase 2: Agent Config Cascade, Computed Prompts, Mid-Run Compaction & Templates

1. **YAML Config & Template Engine (`src/config/template.js`, `yaml` dep)**:
   - Parse templates and agent configs with `extends:` inheritance, additive/excludable list merging (`!item`), symlink support, and full provenance tracking per setting.
   - Resolve `built-in defaults -> templates -> profile -> agent YAML -> CLI flags`.
2. **Config Inspection & Mutation CLI (`page set`, `page settings ls`)**:
   - `page set <agent> <key> <value>` (writes agent YAML).
   - `page settings ls [<agent>] [-a] [<cli overrides...>]` (shows simple effective settings or `-a` full cascade lineage with CLI overrides evaluated as the final step).
   - Update `page agents add` and `page start` to apply template inheritance + CLI overrides (including `PAGE_AGENT_HOME`).
3. **Computed Prompt Extension (`pi/extensions/context-roots.ts`)**:
   - Hook `before_agent_start` to walk `cwd` and configured `contextRoots` (default `[agent.home]`) for `AGENTS.override.md`, `AGENTS.md`, and `.agents/AGENTS.md`, deduplicate by canonical `realpath`, and inject walked files + template `instructions` into `event.systemPromptOptions.contextFiles` without touching Pi's base prompt.
4. **Upgraded Auto-Compaction (`pi/extensions/auto-compact.ts` + `control-bridge.ts`)**:
   - Implement `thresholdTokens` (`225000` default), virtual `maxContextTokens`, and safety `thresholdPercent` logic.
   - Generalize the summary prompt and merge YAML `compaction.preserve` bullets.
   - Add mid-run `turn_end` compaction + continuation coordinated with `control-bridge.ts` so `--await` survives mid-task compaction seamlessly.
5. **Generalized Skill & Extension Provisioning + Control Plane Inspection**:
   - Provision skills/extensions declared by templates (`--skill` / `--extension` flags to Pi) beyond `coordinate`.
   - Add control plane inspection helpers (e.g., queue depth, active context, last assistant response).

### Phase 3: Capability Packs & Core Decoupling

1. **Core Decoupling & Skill Provisioning (`skills/coordinate/`, `page skills`)** _(Done)_:
   - Extracted `coord`, `github`, and `gh-loop` into self-contained `skills/coordinate/` (zero imports outside the skill; usable standalone via `npx skills` or `page skills install` without `page`).
   - Removed `page coord`, `page projects`, `page loop`, and `page runners` from `page` core so `page` stays purely an agent runtime and control plane.
   - Added `page skills list|install|remove` using symlinks (so `page update` updates bundled skills automatically) while remaining open to bring-your-own skills.
2. **Event-Sourced Timers & Alarms (`skills/timer/`)** _(Done)_:
   - Backed by `@sullux/event-engine` + `node:sqlite` (`$PAGE_AGENT_HOME/timers/timers.db`), supporting one-shot delays, exact timestamps, recurring intervals, 5-field cron, pause/resume/cancel, missed-wakeup policies, and idempotent `deduplicationId` firing.
   - Uses an on-demand watcher (`timer watch`) that sleeps until the next deadline, wakes on DB updates, and exits automatically when the active queue is empty.
3. **Event-Sourced Long-Term Memory (`skills/memory/`)** _(Done)_:
   - Backed by `@sullux/event-engine` + SQLite FTS5 (`$PAGE_AGENT_HOME/memory/memory.db`), supporting key-based upserts, full-text search, context/kind/tag filtering, Markdown export, and immutable audit history.
   - Paired with `templates/assistant.yaml` (`extends: unattended`, `skills: [memory, timer]`).
4. **External Messaging & Event Bridges (WhatsApp, Email, Webhooks)** _(Next)_:
   - Always-on communication bridges (IMAP/IDLE, WhatsApp, webhooks) paired with `@sullux/event-engine` deduplicated SQLite ledgers + strict sender allowlists, translating trusted inbound events into `page follow <agent> --context "<Plugin>: <Instance>"` calls.
