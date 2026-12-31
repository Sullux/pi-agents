const defaultFs = require('node:fs')
const { deriveAgentChannelId } = require('./coms')
const { loadHooks, saveHookRule } = require('./hooks')

const toSlug = (value) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

const getHookTargetAgent = (hook = {}) =>
  hook.params?.agent || hook.agent || hook.follow || ''

const isAgentInboxHook = (hook = {}, agentSlug = '') => {
  const slug = toSlug(agentSlug) || String(agentSlug || '').trim()
  if (!slug || !hook || typeof hook !== 'object') return false
  if (hook.type !== 'coms.interaction.emitted') return false
  const channelIds = new Set([
    deriveAgentChannelId(slug),
    deriveAgentChannelId(agentSlug),
  ])
  if (!channelIds.has(hook.recipientChannelId)) return false
  const target = getHookTargetAgent(hook)
  const targetSlug = toSlug(target) || String(target || '').trim()
  return targetSlug === slug
}

const getAgentInboxStatus = ({
  hooksPath,
  hooksDir = null,
  agentSlug,
  fs = defaultFs,
}) => {
  const hooks = loadHooks(hooksPath, fs, { hooksDir })
  const matches = hooks.filter((h) => isAgentInboxHook(h, agentSlug))
  const activeHook = matches.find((h) => h.enabled !== false) || null
  const disabledHook = matches.find((h) => h.enabled === false) || null
  return {
    enabled: Boolean(activeHook),
    hooks: matches,
    activeHook,
    disabledHook,
  }
}

const setAgentInboxEnabled = ({
  hooksPath,
  hooksDir = null,
  agentSlug,
  enabled,
  context = null,
  fs = defaultFs,
}) => {
  const slug = toSlug(agentSlug) || String(agentSlug || '').trim()
  if (!slug) throw new Error('Agent slug is required')
  const status = getAgentInboxStatus({
    hooksPath,
    hooksDir,
    agentSlug: slug,
    fs,
  })

  if (enabled) {
    if (status.activeHook) {
      return {
        changed: false,
        enabled: true,
        hook: status.activeHook,
        action: 'unchanged',
      }
    }
    const preferredDisabled =
      status.hooks.find(
        (h) => h.id === `agent-${slug}` && h.enabled === false,
      ) || status.disabledHook
    if (preferredDisabled) {
      const updated = { ...preferredDisabled, enabled: true }
      saveHookRule({ hooksPath, hooksDir, hook: updated, fs })
      return { changed: true, enabled: true, hook: updated, action: 'enabled' }
    }
    const hook = {
      id: `agent-${slug}`,
      enabled: true,
      type: 'coms.interaction.emitted',
      recipientChannelId: deriveAgentChannelId(slug),
      from: 'now',
      handler: 'agent',
      params: {
        agent: slug,
        mode: 'follow',
        ...(context ? { context } : {}),
      },
    }
    saveHookRule({ hooksPath, hooksDir, hook, fs })
    return { changed: true, enabled: true, hook, action: 'created' }
  }

  const enabledHooks = status.hooks.filter((h) => h.enabled !== false)
  if (!enabledHooks.length) {
    return {
      changed: false,
      enabled: false,
      hooks: status.hooks,
      action: 'unchanged',
    }
  }
  const updatedHooks = enabledHooks.map((h) => {
    const updated = { ...h, enabled: false }
    saveHookRule({ hooksPath, hooksDir, hook: updated, fs })
    return updated
  })
  return {
    changed: true,
    enabled: false,
    hooks: updatedHooks,
    action: 'disabled',
  }
}

module.exports = {
  isAgentInboxHook,
  getAgentInboxStatus,
  setAgentInboxEnabled,
}
