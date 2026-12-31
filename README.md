# @sullux/page

> Autonomous runtime, control plane, and skill ecosystem for persistent **Pi** agents.

`page` turns Pi into a persistent, controllable agent runtime. Agents run as detached background Pi RPC daemons (or interactive TTY sessions with `-i`), with named contexts, declarative YAML template inheritance, computed multi-root `AGENTS.md` prompts, `.jsonl` session observability (`turns`, `read`, `search`, `tail`, `format`), and an in-process Unix-socket control plane (`steer`, `follow`, `interrupt`).

---

## Core Philosophy

- **Long-Lived Persistent Pi Sessions**: Agents run detached in the background by default via a lightweight `--mode rpc` supervisor (or interactive Pi TUI via `-i`), with full conversation continuity, mid-run `turn_end` auto-compaction (`auto-compact.ts`), and computed multi-root `AGENTS.md` prompts (`context-roots.ts`).
- **First-Class Named Contexts**: Each workload or role gets an explicit, durable session (slugified lowercase IDs with preserved titles, e.g., `github-sullux-pitcairn-portal` / `"GitHub: Sullux/pitcairn-portal"`), stored per agent so long-term project memory persists across tasks.
- **In-Process Control Plane**: A bundled Pi extension (`control-bridge.ts`) exposes a per-agent Unix domain socket for real-time course correction (`steer`), sequentially queued turns (`follow`), preemption (`interrupt`), and live inspection (`status`, `last`), with `--await` returning isolated settled responses and `--stream-events` streaming lifecycle events.
- **Composable `.jsonl` Observability**: Inspect any context—live or offline—via `turns`, `read`, `search`, Unix-style `tail [-f]`, and the standalone `page format` stdin filter, with universal `--json` (and NDJSON for streaming).
- **Decoupled Skill Packs (`skills/`)**: Domain capabilities—GitHub multi-agent coordination (`skills/coordinate`), event-sourced timers (`skills/timer`), FTS5 long-term memory (`skills/memory`), email (`skills/email`), and event bus (`skills/events`)—live as self-contained skills + CLIs.
- **Consistent `page <noun-path> <verb>` Grammar**: Collection nouns (`agents`, `profiles`, `skills`, `templates`) and dot-chained entity paths (`agents.<slug>`, `agents.<slug>.contexts.<ctx>`, `agents.<slug>.skills`) share uniform verbs (`list`, `add`, `get`, `set`, `unset`, `remove`).

---

## Quick Start (with an Existing Agent)

Already using Pi, Claude Code, Codex, or another coding agent? Copy and paste this prompt into your agent to have it install and configure Pi Agents (`page`) interactively for you:

```text
Install and configure @sullux/page (Pi Agents) for me:
1. Check if `page` is installed (`command -v page`); if not, install it globally with `npm install -g @sullux/page`.
2. Install the bundled `page` skill (`npx skills add Sullux/pi-agents --skill page` or `page skills add page -g`) and read its SKILL.md, INSTALL.md, and SETUP.md completely.
3. Walk me through creating or selecting a profile (`page profiles add ...`), creating my first agent(s) with distinct slugs, given names, and descriptions (`page agents add ...`), and optionally enabling groups or bundled skills (`email`, `telegram`, `rooms`, `events`, `memory`, `timer`, `coordinate`).
4. Verify setup with `page agents list` and show me how to open `page tui` or send my first prompt.
```

---

## Quick Start (Manual CLI)

### 1. Installation

```bash
npm install -g @sullux/page
# or
yarn global add @sullux/page
```

### 2. Configure a Profile

```bash
page profiles add personal ~/agents
page profiles.personal use
```

### 3. Register Agents & Skills

All entity names normalize to lowercase hyphenated slugs (`"Alpha PM"` → `alpha-pm`) with strict collision checks:

```bash
page agents add "Alpha PM" --template gh-collaborator --thinking low
page agents add Bravo --template assistant --model anthropic:claude-3-5-sonnet-latest

# Install bundled skills globally (-g) or per-profile
page skills add --all -g
page skills list

# Merge YAML overrides and inspect resolved settings + lineage
page agents.alpha-pm set 'thinking: high, compaction: { thresholdTokens: 200000 }'
page agents.alpha-pm get --lineage
```

### 4. Start a Persistent Agent & Drive It

```bash
# Start detached in the background (logs to <home>/agent.log), or add -i for interactive TTY
page agents.alpha-pm start
page agents.alpha-pm start --context github-sullux-pitcairn-portal --cwd ~/agents/alpha-pm/pp

# Queue an isolated turn and wait for the settled response
page agents.alpha-pm follow --await "Review the open pull requests and summarize blockers"

# Redirect an in-flight turn in real time
page agents.alpha-pm steer "Also check test/cli/ for coverage gaps"

# Abort the active run and preempt (--cancel also clears queued turns)
page agents.alpha-pm interrupt --await "Stop current work and check git status"
page agents.alpha-pm interrupt --cancel "Stand down"
```

### 5. Observe Contexts & Logs

```bash
# List agents with live state, PID, context, model, and queue depth
page agents list

# Walk turns, read specific turns/lines, or search history
page agents.alpha-pm turns
page agents.alpha-pm read --turn 3 --no-thinking
page agents.alpha-pm search "coverage"

# Unix-style tail (last N entries once by default; -f to follow live)
page agents.alpha-pm tail -n 20 -f
page agents.alpha-pm tail -f --json | page format --compact-tools

# Stop agent remotely
page agents.alpha-pm stop
```

---

## CLI Reference

Every command uses `page <noun-path> <verb> [args...] [flags]` (except standalone utilities `format`, `update`, `help`). Every read/list/status/stream command supports `--json`.

### Profiles & Templates

```bash
page profiles list
page profiles add <name> <path>
page profiles.<slug> get|use|remove
page profiles.<slug> set <yaml>
page profiles.<slug> unset <key...>

page templates list
page templates.<slug> get
```

### Agents, Config & Env

```bash
page agents list [--running] [--json]
page agents add <name> [yaml] [--template <t>] [--model <m>] [--thinking <t>] [--home <dir>]
page agents.<slug> get [--lineage|-a] [--json]
page agents.<slug> set <yaml>
page agents.<slug> unset <key...>
page agents.<slug> remove [--purge]
page agents.<slug>.env get|set|unset
```

### Agent Runtime & Control

```bash
page agents.<slug> start [--context <ctx>] [--cwd <dir>] [--interactive|-i]
page agents.<slug> stop [--kill]
page agents.<slug> status [--json]
page agents.<slug> follow "<msg>" [--context <ctx>] [--await] [--stream-events] [--json]
page agents.<slug> steer "<msg>" [--context <ctx>] [--await] [--json]
page agents.<slug> interrupt ["<msg>"] [--cancel|--clear-queue] [--context <ctx>] [--await] [--json]
page agents.<slug> last [--json]
```

### Contexts & Session Observability

```bash
page agents.<slug>.contexts list
page agents.<slug>.contexts add "<title>" [--cwd <dir>] [--use]
page agents.<slug>.contexts.<ctx> get|use|remove [--purge]
page agents.<slug>.contexts.<ctx> set <yaml>

# Also available directly on agents.<slug> to target the active context:
page agents.<slug>.contexts.<ctx> turns [-n <limit>] [--offset <n>] [--from-start]
page agents.<slug>.contexts.<ctx> read [--turn <id|idx|range>] [--lines <a..b>] [--no-thinking] [--compact-tools] [--full] [--plain]
page agents.<slug>.contexts.<ctx> search "<query>" [--role <r>] [-n <limit>]
page agents.<slug>.contexts.<ctx> tail [-n <count>] [-f|--follow] [--no-thinking] [--compact-tools] [--plain]

# Standalone stdin formatter:
cat session.jsonl | page format [--no-thinking] [--compact-tools] [--full] [--plain]
```

### Skills

```bash
page skills list
page skills add <path|--all> [-g] [--force]
page skills.<slug> get|install|remove [-g] [--force]
page agents.<slug>.skills list|add|remove [--symlink] [--force]
```

### Interactive TUI (`@sullux/tui`)

```bash
page tui [--agent <slug>] [--context <ctx>] [--plugin <id>]
page agents.<slug> tui
```

- **Hierarchical `Agents -> Menu -> Main -> Edit` UX**: Opens in the full-screen Agents & Profiles live wall (`a` summons it anywhere as a modal with 3-line telemetry + live session feed cards, `r` start/stop, `x` interrupt, `f` quick-follow). Highlighting menu items (`Live`, `Contexts`, `Logs`, `Config`, and skill plugins) live-previews them in Main; `Space`/`Enter` enters Main; `i` enters `EDIT`; `Esc` walks strictly outward (`EDIT -> Main -> Menu -> Agents`, or closes the `a` modal).
- **External Editor & Cascading Config (`Config` view)**: Inspect YAML cascade + `AGENTS.md` files and press `e`/`Space` to open in `$EDITOR` or a custom `editor: "zed %1"` in `<profile>/.page/tui/config.yaml`.
- **Skill TUI Plugins (`skills/<name>/tui/index.js`)**: Automatically discovered across active skills (configurable via `<profile>/.page/tui/config.yaml`) with adaptive 1-row/3-row badges, Kitty SVG + glyph icons, and scope-aware panels (`events`, `coordinate`, `email`, `telegram`, `timer`).

---

## Architecture & Roadmap

- See [ARCHITECTURE.md](./ARCHITECTURE.md) for the configuration cascade, control plane design, and workspace layout.
- See [NEXT.md](./NEXT.md) for upcoming transport bridges and ecosystem roadmap.

## License

MIT — see [LICENSE](./LICENSE).
