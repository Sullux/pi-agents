const { toSlug } = require('../slug')

const createInitialState = ({
  profile = null,
  initialAgent = null,
  initialContext = null,
  initialPlugin = null,
} = {}) => ({
  profile,
  agents: [],
  contexts: [],
  selectedAgentSlug: initialAgent ? toSlug(initialAgent) : null,
  selectedContextSlug: initialContext ? toSlug(initialContext) : null,
  // Hierarchy rings: 'agents' | 'menu' | 'main' | 'edit'
  focusRing: initialAgent ? 'main' : 'agents',
  agentsModalOpen: false,
  pickerCursor: initialAgent ? 1 : 0,
  menuCursor: 0,
  railOpen: true,
  splitStage: false,
  activeItemId: initialPlugin || (initialAgent ? 'live' : 'overview'),
  lastSecondaryId: initialPlugin || 'logs',
  mode: 'nav',
  selectMode: false,
  selectAnchored: false,
  selectRect: false,
  onCancelEdit: null,
  onEditKey: null,
  pendingSeq: null,
  composerMode: 'follow',
  stickyScroll: true,
  stageScrollTarget: undefined,
  collapsedBlocks: new Set(),
  focusedEntryIndex: -1,
  entries: [],
  sessionFile: null,
  logText: '',
  logFile: null,
  dispatchedPending: false,
  toast: null,
  overlay: null,
  quickFollowTarget: null,
  quickFollowText: '',
  paletteQuery: '',
  paletteIndex: 0,
  capabilities: { truecolor: true, kittyGraphics: false },
})

const computeScope = (state) => {
  const agent = state.selectedAgentSlug
    ? state.agents.find((a) => a.slug === state.selectedAgentSlug) || {
        slug: state.selectedAgentSlug,
        name: state.selectedAgentSlug,
      }
    : null
  const context =
    agent && state.selectedContextSlug
      ? state.contexts.find((c) => c.slug === state.selectedContextSlug) || {
          slug: state.selectedContextSlug,
          name: state.selectedContextSlug,
        }
      : null
  const level = context ? 'context' : agent ? 'agent' : 'profile'
  return {
    level,
    profile: state.profile,
    agent,
    context,
  }
}

const isBlockCollapsed = (state, entryId, blockId, defaultCollapsed = true) => {
  const key = `${entryId}:${blockId}`
  if (state.collapsedBlocks.has(`open:${key}`)) return false
  if (state.collapsedBlocks.has(`closed:${key}`)) return true
  return defaultCollapsed
}

const toggleBlockCollapsed = (
  state,
  entryId,
  blockId,
  defaultCollapsed = true,
) => {
  const key = `${entryId}:${blockId}`
  const currently = isBlockCollapsed(state, entryId, blockId, defaultCollapsed)
  state.collapsedBlocks.delete(`open:${key}`)
  state.collapsedBlocks.delete(`closed:${key}`)
  state.collapsedBlocks.add(currently ? `open:${key}` : `closed:${key}`)
}

module.exports = {
  createInitialState,
  computeScope,
  isBlockCollapsed,
  toggleBlockCollapsed,
}
