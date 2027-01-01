const { randomUUID } = require('node:crypto')
const path = require('node:path')
const defaultFs = require('node:fs')
const { ContextStore } = require('./store')
const { toSlug, assertNoSlugConflict } = require('../slug')

const normalizeState = (raw) => {
  const contexts = {}
  for (const [key, ctx] of Object.entries(raw?.contexts || {})) {
    if (!ctx || typeof ctx !== 'object') continue
    const title = ctx.title || ctx.name || key
    const slug = ctx.slug || toSlug(key) || toSlug(title)
    contexts[slug] = {
      ...ctx,
      slug,
      title,
      name: title,
    }
  }
  let active = raw?.active || null
  if (active && !contexts[active]) {
    const activeSlug = toSlug(active)
    if (contexts[activeSlug]) active = activeSlug
    else active = null
  }
  return { active, contexts }
}

const ContextManager = ({
  fs = defaultFs,
  agentsRoot,
  uuid = randomUUID,
  now = Date.now,
} = {}) => {
  const store = ContextStore({ fs, agentsRoot })

  const loadNormalized = (agent) => normalizeState(store.load(agent))

  const resolveKey = (state, ref) => {
    if (!ref) return null
    if (state.contexts[ref]) return ref
    const targetSlug = toSlug(ref)
    if (targetSlug && state.contexts[targetSlug]) return targetSlug
    for (const [slug, ctx] of Object.entries(state.contexts)) {
      if (ctx.title === ref || ctx.name === ref) return slug
    }
    return null
  }

  const list = (agent) => {
    const state = loadNormalized(agent)
    const activeCtx = state.active ? state.contexts[state.active] : null
    return {
      active: state.active,
      activeTitle: activeCtx?.title || null,
      contexts: Object.values(state.contexts),
    }
  }

  const get = (agent, ref) => {
    const state = loadNormalized(agent)
    const key = resolveKey(state, ref)
    return key ? state.contexts[key] : undefined
  }

  const getActive = (agent) => {
    const state = loadNormalized(agent)
    return state.active ? state.contexts[state.active] : undefined
  }

  const create = (agent, name, { cwd, sessionId, activate = false } = {}) => {
    const trimmed = String(name || '').trim()
    if (!trimmed) return { ok: false, error: 'Context name is required.' }

    const state = loadNormalized(agent)
    let slug
    try {
      slug = assertNoSlugConflict(Object.values(state.contexts), trimmed, {
        kind: 'context',
      })
    } catch (err) {
      return { ok: false, error: err.message }
    }

    const defaultWorkspace = path.join(store.getAgentDir(agent), 'workspace')
    const resolvedCwd = path.resolve(cwd || defaultWorkspace)
    if (!cwd && fs.mkdirSync) {
      fs.mkdirSync(resolvedCwd, { recursive: true })
    }
    const id = sessionId || uuid()
    const ts = now()
    const sessionFile = store.ensureSessionFile({
      agent,
      sessionId: id,
      cwd: resolvedCwd,
      timestamp: new Date(ts).toISOString(),
    })

    const context = {
      slug,
      title: trimmed,
      name: trimmed,
      sessionId: id,
      sessionFile,
      cwd: resolvedCwd,
      createdAt: ts,
      updatedAt: ts,
    }

    const nextActive = activate || !state.active ? slug : state.active
    store.save(agent, {
      active: nextActive,
      contexts: { ...state.contexts, [slug]: context },
    })

    return { ok: true, context, active: nextActive === slug }
  }

  const ensure = (agent, name, { cwd, activate = false } = {}) => {
    const existing = get(agent, name)
    if (existing) {
      if (activate) use(agent, existing.slug)
      return { ok: true, context: existing, created: false }
    }
    const created = create(agent, name, { cwd, activate })
    return created.ok ? { ...created, created: true } : created
  }

  const use = (agent, ref) => {
    const state = loadNormalized(agent)
    const key = resolveKey(state, ref)
    if (!key) {
      return {
        ok: false,
        error: `Context '${ref}' not found for agent '${agent}'.`,
      }
    }
    const existing = state.contexts[key]
    const updated = { ...existing, updatedAt: now() }
    store.save(agent, {
      active: key,
      contexts: { ...state.contexts, [key]: updated },
    })
    return { ok: true, context: updated }
  }

  const update = (agent, ref, patch = {}) => {
    const state = loadNormalized(agent)
    const key = resolveKey(state, ref)
    if (!key) {
      return {
        ok: false,
        error: `Context '${ref}' not found for agent '${agent}'.`,
      }
    }
    const existing = state.contexts[key]
    const nextTitle =
      patch.title !== undefined
        ? String(patch.title).trim()
        : patch.name !== undefined
          ? String(patch.name).trim()
          : existing.title
    if (!nextTitle) {
      return { ok: false, error: 'Context title cannot be empty.' }
    }

    let nextSlug = key
    if (nextTitle !== existing.title) {
      try {
        nextSlug = assertNoSlugConflict(
          Object.values(state.contexts),
          nextTitle,
          { excludeSlug: key, kind: 'context' },
        )
      } catch (err) {
        return { ok: false, error: err.message }
      }
    }

    const nextCwd =
      patch.cwd !== undefined ? path.resolve(String(patch.cwd)) : existing.cwd

    const { [key]: _removed, ...rest } = state.contexts
    const updated = {
      ...existing,
      slug: nextSlug,
      title: nextTitle,
      name: nextTitle,
      cwd: nextCwd,
      updatedAt: now(),
    }
    store.save(agent, {
      active: state.active === key ? nextSlug : state.active,
      contexts: { ...rest, [nextSlug]: updated },
    })
    return { ok: true, context: updated }
  }

  const rename = (agent, oldRef, newName) =>
    update(agent, oldRef, { title: newName })

  const remove = (agent, ref, { purge = false } = {}) => {
    const state = loadNormalized(agent)
    const key = resolveKey(state, ref)
    if (!key) {
      return {
        ok: false,
        error: `Context '${ref}' not found for agent '${agent}'.`,
      }
    }
    const target = state.contexts[key]
    const { [key]: _removed, ...rest } = state.contexts
    const remainingKeys = Object.keys(rest)
    const nextActive =
      state.active === key ? remainingKeys[0] || null : state.active
    store.save(agent, {
      active: nextActive,
      contexts: rest,
    })
    if (purge && target.sessionFile && fs.existsSync && fs.rmSync) {
      try {
        if (fs.existsSync(target.sessionFile)) {
          fs.rmSync(target.sessionFile, { force: true })
        }
      } catch {}
    }
    return { ok: true, context: target, active: nextActive }
  }

  const rotateSession = (agent, { cwd } = {}) => {
    const state = loadNormalized(agent)
    const active = state.active ? state.contexts[state.active] : null
    const targetSlug = active?.slug || 'default'
    const targetTitle = active?.title || active?.name || 'Default'
    const defaultWorkspace = path.join(store.getAgentDir(agent), 'workspace')
    const resolvedCwd = path.resolve(cwd || active?.cwd || defaultWorkspace)
    if (!cwd && !active?.cwd && fs.mkdirSync) {
      fs.mkdirSync(resolvedCwd, { recursive: true })
    }
    const id = uuid()
    const ts = now()
    const sessionFile = store.ensureSessionFile({
      agent,
      sessionId: id,
      cwd: resolvedCwd,
      timestamp: new Date(ts).toISOString(),
    })
    const context = {
      slug: targetSlug,
      title: targetTitle,
      name: targetTitle,
      sessionId: id,
      sessionFile,
      cwd: resolvedCwd,
      createdAt: active?.createdAt || ts,
      updatedAt: ts,
    }
    store.save(agent, {
      active: targetSlug,
      contexts: { ...state.contexts, [targetSlug]: context },
    })
    return {
      ok: true,
      rotated: true,
      previousSessionFile: active?.sessionFile || null,
      context,
    }
  }

  return {
    getSessionsDir: store.getSessionsDir,
    list,
    get,
    getActive,
    create,
    ensure,
    use,
    update,
    rename,
    remove,
    rotateSession,
  }
}

module.exports = {
  ContextManager,
}
