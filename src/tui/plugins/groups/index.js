const defaultFs = require('node:fs')
const path = require('node:path')
const { THEME } = require('../../theme')
const { parseFieldState } = require('./envField')
const { buildGroupEditorItems } = require('./catalog')
const { renderGroupsList } = require('./listView')
const { GroupEditorMutations } = require('./editorForms')
const { renderGroupEditor } = require('./editorView')
const { getPropertyMeta } = require('../../propertyRegistry')

const GroupsBuiltinPlugin =
  ({ state, loader, runtime, homeDir, repoRoot, fs = defaultFs } = {}) =>
  (host) => {
    let navIndex = 0
    let editingGroupSlug = null
    let editorCursor = 0
    let groupForm = null
    let resourceForm = null
    let inlineEdit = null
    let promptForm = null
    let envForm = null

    const getStore = () => loader?.groupStore || null

    const getOverviewItems = (scope) => {
      const store = getStore()
      if (!store) return []
      const groups = store.listGroups()
      const resources = store.loadResources()
      const rawRes = store.loadRawResources()
      let agentGroups = new Set()
      if (scope?.agent?.slug) {
        try {
          const agRaw = loader.agent?.load?.(scope.agent.slug) || {}
          const list = Array.isArray(agRaw.groups) ? agRaw.groups : []
          agentGroups = new Set(list.map((g) => String(g).toLowerCase()))
        } catch {}
      }
      return [
        ...groups.map((g) => ({
          kind: 'group',
          group: g,
          member: agentGroups.has(g.slug),
        })),
        ...Object.keys(resources)
          .sort()
          .map((name) => ({
            kind: 'resource',
            name,
            rawPath: rawRes[name] || resources[name],
            resolvedPath: resources[name],
            exists: Boolean(fs.existsSync?.(resources[name])),
          })),
      ]
    }

    const syncAll = async () => {
      try {
        if (loader?.syncAgentLinks && loader?.agent?.listEntries) {
          for (const entry of loader.agent.listEntries()) {
            loader.syncAgentLinks(entry.slug)
          }
        }
        await runtime?.refreshWorkspace?.()
      } catch (err) {
        host.notify?.(err.message, 'error')
      }
    }

    const mut = GroupEditorMutations({
      getStore,
      loader,
      syncAll,
      host,
      fs,
    })

    const openNewGroup = () => {
      groupForm = { name: '', error: null }
      host.enterEditMode?.('grpNameInput', {
        onCancel: () => {
          groupForm = null
        },
        onKey: (stroke) => {
          if (stroke === 'enter') {
            submitNewGroup()
            return true
          }
          return false
        },
      })
    }

    const submitNewGroup = async () => {
      const store = getStore()
      if (!store || !groupForm) return
      const rawName = String(groupForm.name || '').trim()
      if (!rawName) {
        groupForm.error = 'Group name is required.'
        host.redraw()
        return
      }
      if (store.loadGroup?.(rawName)) {
        groupForm.error = `Group '${rawName}' already exists.`
        host.redraw()
        return
      }
      const saved = store.saveGroup(rawName, {
        name: rawName,
        resources: [],
        prompts: ['AGENTS.md'],
        skills: [],
      })
      const promptPath = path.join(saved.dir, 'AGENTS.md')
      if (!fs.existsSync?.(promptPath)) {
        fs.writeFileSync(promptPath, `# ${rawName}\n\n`, 'utf8')
      }
      groupForm = null
      host.exitEditMode?.()
      await syncAll()
      host.notify(`Created group '${saved.slug}'`, 'ok')
      host.redraw()
    }

    const syncResourceFocus = () => {
      if (!resourceForm) return
      const id = resourceForm.fieldIdx === 0 ? 'resNameInput' : 'resPathInput'
      host.enterEditMode?.(id, {
        onCancel: () => {
          resourceForm = null
        },
        onKey: (stroke) => {
          if (stroke === 'tab') {
            resourceForm.fieldIdx = resourceForm.fieldIdx === 0 ? 1 : 0
            syncResourceFocus()
            return true
          }
          if (stroke === 'enter') {
            submitResourceForm()
            return true
          }
          return false
        },
      })
    }

    const openResourceForm = (existing = null) => {
      resourceForm = {
        fieldIdx: existing ? 1 : 0,
        name: existing ? existing.name : '',
        path: existing ? existing.rawPath || '' : '',
        error: null,
      }
      syncResourceFocus()
    }

    const submitResourceForm = async () => {
      const store = getStore()
      if (!store || !resourceForm) return
      try {
        const res = store.setResource(resourceForm.name, resourceForm.path)
        resourceForm = null
        host.exitEditMode?.()
        await syncAll()
        host.notify(`Saved resource '${res.name}'`, 'ok')
        host.redraw()
      } catch (err) {
        resourceForm.error = err.message
        host.redraw()
      }
    }

    const openGroupEditor = (slug) => {
      editingGroupSlug = slug
      editorCursor = 0
      inlineEdit = null
      promptForm = null
      envForm = null
      host.redraw()
    }

    const openPromptInEditor = (group, targetPath = null) => {
      const store = getStore()
      const prompts = store?.resolvePromptFiles?.(group) || []
      const target =
        targetPath || prompts[0] || path.join(group.dir, 'AGENTS.md')
      if (!fs.existsSync?.(target)) {
        fs.mkdirSync?.(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, `# ${group.name || group.slug}\n\n`, 'utf8')
      }
      host.openInEditor?.(target)
    }

    const openInlineField = (item) => {
      const isEnv = item.kind === 'envVar'
      inlineEdit = {
        itemId: item.id,
        key: item.key,
        kind: item.kind,
        allowEnv: isEnv,
        fieldState: isEnv
          ? parseFieldState(item.rawValue)
          : { mode: 'text', value: String(item.value || '') },
      }
      host.enterEditMode?.('grpInlineInput', {
        onCancel: () => {
          inlineEdit = null
        },
        onKey: (stroke) => {
          if (stroke === 'ctrl+e' && inlineEdit?.allowEnv) {
            inlineEdit.fieldState.mode =
              inlineEdit.fieldState.mode === 'env' ? 'text' : 'env'
            host.redraw()
            return true
          }
          if (stroke === 'enter') {
            submitInlineField()
            return true
          }
          return false
        },
      })
    }

    const submitInlineField = async () => {
      if (!inlineEdit || !editingGroupSlug) return
      try {
        if (inlineEdit.kind === 'envVar') {
          await mut.setEnvVar(
            editingGroupSlug,
            inlineEdit.key,
            inlineEdit.fieldState,
          )
        } else {
          const res = await mut.setScalar(
            editingGroupSlug,
            inlineEdit.key,
            inlineEdit.fieldState.value,
            { kind: inlineEdit.kind },
          )
          if (inlineEdit.key === 'name' && res?.slug) {
            editingGroupSlug = res.slug
          }
        }
        inlineEdit = null
        host.exitEditMode?.()
      } catch (err) {
        host.notify?.(err.message, 'error')
      }
    }

    const openPromptForm = () => {
      promptForm = { name: '', error: null }
      host.enterEditMode?.('grpPromptInput', {
        onCancel: () => {
          promptForm = null
        },
        onKey: (stroke) => {
          if (stroke === 'enter') {
            submitPromptForm()
            return true
          }
          return false
        },
      })
    }

    const submitPromptForm = async () => {
      if (!promptForm || !editingGroupSlug) return
      try {
        await mut.addPromptFile(editingGroupSlug, promptForm.name)
        promptForm = null
        host.exitEditMode?.()
      } catch (err) {
        promptForm.error = err.message
        host.redraw()
      }
    }

    const syncEnvFocus = () => {
      if (!envForm) return
      const id = envForm.fieldIdx === 0 ? 'grpEnvKeyInput' : 'grpEnvValInput'
      host.enterEditMode?.(id, {
        onCancel: () => {
          envForm = null
        },
        onKey: (stroke) => {
          if (stroke === 'tab') {
            envForm.fieldIdx = envForm.fieldIdx === 0 ? 1 : 0
            syncEnvFocus()
            return true
          }
          if (stroke === 'ctrl+e' && envForm.fieldIdx === 1) {
            envForm.fieldState.mode =
              envForm.fieldState.mode === 'env' ? 'text' : 'env'
            host.redraw()
            return true
          }
          if (stroke === 'enter') {
            submitEnvForm()
            return true
          }
          return false
        },
      })
    }

    const openEnvForm = () => {
      envForm = {
        fieldIdx: 0,
        key: '',
        fieldState: { mode: 'text', value: '' },
        error: null,
      }
      syncEnvFocus()
    }

    const submitEnvForm = async () => {
      if (!envForm || !editingGroupSlug) return
      try {
        await mut.setEnvVar(editingGroupSlug, envForm.key, envForm.fieldState)
        envForm = null
        host.exitEditMode?.()
      } catch (err) {
        envForm.error = err.message
        host.redraw()
      }
    }

    const activateEditorItem = async (
      group,
      item,
      { isSpace = false } = {},
    ) => {
      if (!item || !group) return
      if (item.kind === 'resourceToggle') {
        await mut.toggleArrayEntry(group.slug, 'resources', item.name)
      } else if (item.kind === 'skillToggle') {
        await mut.toggleArrayEntry(group.slug, 'skills', item.name)
      } else if (item.kind === 'agentToggle') {
        await mut.toggleAgentMembership(group.slug, item.slug)
      } else if (item.kind === 'cycle') {
        const opts = item.options || []
        const curIdx = Math.max(0, opts.indexOf(item.value))
        const nextVal = opts[(curIdx + 1) % opts.length]
        await mut.setScalar(group.slug, item.key, nextVal)
      } else if (item.kind === 'model' && !isSpace) {
        host.openModelPicker?.({
          title: `Model for group '${group.slug}'`,
          initialValue: item.rawValue || '',
          allowUnset: true,
          onSelect: async (picked) => {
            await mut.setScalar(group.slug, 'model', picked || '')
          },
        })
      } else if (
        (item.kind === 'text' ||
          item.kind === 'number' ||
          item.kind === 'list' ||
          item.kind === 'envVar') &&
        !isSpace
      ) {
        openInlineField(item)
      } else if (item.kind === 'promptFile' && !isSpace) {
        openPromptInEditor(group, item.resolvedPath)
      } else if (item.kind === 'addPrompt' && !isSpace) {
        openPromptForm()
      } else if (item.kind === 'addEnv' && !isSpace) {
        openEnvForm()
      } else if (item.kind === 'addResource' && !isSpace) {
        openResourceForm(null)
      }
    }

    return {
      id: 'groups',
      name: 'Groups',
      icon: { text: '⊞ ' },
      gotoKey: 'p',
      scopes: ['profile', 'agent'],
      isBuiltin: true,

      onScopeChange: () => {
        editingGroupSlug = null
        inlineEdit = null
      },

      renderBadge: ({ height, selected }) => {
        const store = getStore()
        const gCount = store ? store.listGroups().length : 0
        const rCount = store ? Object.keys(store.loadRawResources()).length : 0
        return {
          type: 'layout',
          direction: 'vertical',
          height,
          bg: selected ? THEME.cardBg : undefined,
          inner: [
            {
              type: 'layout',
              direction: 'horizontal',
              height: 1,
              inner: [
                { type: 'text', text: '⊞ ', fg: THEME.magenta, width: 2 },
                {
                  type: 'text',
                  text: 'Groups',
                  fg: selected ? THEME.accent : THEME.fg,
                  bold: selected,
                  width: 'fill',
                },
                { type: 'text', text: `${gCount}`, fg: THEME.muted },
              ],
            },
            ...(height >= 3
              ? [
                  {
                    type: 'text',
                    text: `  ${gCount} groups • ${rCount} resources`,
                    fg: THEME.muted,
                  },
                  {
                    type: 'text',
                    text: '  [n] group  [r] resource',
                    fg: THEME.muted,
                  },
                ]
              : []),
          ],
        }
      },

      renderMain: ({ scope }) => {
        const store = getStore()
        const editingGroup =
          editingGroupSlug && store ? store.loadGroup(editingGroupSlug) : null

        if (editingGroup) {
          const items = buildGroupEditorItems({
            store,
            group: editingGroup,
            loader,
            runtime,
            homeDir,
            repoRoot,
            fs,
          })
          return renderGroupEditor({
            group: editingGroup,
            items,
            cursor: editorCursor,
            inlineEdit,
            promptForm,
            envForm,
            resourceForm,
            handlers: {
              onBack: () => {
                editingGroupSlug = null
                host.redraw()
              },
              onSelectAndActivate: (item) => {
                editorCursor = Math.max(0, items.indexOf(item))
                activateEditorItem(editingGroup, item)
              },
              onInlineChange: (v) => {
                if (inlineEdit) inlineEdit.fieldState.value = v
              },
              onInlineSubmit: () => submitInlineField(),
              onPromptNameChange: (v) => {
                if (promptForm) {
                  promptForm.name = v
                  promptForm.error = null
                }
              },
              onSubmitPrompt: () => submitPromptForm(),
              onEnvKeyChange: (v) => {
                if (envForm) {
                  envForm.key = v
                  envForm.error = null
                }
              },
              onEnvValChange: (v) => {
                if (envForm) {
                  envForm.fieldState.value = v
                  envForm.error = null
                }
              },
              onSubmitEnv: () => submitEnvForm(),
              onResNameChange: (v) => {
                if (resourceForm) {
                  resourceForm.name = v
                  resourceForm.error = null
                }
              },
              onResPathChange: (v) => {
                if (resourceForm) {
                  resourceForm.path = v
                  resourceForm.error = null
                }
              },
              onSubmitResource: () => submitResourceForm(),
            },
          })
        }

        const items = getOverviewItems(scope)
        return renderGroupsList({
          scope,
          items,
          navIndex,
          groupForm,
          resourceForm,
          handlers: {
            onGroupNameChange: (v) => {
              if (groupForm) {
                groupForm.name = v
                groupForm.error = null
              }
            },
            onSubmitGroup: () => submitNewGroup(),
            onResNameChange: (v) => {
              if (resourceForm) {
                resourceForm.name = v
                resourceForm.error = null
              }
            },
            onResPathChange: (v) => {
              if (resourceForm) {
                resourceForm.path = v
                resourceForm.error = null
              }
            },
            onSubmitResource: () => submitResourceForm(),
            onClickGroup: (iIdx, slug) => {
              navIndex = iIdx
              if (scope.agent) mut.toggleAgentMembership(slug, scope.agent.slug)
              else openGroupEditor(slug)
            },
            onClickResource: (iIdx, item) => {
              navIndex = iIdx
              openResourceForm(item)
            },
          },
        })
      },

      onKey: (stroke, _ev, scope) => {
        const store = getStore()
        const editingGroup =
          editingGroupSlug && store ? store.loadGroup(editingGroupSlug) : null

        if (editingGroup) {
          const items = buildGroupEditorItems({
            store,
            group: editingGroup,
            loader,
            runtime,
            homeDir,
            repoRoot,
            fs,
          })
          const cur =
            items[
              Math.min(Math.max(0, editorCursor), Math.max(0, items.length - 1))
            ]

          if (stroke === 'escape' || stroke === 'h' || stroke === 'left') {
            editingGroupSlug = null
            return true
          }
          if (stroke === 'j' || stroke === 'down') {
            editorCursor = Math.min(
              Math.max(0, items.length - 1),
              editorCursor + 1,
            )
            return true
          }
          if (stroke === 'k' || stroke === 'up') {
            editorCursor = Math.max(0, editorCursor - 1)
            return true
          }
          if (stroke === 'y') {
            host.openInEditor?.(editingGroup.yamlPath)
            syncAll()
            return true
          }
          if (stroke === 'p') {
            openPromptInEditor(
              editingGroup,
              cur?.kind === 'promptFile' ? cur.resolvedPath : null,
            )
            return true
          }
          if (stroke === 'space' || stroke === 'enter') {
            activateEditorItem(editingGroup, cur, {
              isSpace: stroke === 'space',
            })
            return true
          }
          if (stroke === '?' && cur?.key && host.openPropertyHelp) {
            const meta = getPropertyMeta(cur.key, { label: cur.label })
            host.openPropertyHelp({
              ...meta,
              currentValue: cur.value || '(unset)',
            })
            return true
          }
          if (stroke === 'd' && cur) {
            if (cur.kind === 'promptFile') {
              mut.removePromptFile(editingGroup.slug, cur.name)
            } else if (cur.kind === 'envVar') {
              mut.removeEnvVar(editingGroup.slug, cur.key)
            } else if (cur.kind === 'resourceToggle') {
              host.confirm(`Unregister resource '${cur.name}'?`).then((ok) => {
                if (!ok) return
                store.removeResource(cur.name)
                syncAll().then(() => host.redraw())
              })
            }
            return true
          }
          return false
        }

        const items = getOverviewItems(scope)
        const cur =
          items[Math.min(Math.max(0, navIndex), Math.max(0, items.length - 1))]
        if (stroke === 'j' || stroke === 'down') {
          navIndex = Math.min(Math.max(0, items.length - 1), navIndex + 1)
          return true
        }
        if (stroke === 'k' || stroke === 'up') {
          navIndex = Math.max(0, navIndex - 1)
          return true
        }
        if (stroke === 'n') {
          openNewGroup()
          return true
        }
        if (stroke === 'r') {
          openResourceForm(cur?.kind === 'resource' ? cur : null)
          return true
        }
        if (stroke === 'space' && cur?.kind === 'group') {
          if (scope.agent) {
            mut.toggleAgentMembership(cur.group.slug, scope.agent.slug)
          } else {
            openGroupEditor(cur.group.slug)
          }
          return true
        }
        if ((stroke === 'enter' || stroke === 'e') && cur?.kind === 'group') {
          openGroupEditor(cur.group.slug)
          return true
        }
        if (
          (stroke === 'enter' || stroke === 'e') &&
          cur?.kind === 'resource'
        ) {
          openResourceForm(cur)
          return true
        }
        if (stroke === 'y' && cur?.kind === 'group') {
          host.openInEditor?.(cur.group.yamlPath)
          syncAll()
          return true
        }
        if (stroke === 'p' && cur?.kind === 'group') {
          openPromptInEditor(cur.group)
          return true
        }
        if (stroke === 'd' && cur) {
          if (!store) return true
          if (cur.kind === 'group') {
            host.confirm(`Delete group '${cur.group.slug}'?`).then((ok) => {
              if (!ok) return
              store.removeGroup(cur.group.slug)
              syncAll().then(() => host.redraw())
            })
          } else if (cur.kind === 'resource') {
            host.confirm(`Remove resource '${cur.name}'?`).then((ok) => {
              if (!ok) return
              store.removeResource(cur.name)
              syncAll().then(() => host.redraw())
            })
          }
          return true
        }
        return false
      },

      actions: [
        {
          id: 'groups.new',
          title: 'Groups: New Group',
          keyContext: 'plugin:groups',
          defaultKey: 'n',
          run: () => openNewGroup(),
        },
        {
          id: 'groups.resource.new',
          title: 'Groups: Add / Edit Resource',
          keyContext: 'plugin:groups',
          defaultKey: 'r',
          run: () => openResourceForm(null),
        },
      ],
    }
  }

module.exports = { GroupsBuiltinPlugin }
