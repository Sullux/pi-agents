const { execFile } = require('node:child_process')
const {
  interpolate,
  matchesSubscription,
  renderSubscriptionPrompt,
} = require('./router')

const defaultExecFile = (bin, args) =>
  new Promise((resolve) => {
    execFile(
      bin,
      args,
      { maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            exitCode: typeof err.code === 'number' ? err.code : 1,
            stdout: stdout || '',
            stderr: stderr || err.message,
          })
          return
        }
        resolve({ exitCode: 0, stdout: stdout || '', stderr: stderr || '' })
      },
    )
  })

const buildMemoryArgs = ({ event, email, target }) => {
  const p = event.payload || {}
  const emailId = p.emailId || p.id || email?.id || ''
  const account = p.account || email?.account || 'default'
  const subject = p.subject || email?.subject || '(no subject)'
  const from = p.from || email?.fromAddress || 'unknown'
  const folder = p.folder || email?.folder || 'INBOX'
  const context = target.context || `Email: ${account}`

  let content = ''
  if (event.type === 'email.quarantined') {
    content = `Quarantined email from ${from} (${subject}): ${p.summary || ''} [reason: ${p.reason || ''}]`
  } else {
    const snippet = email?.snippet || p.snippet || ''
    content = `Email from ${from} in ${folder} (${subject}): ${snippet}`
  }

  return [
    'record',
    content,
    '--key',
    `email:${emailId}`,
    '--kind',
    'fact',
    '--context',
    context,
    '--tags',
    ['email', folder.toLowerCase(), event.type].join(','),
  ]
}

const dispatchEventTargets = async ({
  store,
  subscriptions = [],
  targets = [],
  execImpl = defaultExecFile,
  pageBin = 'page',
  memoryBin = 'memory',
  stdout = () => {},
}) => {
  const results = []

  for (const sub of subscriptions) {
    const cursorId = `sub:${sub.id}`
    const sinceSeq = store.getDispatchCursor(cursorId)
    const events = store.listEvents({ sinceSeq, limit: 200 })
    let maxSeq = sinceSeq

    for (const evt of events) {
      if (evt.seq > maxSeq) maxSeq = evt.seq
      const emailId =
        evt.payload?.emailId || evt.payload?.id || evt.payload?.messageId || ''
      const email = emailId ? store.get(emailId) : null
      if (!matchesSubscription(sub, evt, email)) continue

      const prompt = renderSubscriptionPrompt(sub, evt, email)
      const context = interpolate(sub.context || 'Email: {{account}}', {
        account: evt.payload?.account || email?.account || 'default',
        folder:
          evt.payload?.folder ||
          evt.payload?.toFolder ||
          email?.folder ||
          'INBOX',
      })

      if (sub.action === 'page-follow' || !sub.action) {
        if (!sub.agent) continue
        const args = ['follow', sub.agent, '--context', context, prompt]
        const res = await execImpl(pageBin, args)
        results.push({
          subscriptionId: sub.id,
          eventId: evt.id,
          eventType: evt.type,
          action: 'page-follow',
          exitCode: res.exitCode,
        })
      } else if (sub.action === 'exec' && sub.command) {
        const res = await execImpl(sub.command, [
          JSON.stringify({ event: evt, context, prompt }),
        ])
        results.push({
          subscriptionId: sub.id,
          eventId: evt.id,
          eventType: evt.type,
          action: 'exec',
          exitCode: res.exitCode,
        })
      }
    }

    if (maxSeq > sinceSeq) {
      await store.setDispatchCursor(cursorId, maxSeq)
    }
  }

  for (const target of targets) {
    const targetId = `target:${target.id || target.type}`
    const sinceSeq = store.getDispatchCursor(targetId)
    const events = store.listEvents({ sinceSeq, limit: 200 })
    let maxSeq = sinceSeq
    const onList = Array.isArray(target.on)
      ? target.on
      : ['email.allowed', 'email.quarantined']

    for (const evt of events) {
      if (evt.seq > maxSeq) maxSeq = evt.seq
      if (!onList.includes(evt.type)) continue
      const emailId =
        evt.payload?.emailId || evt.payload?.id || evt.payload?.messageId || ''
      const email = emailId ? store.get(emailId) : null
      if (
        Array.isArray(target.folders) &&
        target.folders.length > 0 &&
        !target.folders.includes(evt.payload?.folder || email?.folder)
      ) {
        continue
      }

      if (target.type === 'memory') {
        const memArgs = buildMemoryArgs({ event: evt, email, target })
        const res = target.scriptPath
          ? await execImpl(process.execPath, [target.scriptPath, ...memArgs])
          : await execImpl(target.bin || memoryBin, memArgs)
        results.push({
          targetId,
          eventId: evt.id,
          type: 'memory',
          exitCode: res.exitCode,
        })
      } else if (target.type === 'jsonl') {
        stdout(`${JSON.stringify({ event: evt, emailId })}\n`)
        results.push({ targetId, eventId: evt.id, type: 'jsonl', exitCode: 0 })
      } else if (target.type === 'exec' && target.command) {
        const res = await execImpl(target.command, [JSON.stringify(evt)])
        results.push({
          targetId,
          eventId: evt.id,
          type: 'exec',
          exitCode: res.exitCode,
        })
      }
    }

    if (maxSeq > sinceSeq) {
      await store.setDispatchCursor(targetId, maxSeq)
    }
  }

  return results
}

module.exports = {
  buildMemoryArgs,
  dispatchEventTargets,
}
