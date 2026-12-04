# Next Steps: Generalizing `page` into an Agent Control Plane

## 1. Vision

`page` today is a polished orchestrator for a single workload: running _n_ autonomous Pi coding agents concurrently against a GitHub repository. The goal of this next evolution is to turn `page` into a **general-purpose runtime and control plane for Pi agents**—able to host coding collaborators, inbox/email assistants, WhatsApp/notification responders, scheduled watchers, and ad-hoc assistants (similar in capability to Hermes Agent), while staying true to `page`'s core philosophy:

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
- **Storage & Pi binding:** Each agent gets a dedicated `--session-dir` (`<profile>/<agent>/sessions/`), and `page` maintains a context index mapping each context name to its Pi session file/ID and working directory (`cwd`).
- **Pi `cwd` constraint:** Pi binds every session permanently to the `cwd` where it was created (tools, `@path` references, and project `AGENTS.md` resolve from it). Therefore, each named context pairs `(name, sessionFile, cwd)`. Switching between contexts that share a `cwd` can happen in-place via Pi's `ctx.switchSession()`; contexts with different `cwd`s either target dedicated agent processes or trigger a clean relaunch in the target `cwd`.
- **CLI surface:**
  ```bash
  page context list <agent>
  page context create <agent> "<name>" [--cwd <path>]
  page context use <agent> "<name>"
  page context rename <agent> "<old>" "<new>"
  ```

### 2.3 In-Process Control Plane (`control-bridge.ts` + Unix Domain Sockets)

Once an agent runs as a persistent Pi session, external callers (humans in another terminal, sibling agents on the same machine, alarms, webhook listeners, and workload loops like `gh loop`) communicate with it through three first-class control verbs—`page steer`, `page follow`, and `page interrupt`—over a per-agent Unix domain socket (`<profile>/<agent>/.control.sock` via Node's built-in `node:net`).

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
  - **Queue-clearing flag (`--cancel` / `--clear-queue`):** Cancels the in-flight request **and** flushes all pending queued items (returning `{ aborted: true, cancelled: true }` to their `--await` callers) before running the interrupt message. _(Exact flag name—e.g. `--cancel` vs `--clear-queue`—to be finalized during Phase 1 implementation.)_
  - With `--await`, blocks until the interrupting run settles and returns its response + telemetry.

All three commands accept `--await`, `--context "<name>"`, and `--json` (`{ ok, aborted, assistantText, hadToolUse, hadEdit }`). When `--context "<name>"` is supplied, the bridge ensures the intended named context is active before delivering the message.

#### Why Option 2 Queueing for Sequential Requests

A critical design choice is how multiple concurrent requests behave—especially when `--await` is used:

- **Rejected (Option 1 — Shared Run / Batch Settle):** Injecting multiple incoming `--await` requests into the _same_ active Pi run and resolving all callers simultaneously when `agent_settled` fires. This bleeds unrelated callers together (e.g., an alarm and a `gh loop` tick would both receive the same merged response).
- **Chosen (Option 2 — Internal FIFO Turn Queue):**
  - `control-bridge.ts` maintains an internal **FIFO request queue** for `follow` (and any queued turns).
  - Only one queued request runs at a time. Each waits for the active run to reach `agent_settled` **and** finish any post-settlement compaction triggered by `auto-compact.ts` (`ctx.isIdle()`), then returns **that specific request's isolated response and telemetry** to its caller before popping and starting the next queued item.
  - If a waiting CLI client disconnects (e.g., `Ctrl+C`) before its queued request begins, the bridge drops that request cleanly instead of executing orphaned work.

### 2.4 Extracting `gh loop` as an External Plugin

With `page follow --await` (and `steer`/`interrupt`) and named contexts in place, the GitHub collaboration loop (`gh loop`) no longer needs to live inside the Pi process supervisor:

- **`page start <agent> [--context "<name>"]`** starts the agent's Pi session with `auto-compact.ts` and `control-bridge.ts` loaded. It has **zero GitHub or project coupling**.
- **`gh loop`** (`page loop gh <agent> <repo-or-alias>`, or an external CLI app calling `page`) becomes a simple, decoupled loop that:
  1. Ensures the context `"GitHub: <owner>/<repo>"` exists (pointing at the agent's repo clone `cwd`).
  2. Polls `preflight.js` (`checkBacklogAvailability`), handling rate limits and empty/busy backoffs.
  3. Sends `page follow <agent> --context "GitHub: <owner>/<repo>" --await --json "<prompt>"`.
  4. Evaluates `progressGuard` on the returned in-process telemetry (backing off on idle spins _without_ wiping the session), waits cooldown, and loops.
- Taking a **green-field approach**: `page start` is not overloaded with backwards-compatible `<project>` shorthands that conflate starting an agent runtime with running a GitHub polling loop.

### 2.5 Declarative Agent Templates with Inheritance

To deploy different agent archetypes consistently without duplicating configuration:

- Templates live as YAML files (e.g., `unattended.yaml`, `gh-collaborator.yaml`, `assistant.yaml`) supporting `extends:` inheritance:
  - `unattended.yaml`: base unattended configuration (model defaults, thinking, `auto-compact` extension + thresholds, `control-bridge` extension, default workspace).
  - `gh-collaborator.yaml` (`extends: unattended`): adds the `coordinate` skill and GitHub collaborator standing guidance.
- **CLI overrides everything:** e.g. `page agents add Alpha --template gh-collaborator.yaml --model ... --thinking high`.
- Resolution precedence: `parent template(s) -> child template -> agent config -> instance config -> CLI flags`.

---

## 3. Phased Roadmap

### Phase 1: Control Plane, Named Contexts, and Extracted `gh loop`

1. **Named Contexts (`src/context/`, `page context`)**:
   - Store per-agent sessions under `<profile>/<agent>/sessions/`.
   - Manage context registry (`name`, `sessionFile`, `cwd`, `active`) using `"<Plugin Name>: <Instance Name>"` naming.
   - Implement `page context list|create|use|rename`.
2. **In-Process Bridge (`pi/extensions/control-bridge.ts`)**:
   - Unix domain socket server bound on `session_start` and cleaned up on `session_shutdown`.
   - Option 2 FIFO turn queue for `follow` resolving `--await` after `agent_settled` + post-compaction idle.
   - Support `steer`, `follow`, `interrupt` (surgical vs `--cancel` / `--clear-queue`), `switchSession`, and `status`, returning assistant text and in-process tool/edit/abort telemetry.
3. **CLI Commands (`page start`, `page steer`, `page follow`, `page interrupt`)**:
   - `page start <agent> [--context "<name>"]` launches the persistent interactive Pi session without requiring a GitHub project.
   - `page steer <agent> "<msg>"` (real-time mid-turn redirect), `page follow <agent> "<msg>"` (FIFO-queued sequential turn), and `page interrupt <agent> "<msg>"` (abort + queue-jump, with optional `--cancel` / `--clear-queue`), all supporting `--await`, `--context`, and `--json`.
4. **Extract `gh loop` (`page loop gh`)**:
   - Move `preflight.js` + backoff + `progressGuard` into a decoupled `gh` loop command/plugin driving the agent via `page follow --context "GitHub: <owner>/<repo>" --await --json`.
   - Remove per-task/per-spin session deletion (`isNewTask` / `forceFreshSession` session resets) and `.jsonl` scraping (`SessionActivityProbe`).

### Phase 2: Agent Templates & Generalized Workspaces

1. **YAML Template Engine (`src/config/template.js`)**:
   - Support template files with `extends:` inheritance for `model`, `thinking`, `compaction`, `skills`, `extensions`, `workdir`, `setup`, and `env`.
   - Update `page agents add` and `page start` so CLI flags override template and agent defaults.
2. **Skill Provisioning**:
   - Generalize skill provisioning beyond `coordinate` so templates declare which skills are installed/exposed to an agent.
3. **Control Plane Inspection**:
   - Add convenience commands for operators and plugins (e.g., inspecting queue depth, active context, or retrieving an agent's last response).

### Phase 3: Capability Packs (Skills + CLIs)

1. **Timers / Alarms**:
   - Simple skill + CLI patterns (from lightweight `sleep` + `page steer` to optional persistent/cancellable timers).
2. **Memory**:
   - Skill + file/CLI-backed persistent memory in `<profile>/<agent>/memory/` so assistant agents retain long-term facts across compactions and contexts.
3. **External Messaging & Event Bridges (WhatsApp, Email, Webhooks)**:
   - Thin external listeners/CLIs enforcing strict sender allowlists that translate trusted incoming events into `page steer --context "<Plugin>: <Instance>"` calls.
