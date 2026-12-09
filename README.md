# @sullux/page

> Autonomous runtime, control plane, and multi-agent orchestration for the **Pi Framework** and **GitHub Issues**.

`page` turns Pi into a persistent, controllable agent runtime. Agents run as long-lived interactive Pi sessions with named contexts and an in-process Unix-socket control plane (`steer`, `follow`, `interrupt`), allowing operators, sibling agents, scheduled tools, and external workload loops (like `page loop gh`) to drive them cleanly without respawning processes or dropping session memory.

---

## Core Philosophy

- **Long-Lived Interactive Pi Sessions**: Agents stay alive in interactive Pi TUI mode with full conversation continuity and automatic context compaction (`auto-compact.ts`), rather than spawning and tearing down per turn.
- **First-Class Named Contexts**: Each workload or role gets an explicit, durable session (following `"<Plugin Name>: <Instance Name>"`, e.g., `"GitHub: Sullux/pitcairn-portal"` or `"Email: sullux@gmail.com"`), stored per agent so long-term project memory persists across tasks.
- **In-Process Control Plane**: A bundled Pi extension (`control-bridge.ts`) exposes a per-agent Unix domain socket for real-time course correction (`page steer`), sequentially queued turns (`page follow`), and preemption (`page interrupt`), with `--await` returning isolated settled responses and in-process telemetry.
- **Decoupled Workload Plugins**: GitHub multi-agent swarming (`page loop gh`) is an external driver built on top of `page follow --await` and GitHub Issues coordination (`**CLAIM**`, `**RELEASE**`, `**REVIEW**`, `**DONE**`), leaving target repositories completely clean and unaware of `page`.
- **Physical Workspace Isolation & Profiles**: Workspaces are partitioned into profiles (`personal`, `work`), each with its own filesystem root, credentials, agent sessions, and dedicated per-agent git clones.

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

Add one or more agents to the active profile using built-in (`base`, `unattended`, `gh-collaborator`) or custom YAML templates:

```bash
page agents add Alpha --template gh-collaborator --thinking low
page agents add Bravo --template unattended --model anthropic:claude-3-5-sonnet-latest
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

### 5. Run the GitHub Collaboration Loop (`page loop gh`)

Enroll a repository (optional, or pass `owner/repo` directly) and launch the decoupled GitHub loop alongside your running agent:

```bash
# Enroll a project alias (optional)
page projects add Sullux/pitcairn-portal --alias pp

# Terminal 1: run the agent in its repo context
page start Alpha --context "GitHub: Sullux/pitcairn-portal" --cwd ~/agents/Alpha/pp

# Terminal 2: run the GitHub collaboration loop driving Alpha
page loop gh Alpha pp
# Or target a repository directly without pre-registering an alias:
page loop gh Alpha Sullux/pitcairn-portal
```

`page loop gh` polls GitHub preflight checks, honors rate limits and contention backoffs, and dispatches turns via `page follow Alpha --context "GitHub: Sullux/pitcairn-portal" --await --json`.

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

### Session Management (`page start`, `page status`, `page stop`, `page runners`)

```bash
page start <agent> [--context <name>] [--cwd <dir>]  # Start persistent interactive agent session
page stop <agent> [--kill]                           # Stop an active agent session (SIGTERM/SIGKILL)
page status [project]                                # Display active sessions (PID, status, liveness, uptime)
page runners                                         # Report running processes behind origin/main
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

### Workload Loops (`page loop`)

```bash
page loop gh <agent> <project-or-repo> [--cwd <dir>] [--steering "<msg>"] [--max-cycles <n>]
  # Run GitHub preflight/backoff/coordination loop driving an active agent via page follow
```

### Profile Management (`page profiles`, `page use`)

```bash
page profiles list                             # List all registered profiles (* marks active)
page profiles add <name> <path>                # Register a profile root directory
page profiles show [name]                      # Inspect profile paths and details
page profiles remove <name>                    # Unregister profile (leaves files intact)
page use <name>                                # Switch persistent active profile
```

### Project Management (`page projects`)

```bash
page projects list                             # List enrolled projects
page projects add <repo> [--alias A]           # Enroll a GitHub repo
page projects show <alias>                     # Show project details
page projects remove <alias>                   # Unenroll project from active profile
```

### Agent Management (`page agents`)

```bash
page agents list                               # List agents in active profile
page agents add <name> [--model M] [--thinking T]  # Register a new agent
page agents show <name>                        # Show agent details
```

### Environment (`page env`)

```bash
page env show <agent> <project>                # Print resolved environment variables
```

### Coordination Protocol (`page coord`)

```bash
page coord board [--repo <r>]                  # View open issues by status, owner, and files
page coord sync                                # View board, your claims, stale items, and hub tail
page coord claim <issue> [--plan P]            # Claim an issue (enforces scope non-collision)
page coord release <issue> "<reason>"          # Release active claim
page coord status <issue> "<text>"             # Post heartbeat progress update
page coord review <issue> --pr <n> "<verdict>" # Post PR/issue review verdict
page coord done <issue> [--pr <n>] [msg] [--force]  # Complete issue and mark done
page coord hub "<text>"                        # Post high-level sync to coordination hub
page coord hub --body-file <path>              # Post hub update from a markdown file
page coord provenance                          # Report active checkout and commit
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
