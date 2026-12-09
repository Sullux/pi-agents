const {
  extractAssistantText,
  isEditTool,
  buildTurnResult,
} = require('./telemetry')

const BridgeCore = ({
  sendUserMessage,
  abort = () => {},
  switchSession = () => {},
  getInfo = () => ({}),
  isIdle = () => true,
} = {}) => {
  let busy = false
  let activeRun = null
  let midRunCompacting = false
  let externalAbort = false
  let lastResult = null
  const queue = []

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
    for (const resolve of waiters) {
      try {
        resolve(payload)
      } catch {}
    }
  }

  const dispatchRun = (item) => {
    activeRun = createRun(item)
    busy = true
    try {
      sendUserMessage(item.message)
    } catch (err) {
      const failed = activeRun
      activeRun = null
      busy = false
      resolveWaiters(failed.waiters, {
        ok: false,
        error: err?.message || String(err),
      })
      pumpQueue()
    }
  }

  const pumpQueue = () => {
    while (queue.length > 0) {
      const next = queue.shift()
      if (!next.cancelled) {
        dispatchRun(next)
        return
      }
    }
  }

  const enqueue = (item, { front = false } = {}) => {
    if (front) queue.unshift(item)
    else queue.push(item)
  }

  const attachQueuedWaiter = (item, resolve) => {
    item.waiters.push(resolve)
    return () => {
      item.cancelled = true
      const idx = queue.indexOf(item)
      if (idx >= 0) queue.splice(idx, 1)
    }
  }

  const onAgentStart = () => {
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
    if (!activeRun) return
    activeRun.hadToolUse = true
    if (isEditTool(toolName)) activeRun.hadEdit = true
  }

  const onTurnEnd = ({ message } = {}) => {
    if (!activeRun) return
    const text = extractAssistantText(message)
    if (text) activeRun.assistantText = text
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
      lastResult = { ...result, op: finished.op, settledAt: Date.now() }
      resolveWaiters(finished.waiters, result)
    }
    pumpQueue()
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
    busy: busy || midRunCompacting || !isIdle(),
    midRunCompacting,
    queueDepth: queue.length,
    queue: queue.map((item, idx) => ({
      position: idx + 1,
      id: item.id || null,
      op: item.op,
      preview: String(item.message || '').slice(0, 80),
    })),
    activeOp: activeRun?.op || null,
    lastResult,
  })

  const handleRequest = (req, respond) => {
    const { id = '', op, message = '', await: shouldAwait = false } = req || {}
    const runBusy = busy || midRunCompacting || !isIdle()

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
      switchSession(req.sessionFile)
      return () => {}
    }

    if (op === 'steer') {
      if (!String(message).trim()) {
        respond({ ok: false, error: 'Steer message is required.' })
        return () => {}
      }
      if (!runBusy && queue.length === 0) {
        const waiters = shouldAwait ? [respond] : []
        dispatchRun({ id, op: 'steer', message, waiters })
        if (!shouldAwait) {
          respond({ ok: true, queued: false, delivered: 'immediate' })
        }
        return () => {}
      }
      if (runBusy) {
        if (!activeRun) activeRun = createRun({ op: 'tui' })
        sendUserMessage(message, { deliverAs: 'steer' })
        if (shouldAwait) {
          activeRun.waiters.push(respond)
        } else {
          respond({ ok: true, queued: false, delivered: 'steer' })
        }
        return () => {}
      }
      // Micro-window: idle while queue has pending item
      const item = { id, op: 'steer', message, waiters: [], cancelled: false }
      enqueue(item, { front: true })
      if (shouldAwait) return attachQueuedWaiter(item, respond)
      respond({ ok: true, queued: true, position: 1 })
      return () => {}
    }

    if (op === 'follow') {
      if (!String(message).trim()) {
        respond({ ok: false, error: 'Follow message is required.' })
        return () => {}
      }
      if (!runBusy && queue.length === 0) {
        const waiters = shouldAwait ? [respond] : []
        dispatchRun({ id, op: 'follow', message, waiters })
        if (!shouldAwait) {
          respond({ ok: true, queued: false, delivered: 'immediate' })
        }
        return () => {}
      }
      const item = { id, op: 'follow', message, waiters: [], cancelled: false }
      enqueue(item)
      if (shouldAwait) return attachQueuedWaiter(item, respond)
      respond({ ok: true, queued: true, position: queue.length })
      return () => {}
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
            waiters: [],
            cancelled: false,
          }
          enqueue(item, { front: true })
          if (shouldAwait) cancelWaiter = attachQueuedWaiter(item, respond)
        } else if (shouldAwait && activeRun) {
          activeRun.waiters.push(respond)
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
        const waiters = shouldAwait ? [respond] : []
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
    const errPayload = { ok: false, error: 'Agent session shut down.' }
    if (activeRun) {
      resolveWaiters(activeRun.waiters, errPayload)
      activeRun = null
    }
    busy = false
    const drained = queue.splice(0, queue.length)
    for (const item of drained) resolveWaiters(item.waiters, errPayload)
  }

  return {
    onAgentStart,
    beginMidRunCompaction,
    endMidRunCompaction,
    onToolExecutionEnd,
    onTurnEnd,
    onAgentSettled,
    handleStatus,
    handleRequest,
    shutdown,
  }
}

module.exports = {
  BridgeCore,
}
