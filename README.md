# @sullux/page

> Autonomous runtime, control plane, and skill ecosystem for persistent **Pi** agents.

`page` turns Pi into a persistent, controllable agent runtime. Agents run as long-lived interactive Pi sessions with named contexts, declarative YAML template inheritance, computed multi-root `AGENTS.md` prompts, and an in-process Unix-socket control plane (`steer`, `follow`, `interrupt`), allowing operators, sibling agents, scheduled timers, event bridges, and external skills (like `skills/coordinate`) to drive them cleanly without respawning processes or dropping session memory.

---

## Core Philosophy

- **Long-Lived Interactive Pi Sessions**: Agents stay alive in interactive Pi TUI mode with full conversation continuity, mid-run `turn_end` auto-compaction (`auto-compact.ts`), and computed multi-root `AGENTS.md` prompts (`context-roots.ts`).
- **First-Class Named Contexts**: Each workload or role gets an explicit, durable session (following `"<Plugin Name>: <Instance Name>"`, e.g., `"GitHub: Sullux/pitcairn-portal"` or `"Email: sullux@gmail.com"`), stored per agent so long-term project memory persists across tasks.
- **In-Process Control Plane**: A bundled Pi extension (`control-bridge.ts`) exposes a per-agent Unix domain socket for real-time course correction (`page steer`), sequentially queued turns (`page follow`), preemption (`page interrupt`), and live inspection (`page inspect`, `page last`), with `--await` returning isolated settled responses and in-process telemetry.
- **Decoupled Skill Packs (`skills/`)**: Domain capabilities—GitHub multi-agent coordination (`skills/coordinate`), event-sourced SQLite timers (`skills/timer`), and FTS5 long-term memory (`skills/memory`)—live as self-contained skills + CLIs with soft companion dependencies, keeping `page` core minimal and general-purpose.
- **Physical Workspace Isolation & Profiles**: Workspaces are partitioned into profiles (`personal`, `work`), each with its own filesystem root, credentials, YAML templates, agent homes (`PAGE_AGENT_HOME`), and sessions.

---

## Quick Start

### 1. Installation

Install globally via `npm` or `yarn`:

```bash
npm install -g @sullux/page
# or
yarn global add @sullux/page
```

### 2. Configure a Profile

Profiles keep personal projects and client/work repositories partitioned with their own API keys and workspace roots:

```bash
# Register your primary workspace directory
page profiles add personal ~/agents

# Set as default active profile
page use personal
```

### 3. Register Agents (with YAML Templates)

Add one or more agents to the active profile using built-in (`base`, `unattended`, `assistant`, `gh-collaborator`) or custom YAML templates:

```bash
page agents add Alpha --template gh-collaborator --thinking low
page agents add Bravo --template assistant --model anthropic:claude-3-5-sonnet-latest
```

Install bundled skills globally or per-agent via symlinks (kept current on `page update`), or bring your own skills in `~/.agents/skills/`:

```bash
page skills install --all -g
page skills list
```

Inspect or update cascaded settings at any time:

```bash
page set Alpha thinking high
page settings ls Alpha -a --model openai/gpt-5
```

### 4. Start a Persistent Agent & Drive It

Start an agent in its own terminal (no GitHub project required):

```bash
# Terminal 1: start Alpha in its default workspace (or a named context)
page start Alpha
# Or start directly in a named context:
page start Alpha --context "GitHub: Sullux/pitcairn-portal" --cwd ~/agents/Alpha/pp
```

From any other terminal, script, or skill, control the running agent:

```bash
# Queue an isolated turn and wait for the settled response
page follow Alpha --await "Review the open pull requests and summarize blockers"

# Redirect an in-flight turn in real time after its active tool call finishes
page steer Alpha "Also check test/cli/ for coverage gaps"

# Abort the active run and jump immediately to an urgent instruction
page interrupt Alpha --await "Stop current work and check git status"

# Abort the active run AND clear any queued follow-ups
page interrupt Alpha --cancel "Stand down"
```

### 5. Use Bundled Skill Packs (`coordinate`, `timer`, `memory`, `email`, `events`)

Skills are self-contained under `skills/` (and also installable standalone via `npx skills add Sullux/pi-agents --skill <name>`):

```bash
# Terminal 1: run an agent in a GitHub repo context
page start Alpha --context "GitHub: Sullux/pitcairn-portal" --cwd ~/agents/Alpha/pp

# Terminal 2: run the decoupled GitHub collaboration loop from skills/coordinate
node ~/.agents/skills/coordinate/scripts/gh-loop.js Alpha Sullux/pitcairn-portal --cwd ~/agents/Alpha/pp

# Schedule an event-sourced reminder, cron, or bus event via skills/timer (backed by schedules-plugin on the events daemon)
node ~/.agents/skills/timer/scripts/timer.js set --in 15m --follow Alpha --msg "Check CI status"

# Store and search long-term facts via skills/memory (snippet-first, temporal --walk/--around;
# agents using --template assistant also get automatic memory-bridge recall, episode capture, and compaction distillation)
node ~/.agents/skills/memory/scripts/memory.js record "Deploy via ./deploy.sh" --key deploy.cmd --tags deploy
node ~/.agents/skills/memory/scripts/memory.js search "deploy" --key anchor-id --walk -1d

# Watch IMAP email (or coms.db), isolate untrusted triage, search FTS5 archive, create native Drafts, and mirror to events
node ~/.agents/skills/email/scripts/email.js watch --agent Alpha
node ~/.agents/skills/email/scripts/email.js sync --events

# Emit, query, message agents (coms), and subscribe to profile-scoped UDS/SSE events
node ~/.agents/skills/events/scripts/events.js daemon start
node ~/.agents/skills/events/scripts/events.js hooks add --for-agent Alpha --context "Agent Inbox"
node ~/.agents/skills/events/scripts/events.js msg --to Alpha --from Beta "Please review PR #42"
node ~/.agents/skills/events/scripts/events.js router start
```

To check on active agents or stop one remotely:

```bash
page status
page stop Alpha
```

---

## CLI Reference

### Global Options

```bash
page --help                                    # Show command help
page --version                                 # Show current version
page -p, --profile <name>                      # Run command under a specific profile
page update                                    # Upgrade page to the latest release
```

### Session Management (`page start`, `page status`, `page stop`)

```bash
page start <agent> [--context <name>] [--cwd <dir>]  # Start persistent interactive agent session
page stop <agent> [--kill]                           # Stop an active agent session (SIGTERM/SIGKILL)
page status [context]                                # Display active sessions (PID, status, uptime, runtime)
```

### Control Commands (`page steer`, `page follow`, `page interrupt`, `page inspect`, `page last`)

```bash
page steer <agent> "<msg>" [--await] [--context "<name>"] [--json]
  # Real-time mid-turn redirect (or immediate start if idle)

page follow <agent> "<msg>" [--await] [--context "<name>"] [--json]
  # FIFO-queued sequential turn; with --await, blocks until this isolated turn settles

page interrupt <agent> ["<msg>"] [--cancel|--clear-queue] [--await] [--context "<name>"] [--json]
  # Abort active run and preempt queue (default: surgical; --cancel flushes queued items)

page inspect <agent> [--json]                  # Inspect live bridge status, queue depth, and last result
page last <agent> [--json]                     # Print the last settled assistant response
```

### Settings & Templates (`page set`, `page settings ls`)

```bash
page set <agent> <key> <value>                 # Update agent YAML setting (e.g., thinking, skills +foo, compaction.thresholdTokens)
page settings ls [<agent>] [-a] [overrides...] # Show resolved settings (or -a full inheritance & override lineage)
```

### Named Contexts (`page context`)

```bash
page context list <agent> [--json]             # List named contexts for an agent (* marks active)
page context create <agent> "<name>" [--cwd <dir>]   # Create a persistent named context
page context use <agent> "<name>"              # Activate context (live-switches if same cwd)
page context rename <agent> "<old>" "<new>"    # Rename an existing context
```

### Skills Management (`page skills`)

```bash
page skills list [--agent <name>] [--json]     # List bundled and installed skills with symlink targets
page skills install <name|path|--all> [-g | --agent <name>] [--force]
  # Symlink bundled or local skills globally (~/.agents/skills), per-profile, or per-agent
page skills remove <name> [-g | --agent <name>] [--force]
  # Remove an installed skill symlink
```

### Profile Management (`page profiles`, `page use`)

```bash
page profiles list                             # List all registered profiles (* marks active)
page profiles add <name> <path>                # Register a profile root directory
page profiles show [name]                      # Inspect profile paths and details
page profiles remove <name>                    # Unregister profile (leaves files intact)
page use <name>                                # Switch persistent active profile
```

### Agent Management (`page agents`)

```bash
page agents list                               # List agents in active profile
page agents add <name> [--template <t>] [--model M] [--thinking T] [--home <dir>]
page agents show <name>                        # Show agent raw & resolved settings
```

### Environment (`page env`)

```bash
page env show <agent>                          # Print resolved environment variables for an agent
```

---

## Architecture & Roadmap

- For the existing 4-tier configuration matrix, coordination protocol rules, and workspace layout, see [ARCHITECTURE.md](./ARCHITECTURE.md).
- For the ongoing evolution plan (Phase 1 control plane & contexts, Phase 2 YAML templates with inheritance, Phase 3 capability packs), see [NEXT.md](./NEXT.md).

---

## License

This project is licensed under the [MIT License](./LICENSE).

---

## Disclaimer

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
