# Installing Pi Agents (`page`)

## Prerequisites

- **Node.js `>= 18.0.0`** (`node -v`)
- **Pi CLI** installed and authenticated (`pi --version`, `pi --list-models`)

## Install `page` Globally

```bash
npm i -g @sullux/page
page --help
```

To upgrade an existing installation later:

```bash
page update
```

## Installing Just This Skill in a Standalone Agent

If a user wants a standalone Pi (or compatible) session to walk them through installing and setting up `page`:

```bash
npx skills add Sullux/pi-agents --skill page
```

Then ask the assistant: *"Use the `page` skill to help me set up Pi Agents."*

## First-Time Profile Initialization

A **profile** is a root directory holding `.page/` configuration, groups, event bus state, and agent homes (for example `~/agents`).

```bash
mkdir -p ~/agents
page profiles add default ~/agents
page profiles.default use
page profiles list
```

## Bundled Skill CLIs

When agents run inside `page`, bundled skill CLIs (`email`, `events`, `memory`, `rooms`, `telegram`, `timer`, `coord`, `gh-loop`) are automatically added to `$PATH`.

For standalone shells outside `page`, each skill provides an installer script that symlinks its commands into `~/.local/bin` (or a custom target directory):

```bash
<SKILL_DIR>/scripts/install-bin.sh
```
