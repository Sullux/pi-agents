---
name: page
description: Entry point for Pi Agents (page) — install, set up profiles/agents/groups/integrations, and interact with peer agents.
---

# Pi Agents (`page`)

Pi Agents (`page`) is a runtime and control plane for persistent, multi-context Pi agents organized by profiles, templates, groups, and event-sourced skills.

## Which Guide Should You Read?

Read the sibling file in this skill directory that matches your task:

- **Installing `page` for the first time** (or upgrading / checking prerequisites):
  read `<SKILL_DIR>/INSTALL.md`
- **Setting up profiles, agents, groups, templates, or integrations** (`email`, `telegram`, `events`, `rooms`, `memory`, `timer`, `coordinate`):
  read `<SKILL_DIR>/SETUP.md`
- **Running inside `page` and interacting with the runtime or other agents**:
  read `<SKILL_DIR>/INTERACT.md`

## Core Distinction: Agent ID (Slug) vs. Given Name

Every agent has both:
- **`slug` / ID** (e.g. `oh1-alpha-assistant`): lowercase identifier used in CLI commands (`page agents.oh1-alpha-assistant follow "..."`, `events msg --to oh1-alpha-assistant`).
- **`name`** (e.g. `Alpha`): the human/addressed given name used in conversation and group chats (`"Alpha, what is the status of..."`).
- **`description`**: concise summary of what the agent is responsible for.

Always know both when addressing or delegating to an agent.

## Quick Commands

```bash
page profiles list                     # Show registered profiles (* marks active)
page agents list [--running] [--json]  # Discover agents (respects discoverable/peers when run by an agent)
page agents.<slug> get                 # Inspect an agent's identity, settings, skills, and status
page agents.<slug> peers               # Inspect which peer agents <slug> may discover and contact
page agents.<slug> start | stop        # Start or stop a persistent background session
page agents.<slug> follow "<msg>"      # Queue a turn on an authorized agent
page tui                               # Launch the interactive terminal console
```
