const STANDALONE_VERBS = new Set(['format', 'update', 'help', 'tui'])

const parseNounPath = (rawToken = '') => {
  const token = String(rawToken || '').trim()
  if (!token) return { kind: 'empty', parts: [] }
  if (STANDALONE_VERBS.has(token)) {
    return { kind: 'standalone', verb: token, parts: [token] }
  }

  const parts = token.split('.').filter(Boolean)
  if (parts.length !== token.split('.').length) {
    return { kind: 'invalid', raw: token, parts }
  }

  const [root, slug, sub, subSlug] = parts

  if (root === 'profiles') {
    if (parts.length === 1) return { kind: 'profiles', parts }
    if (parts.length === 2) return { kind: 'profile', profile: slug, parts }
  }

  if (root === 'templates') {
    if (parts.length === 1) return { kind: 'templates', parts }
    if (parts.length === 2) return { kind: 'template', template: slug, parts }
  }

  if (root === 'groups') {
    if (parts.length === 1) return { kind: 'groups', parts }
    if (parts.length === 2) return { kind: 'group', group: slug, parts }
  }

  if (root === 'resources') {
    if (parts.length === 1) return { kind: 'resources', parts }
  }

  if (root === 'services') {
    if (parts.length === 1) return { kind: 'services', parts }
    if (parts.length >= 2) {
      return { kind: 'service', serviceId: parts.slice(1).join('.'), parts }
    }
  }

  if (root === 'skills') {
    if (parts.length === 1) return { kind: 'skills', parts }
    if (parts.length === 2) return { kind: 'skill', skill: slug, parts }
  }

  if (root === 'agents') {
    if (parts.length === 1) return { kind: 'agents', parts }
    if (parts.length === 2) return { kind: 'agent', agent: slug, parts }
    if (parts.length === 3 && sub === 'env') {
      return { kind: 'agent.env', agent: slug, parts }
    }
    if (parts.length === 3 && sub === 'skills') {
      return { kind: 'agent.skills', agent: slug, parts }
    }
    if (parts.length === 3 && sub === 'contexts') {
      return { kind: 'agent.contexts', agent: slug, parts }
    }
    if (parts.length === 4 && sub === 'contexts') {
      return {
        kind: 'agent.context',
        agent: slug,
        context: subSlug,
        parts,
      }
    }
  }

  return { kind: 'unknown', raw: token, parts }
}

module.exports = {
  STANDALONE_VERBS,
  parseNounPath,
}
