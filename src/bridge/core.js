const { exec } = require('node:child_process')
const {
  extractAssistantText,
  isEditTool,
  buildTurnResult,
} = require('./telemetry')

const defaultRunPullCommand = (command) =>
  new Promise((resolve, reject) => {
    exec(command, { maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error(stderr?.trim() || err.message))
        return
      }
      const trimmed = String(stdout || '').trim()
      if (!trimmed) {
        resolve({ skip: true })
        return
      }
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && typeof parsed === 'object') {
          resolve(parsed)
          return
        }
      } catch {}
      resolve({ message: trimmed, hasMore: false })
    })
  })

const BridgeCore = ({
  sendUserMessage,
  abort = () => {},
  switchSession = () => {},
  getInfo = () => ({}),
  isIdle = () => true,
  runPullCommand = defaultRunPullCommand,
  idleTimeoutMs = 0,
  onIdleTimeout = null,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
} = {}) => {
  let busy = false
  let shuttingDown = false
  let activeRun = null
  let midRunCompacting = false
  let contextSwitching = false
  let switchingTarget = null
  let externalAbort = false
  let lastResult = null
  let idleTimer = null
  const queue = []

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimer(idleTimer)
      idleTimer = null
    }
  }

  const armIdleTimer = () => {
    clearIdleTimer()
    if (
      !idleTimeoutMs ||
      idleTimeoutMs <= 0 ||
      shuttingDown ||
      busy ||
      midRunCompacting ||
      contextSwitching ||
      queue.length > 0 ||
      !isIdle()
    ) {
      return
    }
    idleTimer = setTimer(() => {
      idleTimer = null
      if (
        !shuttingDown &&
        !busy &&
        !midRunCompacting &&
        !contextSwitching &&
        queue.length === 0 &&
        isIdle()
      ) {
        onIdleTimeout?.()
      }
    }, idleTimeoutMs)
    idleTimer?.unref?.()
  }

  const createRun = ({ id = '', op = 'tui', message = '', waiters = [] }) => ({
    id,
    op,
    message,
    waiters: [...waiters],
    hadToolUse: false,
    hadEdit: false,
    assistantText: '',
  })

  const resolveWaiters = (waiters, payload) => {
    for (const waiter of waiters) {
      const resolve = typeof waiter === 'function' ? waiter : waiter?.resolve
      try {
        resolve?.(payload)
      } catch {}
    }
  }

  const notifyWaiters = (waiters, event) => {
    for (const waiter of waiters) {
      if (typeof waiter === 'object' && waiter?.notify) {
        try {
          waiter.notify(event)
        } catch {}
      }
    }
  }

  const needsContextSwitch = (item) => {
    const targetFile = item?.targetContext?.sessionFile
    if (!targetFile) return false
    const currentFile = getInfo()?.sessionFile
    return currentFile !== targetFile
  }

  const findCoalescedQueued = (coalesceKey) => {
    if (!coalesceKey) return null
    const idx = queue.findIndex(
      (q) => !q.cancelled && q.op === 'follow' && q.coalesceKey === coalesceKey,
    )
    return idx >= 0 ? { item: queue[idx], position: idx + 1 } : null
  }

  const deliverItem = (item, message) => {
    activeRun.message = message
    sendUserMessage(message)
    notifyWaiters(activeRun.waiters, {
      event: 'dispatched',
      id: item.id || null,
      op: item.op,
    })
  }

  const failActiveRun = (err) => {
    const failed = activeRun
    activeRun = null
    busy = false
    resolveWaiters(failed?.waiters || [], {
      ok: false,
      error: err?.message || String(err),
    })
    pumpQueue()
  }

  const dispatchRun = (item) => {
    clearIdleTimer()
    activeRun = createRun(item)
    busy = true
    if (!item.pullCommand) {
      try {
        deliverItem(item, item.message)
      } catch (err) {
        failActiveRun(err)
      }
      return
    }

    Promise.resolve()
      .then(() => runPullCommand(item.pullCommand))
      .then((pulled) => {
        if (shuttingDown || !activeRun) return
        const msg = String(pulled?.message || '').trim()
        if (pulled?.skip || !msg) {
          const skipped = activeRun
          activeRun = null
          busy = false
          if (String(message).trim()) activeRun.assistantText = ''
          resolveWaiters(skipped.waiters, {
            ok: true,
            skipped: true,
            assistantText: '',
            hadToolUse: false,
            hadEdit: false,
            isIdleExit: true,
          })
          pumpQueue()
          armIdleTimer()
          return
        }
        if (
          pulled?.hasMore &&
          item.coalesceKey &&
          !findCoalescedQueued(item.coalesceKey)
        ) {
          enqueue({
            id: '',
            op: 'follow',
            message: '',
            coalesceKey: item.coalesceKey,
            pullCommand: item.pullCommand,
            targetContext: item.targetContext,
            waiters: [],
            cancelled: false,
          })
        }
        deliverItem(item, msg)
      })
      .catch((err) => {
        if (shuttingDown) return
        failActiveRun(err)
      })
  }

  const pumpQueue = () => {
    if (busy || midRunCompacting || contextSwitching) return
    while (queue.length > 0) {
      const next = queue.shift()
      if (next.cancelled) continue
      if (needsContextSwitch(next)) {
        contextSwitching = true
        switchingTarget = next.targetContext.sessionFile
        queue.unshift(next)
        try {
          switchSession(next.targetContext.sessionFile, next.targetContext.cwd)
        } catch (err) {
          onContextSwitchFailed(err)
          return
        }
        if (
          contextSwitching &&
          getInfo()?.sessionFile === next.targetContext.sessionFile
        ) {
          contextSwitching = false
          switchingTarget = null
          continue
        }
        return
      }
      dispatchRun(next)
      return
    }
  }

  const onSessionStarted = () => {
    contextSwitching = false
    switchingTarget = null
    pumpQueue()
    armIdleTimer()
  }

  const onContextSwitchFailed = (err) => {
    const failedTarget = switchingTarget
    contextSwitching = false
    switchingTarget = null
    const message = err?.message || String(err || 'Context switch failed.')
    const kept = []
    for (const item of queue) {
      if (
        !item.cancelled &&
        failedTarget &&
        item.targetContext?.sessionFile === failedTarget
      ) {
        resolveWaiters(item.waiters, { ok: false, error: message })
      } else {
        kept.push(item)
      }
    }
    queue.splice(0, queue.length, ...kept)
    pumpQueue()
  }

  const enqueue = (item, { front = false } = {}) => {
    clearIdleTimer()
    if (front) queue.unshift(item)
    else queue.push(item)
  }

  const attachQueuedWaiter = (item, resolve, notify) => {
    item.waiters.push({ resolve, notify })
    return () => {
      item.cancelled = true
      const idx = queue.indexOf(item)
      if (idx >= 0) queue.splice(idx, 1)
    }
  }

  const onAgentStart = () => {
    clearIdleTimer()
    if (!activeRun) activeRun = createRun({ op: 'tui' })
    busy = true
  }

  const beginMidRunCompaction = () => {
    midRunCompacting = true
    externalAbort = false
  }

  const endMidRunCompaction = () => {
    midRunCompacting = false
    externalAbort = false
  }

  const onToolExecutionEnd = ({ toolName } = {}) => {
    clearIdleTimer()
    if (!activeRun) return
    activeRun.hadToolUse = true
    if (isEditTool(toolName)) activeRun.hadEdit = true
  }

  const onTurnEnd = ({ message } = {}) => {
    clearIdleTimer()
    if (!activeRun) return
    const text = extractAssistantText(message)
    if (text) activeRun.assistantText = text
  }

  const onUserMessagePersisted = ({
    sessionFile = null,
    entryId = null,
  } = {}) => {
    if (!activeRun) return false
    activeRun.persisted = true
    let notified = 0
    for (const waiter of activeRun.waiters || []) {
      if (
        typeof waiter === 'object' &&
        waiter?.notify &&
        !waiter.persistedAcked
      ) {
        waiter.persistedAcked = true
        notified++
        try {
          waiter.notify({
            event: 'persisted',
            id: activeRun.id || null,
            op: activeRun.op,
            ...(sessionFile ? { sessionFile } : {}),
            ...(entryId ? { entryId } : {}),
          })
        } catch {}
      }
    }
    return notified > 0
  }

  const onAgentSettled = ({ aborted = false } = {}) => {
    if (midRunCompacting && aborted && !externalAbort) {
      return
    }
    const finished = activeRun
    activeRun = null
    busy = false
    midRunCompacting = false
    externalAbort = false
    if (finished) {
      const result = buildTurnResult(finished, { aborted })
      if (finished.persisted) result.persisted = true
      lastResult = { ...result, op: finished.op, settledAt: Date.now() }
      resolveWaiters(finished.waiters, result)
    }
    pumpQueue()
    armIdleTimer()
  }

  const flushQueue = () => {
    const drained = queue.splice(0, queue.length)
    for (const item of drained) {
      resolveWaiters(item.waiters, {
        ok: true,
        aborted: true,
        cancelled: true,
        assistantText: '',
        hadToolUse: false,
        hadEdit: false,
        isIdleExit: false,
      })
    }
    return drained.length
  }

  const handleStatus = () => ({
    ok: true,
    ...getInfo(),
    busy: busy || midRunCompacting || contextSwitching || !isIdle(),
    midRunCompacting,
    contextSwitching,
    queueDepth: queue.length,
    queue: queue.map((item, idx) => ({
      position: idx + 1,
      id: item.id || null,
      op: item.op,
      context: item.targetContext?.sessionName || null,
      preview: String(item.message || '').slice(0, 80),
    })),
    activeOp: activeRun?.op || null,
    lastResult,
  })

  const handleRequest = (req, respond, notify = () => {}) => {
    const {
      id = '',
      op,
      message = '',
      await: shouldAwait = false,
      targetContext = null,
    } = req || {}
    const runBusy = busy || midRunCompacting || contextSwitching || !isIdle()

    if (op === 'status') {
      respond(handleStatus())
      return () => {}
    }

    if (op === 'switch_context') {
      if (runBusy || queue.length > 0) {
        respond({
          ok: false,
          error:
            'Agent is busy or has queued work; wait for idle or interrupt first.',
        })
        return () => {}
      }
      respond({ ok: true, switching: true })
      switchSession(req.sessionFile, req.cwd)
      return () => {}
    }

    if (op === 'steer') {
      if (!String(message).trim()) {
        respond({ ok: false, error: 'Steer message is required.' })
        return () => {}
      }
      if (!runBusy && queue.length === 0) {
        const waiters = shouldAwait ? [{ resolve: respond, notify }] : []
        dispatchRun({ id, op: 'steer', message, waiters })
        if (!shouldAwait) {
          respond({ ok: true, queued: false, delivered: 'immediate' })
        }
        return () => {}
      }
      if (runBusy && !contextSwitching) {
        if (!activeRun) activeRun = createRun({ op: 'tui' })
        sendUserMessage(message, { deliverAs: 'steer' })
        if (shouldAwait) {
          activeRun.waiters.push({ resolve: respond, notify })
        } else {
          respond({ ok: true, queued: false, delivered: 'steer' })
        }
        return () => {}
      }
      // Micro-window: idle while queue has pending item, or context switch in progress
      const item = { id, op: 'steer', message, waiters: [], cancelled: false }
      enqueue(item, { front: true })
      if (shouldAwait) return attachQueuedWaiter(item, respond, notify)
      respond({ ok: true, queued: true, position: 1 })
      return () => {}
    }

    if (op === 'follow') {
      const coalesceKey = req.coalesceKey ? String(req.coalesceKey) : null
      const pullCommand = req.pullCommand ? String(req.pullCommand) : null
      if (!String(message).trim() && !pullCommand) {
        respond({ ok: false, error: 'Follow message is required.' })
        return () => {}
      }
      if (coalesceKey) {
        const existing = findCoalescedQueued(coalesceKey)
        if (existing) {
          if (pullCommand && !existing.item.pullCommand) {
            existing.item.pullCommand = pullCommand
          }
          if (String(message).trim() && !existing.item.pullCommand) {
            existing.item.message = message
          }
          if (shouldAwait) {
            return attachQueuedWaiter(existing.item, respond, notify)
          }
          respond({
            ok: true,
            queued: true,
            coalesced: true,
            position: existing.position,
          })
          return () => {}
        }
      }
      const item = {
        id,
        op: 'follow',
        message,
        ...(coalesceKey ? { coalesceKey } : {}),
        ...(pullCommand ? { pullCommand } : {}),
        targetContext,
        waiters: [],
        cancelled: false,
      }
      if (!runBusy && queue.length === 0 && !needsContextSwitch(item)) {
        if (shouldAwait) item.waiters.push({ resolve: respond, notify })
        dispatchRun(item)
        if (!shouldAwait) {
          respond({ ok: true, queued: false, delivered: 'immediate' })
        }
        return () => {}
      }
      enqueue(item)
      const cancelWaiter = shouldAwait
        ? attachQueuedWaiter(item, respond, notify)
        : () => {}
      if (!runBusy && !contextSwitching) {
        pumpQueue()
      }
      if (!shouldAwait) {
        respond({
          ok: true,
          queued: true,
          switching: Boolean(needsContextSwitch(item)),
          position: queue.length,
        })
      }
      return cancelWaiter
    }

    if (op === 'interrupt') {
      const cancel = Boolean(req.cancel)
      const cancelledCount = cancel ? flushQueue() : 0
      const hasMessage = Boolean(String(message).trim())

      if (runBusy) {
        externalAbort = true
        const wasCompacting = midRunCompacting
        midRunCompacting = false
        let cancelWaiter = () => {}
        if (hasMessage) {
          const item = {
            id,
            op: 'interrupt',
            message,
            targetContext,
            waiters: [],
            cancelled: false,
          }
          enqueue(item, { front: true })
          if (shouldAwait) {
            cancelWaiter = attachQueuedWaiter(item, respond, notify)
          }
        } else if (shouldAwait && activeRun) {
          activeRun.waiters.push({ resolve: respond, notify })
        } else if (shouldAwait) {
          respond({
            ok: true,
            aborted: true,
            cancelledCount,
            assistantText: '',
            hadToolUse: false,
            hadEdit: false,
            isIdleExit: false,
          })
        }

        if (wasCompacting && activeRun && isIdle()) {
          const finished = activeRun
          activeRun = null
          busy = false
          externalAbort = false
          const result = buildTurnResult(finished, { aborted: true })
          lastResult = { ...result, op: finished.op, settledAt: Date.now() }
          resolveWaiters(finished.waiters, result)
          pumpQueue()
        } else {
          abort()
        }
        if (!shouldAwait) {
          respond({
            ok: true,
            abortedActive: true,
            queued: hasMessage,
            cancelledCount,
          })
        }
        return cancelWaiter
      }

      if (hasMessage) {
        const waiters = shouldAwait ? [{ resolve: respond, notify }] : []
        dispatchRun({ id, op: 'interrupt', message, waiters })
        if (!shouldAwait) {
          respond({
            ok: true,
            abortedActive: false,
            delivered: 'immediate',
            cancelledCount,
          })
        }
        return () => {}
      }

      respond({
        ok: true,
        abortedActive: false,
        cancelledCount,
        aborted: false,
        assistantText: '',
        hadToolUse: false,
        hadEdit: false,
        isIdleExit: false,
      })
      return () => {}
    }

    respond({ ok: false, error: `Unknown bridge operation: ${op}` })
    return () => {}
  }

  const shutdown = () => {
    shuttingDown = true
    clearIdleTimer()
    const errPayload = { ok: false, error: 'Agent session shut down.' }
    if (activeRun) {
      resolveWaiters(activeRun.waiters, errPayload)
      activeRun = null
    }
    busy = false
    contextSwitching = false
    switchingTarget = null
    const drained = queue.splice(0, queue.length)
    for (const item of drained) resolveWaiters(item.waiters, errPayload)
  }

  armIdleTimer()

  return {
    onAgentStart,
    onUserMessagePersisted,
    beginMidRunCompaction,
    endMidRunCompaction,
    onToolExecutionEnd,
    onTurnEnd,
    onAgentSettled,
    onSessionStarted,
    onContextSwitchFailed,
    handleStatus,
    handleRequest,
    shutdown,
  }
}

module.exports = {
  BridgeCore,
}
