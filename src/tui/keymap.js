const { computeScope } = require('./state')
const { isPluginRelevant } = require('./plugins')
const { readClipboardText } = require('./clipboard')
const { buildScopeItems } = require('./panes/agentsPicker')
const { THINKING_CHOICES, cycleChecklistState } = require('./panes/overlays')
const { buildModelPickerOptions } = require('./panes/modelPicker')

const formatStroke = (payload = {}) => {
  const mods = []
  if (payload.ctrl) mods.push('ctrl')
  if (payload.alt) mods.push('alt')
  const key = String(payload.key || '').toLowerCase()
  if (
    payload.shift &&
    (key.length > 1 || /^[a-z]$/.test(key) || payload.ctrl || payload.alt)
  ) {
    mods.push('shift')
  }
  mods.sort()
  return [...mods, key].join('+')
}

const focusIdForRing = (state) => {
  if (state.agentsModalOpen) return 'agentsModalPane'
  if (state.focusRing === 'edit') return 'composerInput'
  if (state.focusRing === 'main') return 'mainPane'
  if (state.focusRing === 'menu') return 'menuPane'
  return 'agentsViewPane'
}

const buildCoreActions = ({
  state,
  runtime,
  pluginsRef,
  setFocus,
  openAgentsModal,
  openCreateAgentOverlay,
}) => [
  {
    id: 'core.agents.modal',
    title: 'Open Agents & Profiles Switcher',
    defaultKey: 'a',
    run: () => openAgentsModal?.(),
  },
  {
    id: 'core.agent.create',
    title: 'New Agent',
    run: () => openCreateAgentOverlay?.(),
  },
  {
    id: 'core.rail.toggle',
    title: 'Toggle Left Menu',
    defaultKey: 'b',
    editKey: 'ctrl+b',
    run: () => {
      state.railOpen = !state.railOpen
      if (!state.railOpen && state.focusRing === 'menu') {
        state.focusRing = 'main'
        setFocus?.('mainPane')
      }
    },
  },
  {
    id: 'core.stage.split.toggle',
    title: 'Toggle Split Stage (Live + Plugin)',
    defaultKey: 'v',
    run: () => {
      state.splitStage = !state.splitStage
    },
  },
  {
    id: 'core.composer.mode.toggle',
    title: 'Toggle Composer Mode (follow / steer)',
    defaultKey: 'm',
    editKey: 'ctrl+t',
    run: () => {
      state.composerMode = state.composerMode === 'follow' ? 'steer' : 'follow'
      state.toast = {
        text: `Composer mode: ${state.composerMode}`,
        level: 'info',
      }
    },
  },
  {
    id: 'core.agent.interrupt',
    title: 'Interrupt Active Agent Turn',
    defaultKey: 'ctrl+x',
    editKey: 'ctrl+x',
    run: () => runtime?.interruptAgent?.(),
  },
  {
    id: 'core.help.toggle',
    title: 'Keyboard Shortcuts Help',
    defaultKey: '/',
    editKey: 'ctrl+/',
    run: () => {
      state.overlay =
        state.overlay?.kind === 'help'
          ? null
          : { kind: 'help', returnRing: state.focusRing }
    },
  },
  {
    id: 'core.palette.open',
    title: 'Open Action Palette',
    defaultKey: ':',
    editKey: 'ctrl+p',
    run: () => {
      state.paletteQuery = ''
      state.paletteIndex = 0
      state.overlay = { kind: 'palette', returnRing: state.focusRing }
      state.mode = 'edit'
      setFocus?.('paletteInput')
    },
  },
  ...(pluginsRef?.() || [])
    .filter((p) => p.gotoKey)
    .map((p) => ({
      id: `core.goto.plugin.${p.id}`,
      title: `Go to ${p.name}`,
      seq: `g,${p.gotoKey.toLowerCase()}`,
      run: () => {
        const scope = computeScope(state)
        if (!isPluginRelevant(p, scope)) return
        state.activeItemId = p.id
        if (p.id !== 'live' && p.id !== 'overview') {
          state.lastSecondaryId = p.id
        }
        state.agentsModalOpen = false
        state.focusRing = 'main'
        setFocus?.('mainPane')
      },
    })),
]

const buildWhichKeyHints = ({ state, plugins = [] }) => {
  if (state.pendingSeq !== 'g') return []
  const hints = [['g', 'Top']]
  const scope = computeScope(state)
  for (const p of plugins) {
    if (p.gotoKey && isPluginRelevant(p, scope)) {
      hints.push([p.gotoKey, p.name])
    }
  }
  return hints
}

const KeyRouter = ({
  state,
  loader,
  runtime,
  getPlugins,
  getActions,
  getCtx,
  openModelPicker,
  keybindings = {},
  setFocus,
  redraw,
  onScrollStage,
  readClipboard = readClipboardText,
} = {}) => {
  const tryPasteIntoFocusedInput = () => {
    const c = getCtx?.()
    const focused = c?.focusedId ? c.elementById(c.focusedId) : null
    if (focused?.type !== 'input' || typeof focused.onKey !== 'function') {
      return false
    }
    const text = readClipboard?.()
    if (!text) return false
    focused.onKey(c, { key: 'paste', text, paste: true })
    redraw?.()
    return true
  }
  const runActionById = async (id, payload) => {
    const action = (getActions?.() || []).find((a) => a.id === id)
    if (!action) return false
    await action.run(payload)
    redraw?.()
    return true
  }

  const closeModalAndRestore = () => {
    state.agentsModalOpen = false
    state.quickFollowTarget = null
    state.quickFollowText = ''
    state.mode = 'nav'
    state.focusRing = state._preModalRing || 'menu'
    setFocus?.(focusIdForRing(state))
  }

  const activatePickerItem = async (item) => {
    const wasModal = state.agentsModalOpen
    state.agentsModalOpen = false
    state.quickFollowTarget = null
    state.quickFollowText = ''
    state.mode = 'nav'
    if (item.kind === 'profile') {
      await runtime.selectScope(null)
    } else if (item.kind === 'agent') {
      await runtime.selectScope(item.agent.slug)
    }
    state.railOpen = true
    state.focusRing = wasModal ? 'main' : 'menu'
    setFocus?.(focusIdForRing(state))
    redraw?.()
  }

  const closeOverlay = () => {
    const returnRing = state.overlay?.returnRing
    state.overlay = null
    if (returnRing) state.focusRing = returnRing
    state.mode = state.focusRing === 'edit' ? 'edit' : 'nav'
    setFocus?.(focusIdForRing(state))
  }

  const closeModelPicker = ({ applyOpt = null } = {}) => {
    const ov = state.overlay
    if (!ov || ov.kind !== 'modelPicker') return
    const { parentOverlay, returnRing, onSelect, onCancel } = ov
    if (parentOverlay) {
      state.overlay = parentOverlay
      state.mode = 'edit'
      setFocus?.(
        parentOverlay.kind === 'createAgent'
          ? parentOverlay.field === 'name'
            ? 'createAgentNameInput'
            : 'createAgentOverlay'
          : focusIdForRing(state),
      )
    } else {
      state.overlay = null
      if (returnRing) state.focusRing = returnRing
      state.mode = state.focusRing === 'edit' ? 'edit' : 'nav'
      setFocus?.(focusIdForRing(state))
    }
    if (applyOpt) {
      onSelect?.(applyOpt.id, applyOpt)
    } else {
      onCancel?.()
    }
    redraw?.()
  }

  const openCreateModelPicker = (initialQuery = '') => {
    const ov = state.overlay
    if (!ov || ov.kind !== 'createAgent') return
    openModelPicker?.({
      title: 'New Agent — Select Model',
      initialValue: initialQuery,
      allowUnset: true,
      onSelect: (modelId) => {
        ov.model = modelId || ''
        ov.field = 'thinking'
        setFocus?.('createAgentOverlay')
      },
    })
  }

  const submitCreateAgent = async () => {
    const ov = state.overlay
    if (!ov || ov.kind !== 'createAgent') return
    const res = await runtime.createAgent({
      name: ov.name,
      description: ov.description,
      template: ov.templates[ov.templateIdx] || '(none)',
      model: ov.model,
      thinking: THINKING_CHOICES[ov.thinkingIdx] || '(inherit)',
    })
    if (res?.ok) {
      closeOverlay()
    } else {
      ov.error = res?.error || 'Failed to create agent.'
      redraw?.()
    }
  }

  const handleOverlayKey = (ev, stroke) => {
    if (state.overlay.kind === 'modelPicker') {
      const ov = state.overlay
      const catalog = runtime?.getModelCatalogState?.() || { models: [] }
      const options = buildModelPickerOptions({
        models: catalog.models,
        query: ov.query,
        allowUnset: ov.allowUnset !== false,
      })
      if (stroke === 'escape') {
        closeModelPicker()
        return true
      }
      if (stroke === 'down' || stroke === 'ctrl+n') {
        if (options.length) {
          ov.cursor = Math.min(options.length - 1, (ov.cursor || 0) + 1)
          redraw?.()
        }
        return true
      }
      if (stroke === 'up' || stroke === 'ctrl+p') {
        ov.cursor = Math.max(0, (ov.cursor || 0) - 1)
        redraw?.()
        return true
      }
      if (stroke === 'ctrl+r') {
        runtime?.loadModels?.({ force: true })?.then?.(() => redraw?.())
        redraw?.()
        return true
      }
      if (stroke === 'enter') {
        const clamped = Math.min(
          Math.max(0, options.length - 1),
          ov.cursor || 0,
        )
        const picked = options[clamped]
        if (picked) closeModelPicker({ applyOpt: picked })
        else closeModelPicker()
        return true
      }
      return false
    }
    if (stroke === 'escape') {
      closeOverlay()
      redraw?.()
      return true
    }
    if (state.overlay.kind === 'createAgent') {
      const ov = state.overlay
      const fields = ['name', 'template', 'model', 'thinking', 'description']
      const curIdx = Math.max(0, fields.indexOf(ov.field))
      const focusField = (field) => {
        ov.field = field
        if (field === 'name') setFocus?.('createAgentNameInput')
        else if (field === 'description') setFocus?.('createAgentDescInput')
        else setFocus?.('createAgentOverlay')
      }
      if (stroke === 'tab' || stroke === 'down') {
        focusField(fields[(curIdx + 1) % fields.length])
        redraw?.()
        return true
      }
      if (stroke === 'shift+tab' || stroke === 'up') {
        focusField(fields[(curIdx - 1 + fields.length) % fields.length])
        redraw?.()
        return true
      }
      if (ov.field === 'template') {
        if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
          ov.templateIdx = (ov.templateIdx + 1) % ov.templates.length
          redraw?.()
          return true
        }
        if (stroke === 'left' || stroke === 'h') {
          ov.templateIdx =
            (ov.templateIdx - 1 + ov.templates.length) % ov.templates.length
          redraw?.()
          return true
        }
      }
      if (ov.field === 'model') {
        if (stroke === 'space' || stroke === 'enter') {
          openCreateModelPicker(ov.model || '')
          return true
        }
        if (stroke === 'backspace' || stroke === 'delete') {
          ov.model = ''
          redraw?.()
          return true
        }
        if (
          ev?.char &&
          ev.char.length === 1 &&
          !ev.ctrl &&
          !ev.alt &&
          stroke !== 'space'
        ) {
          openCreateModelPicker(ev.char)
          return true
        }
      }
      if (ov.field === 'thinking') {
        if (stroke === 'right' || stroke === 'space' || stroke === 'l') {
          ov.thinkingIdx = (ov.thinkingIdx + 1) % THINKING_CHOICES.length
          redraw?.()
          return true
        }
        if (stroke === 'left' || stroke === 'h') {
          ov.thinkingIdx =
            (ov.thinkingIdx - 1 + THINKING_CHOICES.length) %
            THINKING_CHOICES.length
          redraw?.()
          return true
        }
      }
      if (stroke === 'enter') {
        submitCreateAgent()
        return true
      }
      return false
    }
    if (state.overlay.kind === 'propertyHelp') {
      if (
        stroke === '?' ||
        stroke === '/' ||
        stroke === 'q' ||
        stroke === 'enter' ||
        stroke === 'space'
      ) {
        closeOverlay()
        redraw?.()
        return true
      }
      return true
    }
    if (state.overlay.kind === 'checklistPicker') {
      const ov = state.overlay
      const items = ov.items || []
      if (stroke === 'j' || stroke === 'down') {
        if (items.length) {
          ov.cursor = Math.min(items.length - 1, (ov.cursor || 0) + 1)
          getCtx?.()?.ensureVisible?.('checklistScroll', `chk_${ov.cursor}`)
          redraw?.()
        }
        return true
      }
      if (stroke === 'k' || stroke === 'up') {
        if (items.length) {
          ov.cursor = Math.max(0, (ov.cursor || 0) - 1)
          getCtx?.()?.ensureVisible?.('checklistScroll', `chk_${ov.cursor}`)
          redraw?.()
        }
        return true
      }
      if (stroke === 'space') {
        if (items.length) {
          const idx = Math.min(items.length - 1, ov.cursor || 0)
          ov.items[idx] = cycleChecklistState(ov.items[idx])
          redraw?.()
        }
        return true
      }
      if (stroke === 'enter') {
        const onConfirm = ov.onConfirm
        const finalItems = ov.items || []
        closeOverlay()
        Promise.resolve(onConfirm?.(finalItems)).finally(() => redraw?.())
        return true
      }
      return false
    }
    if (state.overlay.kind === 'help') {
      if (stroke === '?' || stroke === '/' || stroke === 'q') {
        closeOverlay()
        redraw?.()
      }
      return true
    }
    if (state.overlay.kind === 'confirm') {
      if (stroke === 'y' || stroke === 'enter') {
        const resolve = state.overlay.resolve
        closeOverlay()
        resolve?.(true)
        redraw?.()
      } else if (stroke === 'n') {
        const resolve = state.overlay.resolve
        closeOverlay()
        resolve?.(false)
        redraw?.()
      }
      return true
    }
    if (state.overlay.kind === 'palette') {
      const actions = getActions?.() || []
      const q = state.paletteQuery.toLowerCase().trim()
      const filtered = q
        ? actions.filter(
            (a) =>
              a.title.toLowerCase().includes(q) ||
              a.id.toLowerCase().includes(q),
          )
        : actions
      if (stroke === 'down' || stroke === 'ctrl+n') {
        state.paletteIndex = Math.min(
          Math.max(0, filtered.length - 1),
          state.paletteIndex + 1,
        )
        redraw?.()
        return true
      }
      if (stroke === 'up' || stroke === 'ctrl+p') {
        state.paletteIndex = Math.max(0, state.paletteIndex - 1)
        redraw?.()
        return true
      }
      if (stroke === 'enter') {
        const chosen = filtered[state.paletteIndex] || filtered[0]
        state.overlay = null
        state.mode = 'nav'
        setFocus?.(focusIdForRing(state))
        if (chosen) Promise.resolve(chosen.run()).finally(() => redraw?.())
        else redraw?.()
        return true
      }
      return false
    }
    return false
  }

  const handlePickerKey = (stroke, plugins) => {
    const items = buildScopeItems({ state, loader, plugins })
    if (!items.length) return false
    const cursor = Math.min(Math.max(0, items.length - 1), state.pickerCursor)
    const current = items[cursor]

    if (stroke === 'j' || stroke === 'down') {
      state.pickerCursor = Math.min(items.length - 1, cursor + 1)
      return true
    }
    if (stroke === 'k' || stroke === 'up') {
      state.pickerCursor = Math.max(0, cursor - 1)
      return true
    }
    if (stroke === 'space' || stroke === 'enter') {
      if (current) activatePickerItem(current)
      return true
    }
    if (stroke === 'n') {
      runActionById('core.agent.create')
      return true
    }
    if (stroke === 'd' || stroke === 'delete') {
      if (current?.kind === 'agent') {
        state.overlay = {
          kind: 'confirm',
          returnRing: state.focusRing,
          prompt: `Permanently remove agent '${current.agent.slug}' (config + home dir)?`,
          resolve: (ok) => {
            if (ok) runtime.removeAgent(current.agent.slug, { purge: true })
          },
        }
      }
      return true
    }
    if (stroke === 'r' && current?.kind === 'agent') {
      runtime.toggleAgentRun(current.agent.slug)
      return true
    }
    if (stroke === 'e' && current?.kind === 'agent') {
      runtime.toggleAgentEnabled(current.agent.slug)
      return true
    }
    if (stroke === 'x' && current?.kind === 'agent') {
      runtime.interruptAgent(current.agent.slug)
      return true
    }
    if (stroke === 'f' && current?.kind === 'agent') {
      state.quickFollowTarget = current.agent.slug
      state.quickFollowText = ''
      state.mode = 'edit'
      setFocus?.('quickFollowInput')
      return true
    }
    if (stroke === 'escape' && state.agentsModalOpen) {
      closeModalAndRestore()
      return true
    }
    return false
  }

  const handleKeyPreview = (ctx, ev) => {
    if (state.toast && !state.toast.sticky) {
      state.toast = null
    }

    const stroke = formatStroke(ev)
    const actions = getActions?.() || []
    const scope = computeScope(state)
    const allPlugins = getPlugins?.() || []
    const relevantPlugins = allPlugins.filter((p) => isPluginRelevant(p, scope))

    if (state.overlay) {
      if (
        (stroke === 'ctrl+shift+v' || stroke === 'ctrl+v') &&
        tryPasteIntoFocusedInput()
      ) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        return
      }
      if (handleOverlayKey(ev, stroke)) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
      }
      return
    }

    // EDIT mode (composer, quick-follow, or plugin inline field input)
    if (state.mode === 'edit' || state.focusRing === 'edit') {
      if (stroke === 'ctrl+shift+v' || stroke === 'ctrl+v') {
        if (tryPasteIntoFocusedInput()) {
          ev.preventDefault?.()
          ev.stopPropagation?.()
          return
        }
      }
      if (stroke === 'escape') {
        if (state.onCancelEdit) {
          try {
            state.onCancelEdit()
          } catch {}
          state.onCancelEdit = null
          state.onEditKey = null
          state.mode = 'nav'
          state.focusRing = 'main'
          setFocus?.('mainPane')
        } else if (state.quickFollowTarget) {
          state.quickFollowTarget = null
          state.quickFollowText = ''
          state.mode = 'nav'
          setFocus?.(focusIdForRing(state))
        } else {
          state.mode = 'nav'
          state.focusRing = 'main'
          setFocus?.('mainPane')
        }
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (state.onEditKey) {
        const handled = state.onEditKey(stroke, ev, scope)
        if (handled) {
          ev.preventDefault?.()
          ev.stopPropagation?.()
          redraw?.()
          return
        }
      }
      const editMatch = actions.find((a) => a.editKey === stroke)
      if (editMatch) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        Promise.resolve(editMatch.run()).finally(() => redraw?.())
        return
      }
      return
    }

    // Keyboard highlight / selection mode (Shift+V)
    if (state.selectMode) {
      const ctxPtr = getCtx?.()
      const exitSelectMode = ({ clear = false } = {}) => {
        if (clear) {
          ctxPtr?.cancelPointer?.()
          ctxPtr?.clearSelection?.()
        }
        ctxPtr?.setVirtualCursor?.({ visible: false })
        state.selectMode = false
        state.selectAnchored = false
        state.selectRect = false
      }

      if (stroke === 'escape' || stroke === 'shift+v' || stroke === 'q') {
        exitSelectMode({ clear: true })
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'h' || stroke === 'left') {
        ctxPtr?.moveVirtualCursor?.(-1, 0)
      } else if (stroke === 'j' || stroke === 'down') {
        ctxPtr?.moveVirtualCursor?.(0, 1)
      } else if (stroke === 'k' || stroke === 'up') {
        ctxPtr?.moveVirtualCursor?.(0, -1)
      } else if (stroke === 'l' || stroke === 'right') {
        ctxPtr?.moveVirtualCursor?.(1, 0)
      } else if (stroke === 'm') {
        state.selectRect = !state.selectRect
        ctxPtr?.setSelectionMode?.(state.selectRect ? 'rect' : 'flow')
      } else if (stroke === 'space') {
        const cur = ctxPtr?.getVirtualCursor?.() || { x: 0, y: 0 }
        if (!state.selectAnchored) {
          ctxPtr?.pointerDown?.({ x: cur.x, y: cur.y, source: 'keyboard' })
          state.selectAnchored = true
        } else {
          ctxPtr?.pointerUp?.({ x: cur.x, y: cur.y, source: 'keyboard' })
          exitSelectMode({ clear: false })
        }
      } else if (stroke === 'enter' || stroke === 'y') {
        const cur = ctxPtr?.getVirtualCursor?.() || { x: 0, y: 0 }
        if (state.selectAnchored) {
          ctxPtr?.pointerUp?.({ x: cur.x, y: cur.y, source: 'keyboard' })
        } else if (ctxPtr?.getSelection?.()) {
          ctxPtr?.copySelection?.({ source: 'keyboard' })
        }
        exitSelectMode({ clear: false })
      }
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    if (stroke === 'shift+v') {
      const ctxPtr = getCtx?.()
      if (ctxPtr?.setVirtualCursor) {
        state.selectMode = true
        state.selectAnchored = false
        state.selectRect = false
        ctxPtr.setSelectionMode?.('flow')
        ctxPtr.setVirtualCursor({ visible: true, clampToFocus: true })
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    // Active `a` modal intercepts navigation first
    if (state.agentsModalOpen) {
      if (handlePickerKey(stroke, allPlugins)) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    // Pending `g, <key>` sequence
    if (state.pendingSeq === 'g') {
      state.pendingSeq = null
      ev.preventDefault?.()
      ev.stopPropagation?.()
      if (stroke === 'escape') {
        redraw?.()
        return
      }
      if (stroke === 'g') {
        onScrollStage?.('top')
        redraw?.()
        return
      }
      const seqAction = actions.find((a) => a.seq === `g,${stroke}`)
      if (seqAction) {
        Promise.resolve(seqAction.run()).finally(() => redraw?.())
      } else {
        state.toast = { text: `Unknown goto key: g ${stroke}`, level: 'warn' }
        redraw?.()
      }
      return
    }

    if (keybindings[stroke]) {
      ev.preventDefault?.()
      ev.stopPropagation?.()
      runActionById(keybindings[stroke])
      return
    }

    if (stroke === 'g') {
      state.pendingSeq = 'g'
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    // Stage scroll from anywhere (Shift+J/K, PgUp/PgDn, G, Home)
    if (stroke === 'shift+j' || stroke === 'pagedown') {
      onScrollStage?.('down')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'shift+k' || stroke === 'pageup') {
      onScrollStage?.('up')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'shift+g' || stroke === 'end') {
      onScrollStage?.('bottom')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }
    if (stroke === 'home') {
      onScrollStage?.('top')
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
      return
    }

    // Global NAV actions
    const globalMatch = actions.find(
      (a) =>
        a.defaultKey === stroke && (!a.keyContext || a.keyContext === 'global'),
    )
    if (globalMatch) {
      ev.preventDefault?.()
      ev.stopPropagation?.()
      Promise.resolve(globalMatch.run()).finally(() => redraw?.())
      return
    }

    // Ring 0: Full-screen Agents & Profiles picker
    if (state.focusRing === 'agents') {
      if (handlePickerKey(stroke, allPlugins)) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
      }
      return
    }

    // Ring 1: Left Menu
    if (state.focusRing === 'menu') {
      const curIdx = Math.min(
        Math.max(0, relevantPlugins.length - 1),
        state.menuCursor,
      )
      if (stroke === 'j' || stroke === 'down') {
        const next = Math.min(relevantPlugins.length - 1, curIdx + 1)
        state.menuCursor = next
        if (relevantPlugins[next]) {
          state.activeItemId = relevantPlugins[next].id
          if (
            relevantPlugins[next].id !== 'live' &&
            relevantPlugins[next].id !== 'overview'
          ) {
            state.lastSecondaryId = relevantPlugins[next].id
          }
        }
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        const prev = Math.max(0, curIdx - 1)
        state.menuCursor = prev
        if (relevantPlugins[prev]) {
          state.activeItemId = relevantPlugins[prev].id
          if (
            relevantPlugins[prev].id !== 'live' &&
            relevantPlugins[prev].id !== 'overview'
          ) {
            state.lastSecondaryId = relevantPlugins[prev].id
          }
        }
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (
        stroke === 'space' ||
        stroke === 'enter' ||
        stroke === 'l' ||
        stroke === 'right' ||
        stroke === 'tab'
      ) {
        state.focusRing = 'main'
        setFocus?.('mainPane')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'escape') {
        state.focusRing = 'agents'
        setFocus?.('agentsViewPane')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      return
    }

    // Ring 2: Main Panel
    if (state.focusRing === 'main') {
      const activePlugin =
        relevantPlugins.find((p) => p.id === state.activeItemId) ||
        relevantPlugins[0]

      if (
        stroke === 'i' &&
        (state.activeItemId === 'live' || state.splitStage) &&
        state.selectedAgentSlug
      ) {
        state.focusRing = 'edit'
        state.mode = 'edit'
        setFocus?.('composerInput')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }

      if (activePlugin?.onKey) {
        const handled = activePlugin.onKey(stroke, ev, scope)
        if (handled) {
          ev.preventDefault?.()
          ev.stopPropagation?.()
          redraw?.()
          return
        }
      }

      if (stroke === 'escape' || stroke === 'h' || stroke === 'left') {
        state.railOpen = true
        state.focusRing = 'menu'
        setFocus?.('menuPane')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }

      const pluginAction = actions.find(
        (a) =>
          a.keyContext === `plugin:${activePlugin?.id}` &&
          a.defaultKey === stroke,
      )
      if (pluginAction) {
        ev.preventDefault?.()
        ev.stopPropagation?.()
        Promise.resolve(pluginAction.run()).finally(() => redraw?.())
        return
      }

      if (stroke === 'j' || stroke === 'down') {
        onScrollStage?.('downLine')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
      if (stroke === 'k' || stroke === 'up') {
        onScrollStage?.('upLine')
        ev.preventDefault?.()
        ev.stopPropagation?.()
        redraw?.()
        return
      }
    }

    if (stroke === '?') {
      state.overlay = { kind: 'help', returnRing: state.focusRing }
      ev.preventDefault?.()
      ev.stopPropagation?.()
      redraw?.()
    }
  }

  return {
    handleKeyPreview,
    runActionById,
    activatePickerItem,
    closeModalAndRestore,
    closeModelPicker,
    openCreateModelPicker,
    submitCreateAgent,
  }
}

module.exports = {
  formatStroke,
  focusIdForRing,
  buildCoreActions,
  buildWhichKeyHints,
  KeyRouter,
}
