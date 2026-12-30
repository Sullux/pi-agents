const { resolveRoomsConfig, toSlug } = require('./config')
const { RoomStore, DEFAULT_MAX_BYTES } = require('./store')
const {
  routerStatus,
  runRoomRouterForeground,
  startRouterBackground,
  stopRouter,
} = require('./router')

const parseArgs = (argv = []) => {
  const positionals = []
  const flags = {}
  let i = 0
  while (i < argv.length) {
    const a = argv[i]
    if (a === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (a.startsWith('--')) {
      const k = a.slice(2)
      if (k.includes('=')) {
        const idx = k.indexOf('=')
        flags[k.slice(0, idx)] = k.slice(idx + 1)
        i += 1
      } else if (
        ['json', 'foreground', 'ask-human', 'help'].includes(k) ||
        i + 1 >= argv.length ||
        argv[i + 1].startsWith('--')
      ) {
        flags[k] = true
        i += 1
      } else {
        flags[k] = argv[i + 1]
        i += 2
      }
    } else if (a === '-h') {
      flags.help = true
      i += 1
    } else {
      positionals.push(a)
      i += 1
    }
  }
  return { positionals, flags }
}

const helpText = () =>
  [
    'Usage: rooms <command> [options]',
    '',
    'Commands:',
    '  create "<title>" [--id <slug>] --members <a,b,...>',
    '  say <roomId> [--to <a,b|*>] [--from <sender>] [--ask-human] "<text>"',
    '  list',
    '  read <roomId> [--limit <n>]',
    '  pull <roomId> --agent <slug> [--max-bytes <n>]',
    '  members add <roomId> <agent...>',
    '  pause <roomId>',
    '  resume <roomId>',
    '  router start|stop|status [--foreground]',
  ].join('\n')

const runCli = async (
  argv = [],
  {
    stdout = (s) => process.stdout.write(`${s}\n`),
    stderr = (s) => process.stderr.write(`${s}\n`),
    env = process.env,
  } = {},
) => {
  const { positionals, flags } = parseArgs(argv)
  const cmd = positionals[0]
  if (!cmd || flags.help || cmd === 'help') {
    stdout(helpText())
    return 0
  }

  const config = resolveRoomsConfig({
    dirFlag: typeof flags.dir === 'string' ? flags.dir : null,
    eventsDirFlag:
      typeof flags['events-dir'] === 'string' ? flags['events-dir'] : null,
    profileFlag: typeof flags.profile === 'string' ? flags.profile : null,
    endpointFlag: typeof flags.endpoint === 'string' ? flags.endpoint : null,
    tokenFlag: typeof flags.token === 'string' ? flags.token : null,
    env,
  })

  if (cmd === 'router') {
    const sub = positionals[1] || 'status'
    if (sub === 'status') {
      const st = routerStatus({ config })
      stdout(
        flags.json
          ? JSON.stringify(st, null, 2)
          : `Rooms router: ${st.running ? `running (pid ${st.pid})` : 'stopped'}`,
      )
      return 0
    }
    if (sub === 'stop') {
      const res = stopRouter({ config })
      stdout(
        flags.json
          ? JSON.stringify(res, null, 2)
          : res.stopped
            ? `Stopped rooms router (pid ${res.pid})`
            : 'Rooms router is not running.',
      )
      return 0
    }
    if (sub === 'start') {
      if (flags.foreground) {
        await runRoomRouterForeground({
          config,
          from: typeof flags.from === 'string' ? flags.from : 'now',
          stdout: (s) => process.stdout.write(s),
          stderr: (s) => process.stderr.write(s),
        })
        return 0
      }
      const res = await startRouterBackground({ config })
      stdout(
        flags.json
          ? JSON.stringify(res, null, 2)
          : `Rooms router started (pid ${res.pid || 'unknown'})`,
      )
      return 0
    }
    stderr(`Unknown router subcommand: ${sub}`)
    return 1
  }

  const store = RoomStore({ config })
  try {
    if (cmd === 'create') {
      const title = positionals.slice(1).join(' ').trim()
      if (!title) {
        stderr('Usage: rooms create "<title>" --members aria,coder')
        return 1
      }
      const members =
        typeof flags.members === 'string'
          ? flags.members
              .split(',')
              .map((m) => m.trim())
              .filter(Boolean)
          : []
      const room = await store.createRoom({
        id: typeof flags.id === 'string' ? flags.id : null,
        title,
        members,
        createdBy:
          typeof flags.from === 'string'
            ? flags.from
            : env.PAGE_AGENT || 'human',
      })
      stdout(
        flags.json
          ? JSON.stringify(room, null, 2)
          : `Room '${room.id}' (${room.title}) members: ${room.members.join(', ') || '(none)'}`,
      )
      return 0
    }

    if (cmd === 'say') {
      const roomId = positionals[1]
      const text = positionals.slice(2).join(' ').trim()
      if (!roomId || !text) {
        stderr('Usage: rooms say <roomId> [--to a,b] [--ask-human] "<text>"')
        return 1
      }
      const to =
        typeof flags.to === 'string'
          ? flags.to
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : []
      const from =
        typeof flags.from === 'string'
          ? flags.from
          : toSlug(env.PAGE_AGENT || '') || 'human'
      const res = await store.postMessage({
        roomId,
        from,
        to,
        text,
        askHuman: Boolean(flags['ask-human']),
      })
      stdout(
        flags.json
          ? JSON.stringify(res, null, 2)
          : `Posted to '${res.roomId}' (${res.messageId})`,
      )
      return 0
    }

    if (cmd === 'list') {
      const rooms = await store.listRooms()
      if (flags.json) {
        stdout(JSON.stringify(rooms, null, 2))
        return 0
      }
      if (!rooms.length) {
        stdout('No rooms.')
        return 0
      }
      stdout(
        rooms
          .map(
            (r) =>
              `${r.paused ? '[PAUSED] ' : ''}${r.id}  "${r.title}"  members:${r.members.join(',')}  msgs:${r.messageCount}`,
          )
          .join('\n'),
      )
      return 0
    }

    if (cmd === 'read') {
      const roomId = positionals[1]
      if (!roomId) {
        stderr('Usage: rooms read <roomId> [--limit 50]')
        return 1
      }
      const limit = Number(flags.limit || 50)
      const msgs = await store.listMessages(roomId, { limit })
      if (flags.json) {
        stdout(JSON.stringify(msgs, null, 2))
        return 0
      }
      if (!msgs.length) {
        stdout(`No messages in '${roomId}'.`)
        return 0
      }
      stdout(
        msgs
          .map((m) => {
            const toTag = m.to?.length ? ` -> ${m.to.join(',')}` : ''
            return `${m.from}${toTag}: ${m.text}`
          })
          .join('\n'),
      )
      return 0
    }

    if (cmd === 'pull') {
      const roomId = positionals[1]
      const agent = typeof flags.agent === 'string' ? flags.agent : ''
      if (!roomId || !agent) {
        stderr('Usage: rooms pull <roomId> --agent <slug> [--max-bytes 12000]')
        return 1
      }
      const maxBytes = Number(flags['max-bytes'] || DEFAULT_MAX_BYTES)
      const res = await store.pullUnread({ roomId, agent, maxBytes })
      stdout(flags.json ? JSON.stringify(res) : res.message || '')
      return 0
    }

    if (cmd === 'members' && positionals[1] === 'add') {
      const roomId = positionals[2]
      const members = positionals.slice(3)
      const room = await store.addMembers({ roomId, members })
      stdout(
        flags.json
          ? JSON.stringify(room, null, 2)
          : `Room '${room.id}' members: ${room.members.join(', ')}`,
      )
      return 0
    }

    if (cmd === 'pause' || cmd === 'resume') {
      const roomId = positionals[1]
      if (!roomId) {
        stderr(`Usage: rooms ${cmd} <roomId>`)
        return 1
      }
      const by = toSlug(env.PAGE_AGENT || '') || 'human'
      const res =
        cmd === 'pause'
          ? await store.pauseRoom({ roomId, by })
          : await store.resumeRoom({ roomId, by })
      stdout(
        flags.json
          ? JSON.stringify(res, null, 2)
          : `Room '${res.roomId}' ${res.paused ? 'paused' : 'resumed'}.`,
      )
      return 0
    }

    stderr(`Unknown command: ${cmd}`)
    return 1
  } finally {
    store.close()
  }
}

module.exports = {
  runCli,
  parseArgs,
}
