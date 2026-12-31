# Setting Up Profiles, Agents, Groups, and Integrations

## Configuration Cascade

Agent settings merge from outer to inner layers:

1. `templates/base.yaml` (enables the `page` skill and minimal runtime instructions)
2. `template` (e.g. `unattended`, `assistant`, `gh-collaborator`)
3. `<profile>/.page/profile.yaml` (profile defaults: model, thinking, env, skills)
4. `<profile>/.page/groups/<group>/group.yaml` (shared prompts, resources, skills, env, `discoverable`, `peers`)
5. `<profile>/.page/agents/<slug>.yaml` (per-agent identity and overrides)
6. CLI start flags (`--model`, `--thinking`, `--context`, `--cwd`)

Use `page agents.<slug> get --lineage` to inspect exactly where each setting came from.

## Registering Agents (ID/Slug, Given Name, Description)

Separate the technical slug from the given name when helpful:

```bash
page agents add oh1-alpha-assistant \
  --name "Alpha" \
  --description "Primary personal coordinator and triage assistant" \
  --template assistant \
  --model openai/gpt-5 \
  --thinking medium
```

- First argument (`oh1-alpha-assistant`) sets the canonical slug (`oh1-alpha-assistant.yaml`).
- `--name "Alpha"` sets the addressed/display name.
- `--description "..."` documents the agent's role for humans and authorized peers.

Update anytime with:

```bash
page agents.oh1-alpha-assistant set 'name=Alpha' 'description=Primary coordinator'
```

## Groups & Shared Resources

```bash
page resources set docs ~/Documents/shared-docs
page groups add "Engineering"
page groups.engineering set 'resources=[docs]' 'skills=[coordinate,memory]'
page agents.oh1-alpha-assistant set 'groups=[engineering]'
page groups sync
```

## Discovery & Peer Interaction Governance

Humans control who can discover and contact whom via two fields on **both agents and groups** (and profiles/templates):

- `discoverable: true | false` (default `true`): controls whether other agents see this agent in `page agents list` (when invoked by an agent). Explicit entries in a caller's `peers` can still reach a non-discoverable agent if wired by the human.
- `peers: [...]`: controls which peers an agent may discover and contact via `follow` / `steer` / `interrupt`:
  - unset/`[]`: all `discoverable` peers
  - `['*']`: all `discoverable` peers
  - `['groups']`: only `discoverable` peers that share at least one group
  - `['none']`: no peer agents
  - `['<slug>', ...]`: specific peer slugs (supports `!<slug>` to exclude)

Example — isolate an untrusted email-triage agent while letting `assistant` talk to a private `finops` group lead:

```bash
page agents.email-triage set discoverable=false 'peers=[none]'
page groups.finops set discoverable=false 'peers=[groups]'
page agents.oh1-alpha-assistant set 'peers=[*,finops-lead]'
```

## Wake-on-Message & Sleep Lifecycle

- `enabled: true | false` (default `true`): When enabled, any prompt (`follow`, `steer`, `interrupt "<msg>"`, workflows, Telegram, rooms) wakes the agent if asleep. Disable/enable with `page agents.<slug> disable|enable`.
- `idleTimeout: 10m` (default `10m`, or `off`): Detached sessions automatically unload to sleep after inactivity while idle.

## Interactive Console (`page tui`) & Profile Services

For visual setup of agents, groups, templates, **Email**, **Telegram**, **Events** workflows, **Timers**, and live sessions:

```bash
page tui
```

Manage profile-wide background daemons (`events daemon`, `events router`, `telegram bridge`, `rooms router`) and reboot autostart in **Overview** (`page tui`) or via CLI:

```bash
page services status
page services start
page services autostart enable    # systemd --user (Linux) or launchd (macOS)
```
