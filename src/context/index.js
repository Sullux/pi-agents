const { randomUUID } = require('node:crypto')
const path = require('node:path')
const defaultFs = require('node:fs')
const { ContextStore } = require('./store')

const ContextManager = ({
  fs = defaultFs,
  agentsRoot,
  uuid = randomUUID,
  now = Date.now,
} = {}) => {
  const store = ContextStore({ fs, agentsRoot })

  const list = (agent) => {
    const state = store.load(agent)
    return {
      active: state.active,
      contexts: Object.values(state.contexts),
    }
  }

  const get = (agent, name) => store.load(agent).contexts[name]

  const getActive = (agent) => {
    const state = store.load(agent)
    return state.active ? state.contexts[state.active] : undefined
  }

  const create = (agent, name, { cwd, sessionId, activate = false } = {}) => {
    const trimmed = String(name || '').trim()
    if (!trimmed) return { ok: false, error: 'Context name is required.' }

    const state = store.load(agent)
    if (state.contexts[trimmed]) {
      return {
        ok: false,
        error: `Context '${trimmed}' already exists for agent '${agent}'.`,
      }
    }

    const resolvedCwd = path.resolve(
      cwd || path.join(store.getAgentDir(agent), 'workspace'),
    )
    const id = sessionId || uuid()
    const ts = now()
    const sessionFile = store.ensureSessionFile({
      agent,
      sessionId: id,
      cwd: resolvedCwd,
      timestamp: new Date(ts).toISOString(),
    })

    const context = {
      name: trimmed,
      sessionId: id,
      sessionFile,
      cwd: resolvedCwd,
      createdAt: ts,
      updatedAt: ts,
    }

    const nextActive = activate || !state.active ? trimmed : state.active
    store.save(agent, {
      active: nextActive,
      contexts: { ...state.contexts, [trimmed]: context },
    })

    return { ok: true, context, active: nextActive === trimmed }
  }

  const ensure = (agent, name, { cwd, activate = false } = {}) => {
    const existing = get(agent, name)
    if (existing) {
      if (activate) use(agent, name)
      return { ok: true, context: existing, created: false }
    }
    const created = create(agent, name, { cwd, activate })
    return created.ok ? { ...created, created: true } : created
  }

  const use = (agent, name) => {
    const state = store.load(agent)
    const existing = state.contexts[name]
    if (!existing) {
      return {
        ok: false,
        error: `Context '${name}' not found for agent '${agent}'.`,
      }
    }
    const updated = { ...existing, updatedAt: now() }
    store.save(agent, {
      active: name,
      contexts: { ...state.contexts, [name]: updated },
    })
    return { ok: true, context: updated }
  }

  const rename = (agent, oldName, newName) => {
    const nextName = String(newName || '').trim()
    if (!nextName) return { ok: false, error: 'New context name is required.' }
    const state = store.load(agent)
    const existing = state.contexts[oldName]
    if (!existing) {
      return {
        ok: false,
        error: `Context '${oldName}' not found for agent '${agent}'.`,
      }
    }
    if (state.contexts[nextName]) {
      return {
        ok: false,
        error: `Context '${nextName}' already exists for agent '${agent}'.`,
      }
    }

    const { [oldName]: _removed, ...rest } = state.contexts
    const updated = { ...existing, name: nextName, updatedAt: now() }
    store.save(agent, {
      active: state.active === oldName ? nextName : state.active,
      contexts: { ...rest, [nextName]: updated },
    })
    return { ok: true, context: updated }
  }

  return {
    getSessionsDir: store.getSessionsDir,
    list,
    get,
    getActive,
    create,
    ensure,
    use,
    rename,
  }
}

module.exports = {
  ContextManager,
}
