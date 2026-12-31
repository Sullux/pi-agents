const { toSlug } = require('../slug')

const normalizeBool = (value, fallback = true) => {
  if (value === undefined || value === null || value === '') return fallback
  if (typeof value === 'boolean') return value
  const lower = String(value).trim().toLowerCase()
  if (lower === 'false' || lower === '0' || lower === 'no') return false
  if (lower === 'true' || lower === '1' || lower === 'yes') return true
  return fallback
}

const normalizeGroupSet = (groups = []) =>
  new Set(
    (Array.isArray(groups) ? groups : [groups])
      .map((g) => toSlug(String(g || '').trim()))
      .filter(Boolean),
  )

const canInteract = ({ caller = {}, target = {} } = {}) => {
  const callerSlug = toSlug(caller.slug || caller.id || '')
  const targetSlug = toSlug(target.slug || target.id || '')
  if (!targetSlug) return { allowed: false, reason: 'invalid-target' }
  if (callerSlug && callerSlug === targetSlug) {
    return { allowed: false, reason: 'self' }
  }

  const discoverable = normalizeBool(target.discoverable, true)
  const callerGroups = normalizeGroupSet(caller.groups)
  const targetGroups = normalizeGroupSet(target.groups)
  const sharesGroup = [...callerGroups].some((g) => targetGroups.has(g))

  const peers = Array.isArray(caller.peers)
    ? caller.peers.map((p) => String(p || '').trim()).filter(Boolean)
    : []

  if (peers.length === 0) {
    return discoverable
      ? { allowed: true, reason: 'discoverable' }
      : { allowed: false, reason: 'not-discoverable' }
  }

  let wildcard = false
  let allowGroups = false
  const explicitAllow = new Set()
  const explicitDeny = new Set()

  for (const token of peers) {
    const lower = token.toLowerCase()
    if (lower === 'none') {
      wildcard = false
      allowGroups = false
      explicitAllow.clear()
      explicitDeny.clear()
      continue
    }
    if (lower === '*') {
      wildcard = true
      continue
    }
    if (lower === 'groups' || lower === '@groups') {
      allowGroups = true
      continue
    }
    if (lower.startsWith('!')) {
      const ex = toSlug(lower.slice(1))
      if (ex) {
        explicitAllow.delete(ex)
        explicitDeny.add(ex)
      }
      continue
    }
    const sl = toSlug(lower)
    if (sl) {
      explicitDeny.delete(sl)
      explicitAllow.add(sl)
    }
  }

  if (explicitDeny.has(targetSlug)) {
    return { allowed: false, reason: 'denied-by-peers' }
  }
  if (explicitAllow.has(targetSlug)) {
    return { allowed: true, reason: 'explicit-peer' }
  }
  if (allowGroups && sharesGroup) {
    return { allowed: true, reason: 'shared-group' }
  }
  if (wildcard) {
    return discoverable
      ? { allowed: true, reason: 'wildcard' }
      : { allowed: false, reason: 'not-discoverable' }
  }
  return { allowed: false, reason: 'not-in-peers' }
}

const filterDiscoverableAgents = ({ caller, agents = [] } = {}) =>
  agents
    .map((target) => {
      const decision = canInteract({ caller, target })
      return decision.allowed
        ? { ...target, accessReason: decision.reason }
        : null
    })
    .filter(Boolean)

module.exports = {
  normalizeBool,
  canInteract,
  filterDiscoverableAgents,
}
