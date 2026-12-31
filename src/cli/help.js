const printHelp = (sink = console.log) => {
  sink(`
Usage: page <noun-path> <verb> [args...] [flags]

Global Flags:
  -p, --profile <slug>               Target a specific profile (default: active profile)
      --json                         Emit machine-readable JSON (NDJSON for streaming)

Profiles:
  profiles list                      List registered profiles (* marks active)
  profiles add <name> <path>         Register a profile root directory
  profiles.<slug> get                Show profile metadata and settings
  profiles.<slug> use                Set active persistent profile
  profiles.<slug> set <yaml>         Merge settings into profile.yaml
  profiles.<slug> unset <key...>     Remove profile setting overrides
  profiles.<slug> remove             Unregister profile

Templates:
  templates list                     List available templates
  templates.<slug> get               Inspect template YAML

Groups & Shared Resources:
  groups list                        List profile/global groups
  groups add "<name>"                Create a new group folder + group.yaml
  groups sync                        Sync all agent resource & skill symlinks
  groups.<slug> get|set|rename|remove
                                     Inspect, edit, rename, or delete a group
  resources list                     List registered logical resources
  resources set <name> <path>        Map logical resource name to a disk path
  resources remove <name>            Unregister a logical resource

Agents:
  agents list [--running] [--for <agent>|--all]
                                     List registered agents with identity & live runtime state
  agents add <id-or-name> [yaml]     Register an agent (--name, --description, --discoverable, --peers, --template, --model, --thinking, --home)
  agents.<slug> get [--lineage|-a]   Show agent config, identity, contexts, skills, and live status
  agents.<slug> peers                List peer agents <slug> is authorized to discover & contact
  agents.<slug> set <yaml>           Merge YAML overrides into agent config
  agents.<slug> unset <key...>       Remove agent config overrides
  agents.<slug> remove [--purge]     Unregister agent (--purge removes agent home)
  agents.<slug>.env get|set|unset    Inspect or edit agent env variables

Agent Runtime & Control:
  agents.<slug> enable|disable       Enable/disable wake-on-message (disable also sleeps agent)
  agents.<slug> start                Pre-warm detached session (--interactive|-i for TTY)
  agents.<slug> stop [--kill]        Put an awake agent session to sleep (SIGTERM / SIGKILL)
  agents.<slug> reset [--cwd <path>] Rotate to a fresh .jsonl session (keeps history logs)
  agents.<slug> sync                 Re-sync group resource and skill symlinks
  agents.<slug> status               Live runtime + bridge queue status
  agents.<slug> follow "<msg>"       Queue sequential turn (auto-wakes if enabled; --context, --await)
  agents.<slug> steer "<msg>"        Steer active turn mid-flight (auto-wakes if enabled; --context, --await)
  agents.<slug> interrupt ["<msg>"]  Abort active turn (& wake/preempt if msg given; --cancel, --await)
  agents.<slug> last                 Print last settled assistant response

Contexts & Session Logs (turns/read/search/tail also work directly on agents.<slug>):
  agents.<slug>.contexts list        List contexts for an agent
  agents.<slug>.contexts add "<t>"   Create context (--cwd <path>, --use)
  agents.<slug>.contexts.<ctx> get   Show context metadata and turn/entry counts
  agents.<slug>.contexts.<ctx> use   Activate and live-switch running agent
  agents.<slug>.contexts.<ctx> set   Update context metadata (e.g. title, cwd)
  agents.<slug>.contexts.<ctx> remove [--purge]
  agents.<slug>.contexts.<ctx> turns [-n <limit>] [--offset <n>] [--from-start]
  agents.<slug>.contexts.<ctx> read  [--turn <id|idx|range>] [--lines <a..b>]
  agents.<slug>.contexts.<ctx> search "<query>" [--role <r>] [-n <limit>]
  agents.<slug>.contexts.<ctx> tail  [-n <count>] [-f|--follow]

Skills:
  skills list                        List bundled & installed skills (global, profile)
  skills add <path|--all> [-g]       Symlink local path or all bundled skills
  skills.<slug> get                  Review skill SKILL.md, scripts, and install scopes
  skills.<slug> install [-g]         Symlink bundled skill into profile or global (-g)
  skills.<slug> remove [-g]          Remove installed skill symlink
  agents.<slug>.skills list|add|remove

Profile Services & Boot Autostart:
  services status                    Show profile service daemons & reboot autostart status
  services start|stop|restart [id]   Start, stop, or restart configured profile services
  services up [--foreground]         Bring up configured services (or supervise in foreground)
  services autostart enable|disable  Enable/disable OS boot autostart (systemd --user / launchd)

Utilities:
  tui                                Launch interactive terminal control plane
    [--agent <slug>] [--context <ctx>] [--plugin <id>]
  format                             Format .jsonl / NDJSON records from stdin
  update                             Self-update @sullux/page via npm
`)
}

module.exports = {
  printHelp,
}
