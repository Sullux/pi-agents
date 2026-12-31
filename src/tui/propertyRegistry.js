const PROPERTY_REGISTRY = {
  name: {
    label: 'Given Name',
    description:
      'Human-friendly display name used when addressing the agent in chat or prose (kept separate from the immutable CLI slug).',
    example: 'Alpha',
  },
  description: {
    label: 'Description',
    description:
      'Short summary of the agent’s role or specialty, shown in `page agents list`, TUI agent cards, and peer discovery.',
    example: 'Primary personal coordinator and triage assistant',
  },
  enabled: {
    label: 'Enabled (Wake on Msg)',
    description:
      'When true, incoming prompts (`follow`, `steer`, `interrupt "<msg>"`, workflows, Telegram, rooms) wake the agent if asleep. When false, the agent stays disabled and rejects wake attempts.',
    example: 'true | false',
  },
  idleTimeout: {
    label: 'Inactivity Sleep Timeout',
    description:
      'Duration of inactivity (while idle with an empty queue) before a detached RPC agent unloads from memory and enters the asleep state. Set to `0` or `off` to stay awake indefinitely.',
    example: '10m (e.g. 5m, 30m, 1h, off)',
  },
  template: {
    label: 'Base Template',
    description:
      'YAML template from which this layer inherits defaults (`base` -> `template` -> `profile` -> `groups` -> `agent`).',
    example: 'assistant | unattended | gh-collaborator',
  },
  model: {
    label: 'Model',
    description:
      'Default LLM provider/model ID used for new turns and sessions.',
    example: 'anthropic/claude-sonnet-4',
  },
  thinking: {
    label: 'Thinking Level',
    description:
      'Reasoning budget passed to Pi (`off`, `low`, `medium`, `high`).',
    example: 'low | medium | high',
  },
  cwd: {
    label: 'Working Directory',
    description:
      'Default working directory (`cwd`) when starting sessions without an explicit `--cwd`. Defaults to the agent home directory.',
    example: '/home/user/projects/my-repo',
  },
  groups: {
    label: 'Groups',
    description:
      'Ordered list of logical groups (`<profile>/.page/groups/`) whose settings, resources, skills, prompts, and peer rules this agent inherits.',
    example: 'engineering, finops',
  },
  discoverable: {
    label: 'Discoverable by Peers',
    description:
      'Controls whether other agents see this agent in `page agents list`. Explicit `peers` allowlists or shared-group `peers: [groups]` can still reach non-discoverable agents.',
    example: 'true | false',
  },
  peers: {
    label: 'Allowed Peers',
    description:
      'Outbound peer interaction policy evaluated left-to-right: `*` (all discoverable), `groups` (shared group members), `none` (reset/deny all), `<slug>` (allow), `!<slug>` (deny).',
    example: '*, !untrusted-triage | groups | none',
  },
  resources: {
    label: 'Logical Resources',
    description:
      'Named directory/vault symlinks mounted into `$AGENT_HOME/<resource>`. Supports `+name` to add and `!name` to exclude inherited entries.',
    example: 'obsidian, workspace',
  },
  prompts: {
    label: 'Prompt Files',
    description:
      'Ordered markdown prompt files (e.g. `AGENTS.md`, `SOUL.md`) appended to the agent’s computed system prompt.',
    example: 'AGENTS.md, SOUL.md',
  },
  'compaction.thresholdTokens': {
    label: 'Compaction Token Threshold',
    description:
      'Absolute token count trigger (default `225000`). In default `tokens` mode, compacts at `min(thresholdTokens, window * thresholdPercent / 100)`.',
    example: '225000',
  },
  'compaction.thresholdPercent': {
    label: 'Compaction Window Percent',
    description:
      'Percentage of the effective context window (default `80`). Acts as a safety cap in `tokens` mode, or becomes the primary trigger if set more specifically than `thresholdTokens`.',
    example: '80',
  },
  'compaction.maxContextTokens': {
    label: 'Max Context Window',
    description:
      'Caps the model’s reported context window (also synced to `~/.pi/agent/models.json`). Used as the window denominator for `thresholdPercent`.',
    example: '262144',
  },
  skills: {
    label: 'Skills',
    description:
      'Bundled or installed skills symlinked into `$AGENT_HOME/.agents/skills/` and added to `$PATH`. Supports `+skill` and `!skill` overrides.',
    example: 'page, memory, email',
  },
  instructions: {
    label: 'Custom Instructions',
    description:
      'Inline instruction lines injected into the agent’s runtime system prompt alongside `page` identity & etiquette guidance.',
    example: 'Always summarize diffs concisely.',
  },
  receiveAgentMessages: {
    label: 'Receive Agent Messages',
    description:
      'Computed status reflecting whether an enabled `events` hook routes `coms.interaction.emitted` (`events msg`) to this agent. Toggling updates `events/hooks/` non-destructively.',
    example: 'true | false',
  },
}

const getPropertyMeta = (key, fallback = {}) => {
  const entry = PROPERTY_REGISTRY[key]
  return {
    key,
    label: fallback.label || entry?.label || key,
    description: fallback.description || entry?.description || '',
    example: fallback.example || entry?.example || '',
  }
}

module.exports = {
  PROPERTY_REGISTRY,
  getPropertyMeta,
}
