const defaultFs = require('node:fs')
const path = require('node:path')
const { resolveRoomsConfig } = require('./lib/config')
const { RoomStore } = require('./lib/store')
const {
  routerStatus,
  startRouterBackground,
  stopRouter,
} = require('./lib/router')

module.exports = ({ profileRoot, fs = defaultFs } = {}) => {
  const cfg = resolveRoomsConfig({
    ...(profileRoot
      ? {
          dirFlag: path.join(profileRoot, '.page', 'rooms'),
          eventsDirFlag: path.join(profileRoot, '.page', 'events'),
        }
      : {}),
  })
  const scriptPath = path.resolve(__dirname, 'scripts', 'rooms.js')

  let roomCount = 0
  if (cfg.dbPath && fs.existsSync(cfg.dbPath)) {
    const store = RoomStore({ config: cfg })
    try {
      const list = store.listRoomsSync ? store.listRoomsSync() : null
      if (Array.isArray(list)) {
        roomCount = list.length
      } else {
        const { DatabaseSync } = require('node:sqlite')
        const db = new DatabaseSync(cfg.dbPath, { readOnly: true })
        try {
          const row = db.prepare('SELECT COUNT(*) AS cnt FROM rooms').get()
          roomCount = Number(row?.cnt || 0)
        } finally {
          db.close()
        }
      }
    } catch {
      roomCount = 0
    } finally {
      try {
        store.close()
      } catch {}
    }
  }

  return [
    {
      id: 'rooms.router',
      name: 'Rooms Router',
      description: 'Delivers multi-agent room messages with coalesced follow',
      order: 35,
      dependsOn: ['events.daemon'],
      configured: roomCount > 0,
      configSummary: roomCount
        ? `${roomCount} room${roomCount === 1 ? '' : 's'}`
        : 'no rooms',
      logPath: cfg.routerLogPath,
      status: async () => {
        const st = routerStatus({ config: cfg, fs })
        return { running: Boolean(st.running), pid: st.pid || null }
      },
      start: async () => {
        const res = await startRouterBackground({
          config: cfg,
          scriptPath,
          fs,
        })
        return {
          started: Boolean(res.started || res.alreadyRunning),
          pid: res.pid || null,
        }
      },
      stop: async () => {
        const res = stopRouter({ config: cfg, fs })
        return { stopped: Boolean(res.stopped), pid: res.pid || null }
      },
    },
  ]
}
