import fs from 'node:fs'
import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import { BridgeCore, BridgeServer } from '../../src/bridge'

const SESSION_REPLACE_REASONS = new Set(['resume', 'new', 'fork', 'reload'])

export default function (pi: ExtensionAPI) {
  let currentCtx: ExtensionContext | null = null
  let bridgeServer: ReturnType<typeof BridgeServer> | null = null
  let bridgeCore: ReturnType<typeof BridgeCore> | null = null
  let pendingSwitchCwd: string | null = null

  pi.registerCommand('page-switch-context', {
    description: 'Switch active Pi session for a named page context',
    handler: async (args, ctx) => {
      const targetFile = args.trim()
      const targetCwd = pendingSwitchCwd
      pendingSwitchCwd = null
      if (!targetFile) {
        bridgeCore?.onContextSwitchFailed(
          new Error('Target session file missing.'),
        )
        return
      }
      try {
        if (targetCwd && fs.existsSync(targetCwd)) {
          process.chdir(targetCwd)
        }
        const res = await ctx.switchSession(targetFile)
        if ((res as any)?.cancelled) {
          bridgeCore?.onContextSwitchFailed(
            new Error('Context switch was cancelled.'),
          )
        }
      } catch (err: any) {
        bridgeCore?.onContextSwitchFailed(err)
      }
    },
  })

  pi.events.on('page:midrun-compact-start', () => {
    bridgeCore?.beginMidRunCompaction()
  })

  pi.events.on('page:midrun-compact-end', () => {
    bridgeCore?.endMidRunCompaction()
  })

  pi.on('session_start', async (_event, ctx) => {
    currentCtx = ctx
    const socketPath = process.env.PAGE_CONTROL_SOCKET
    if (!socketPath) return

    if (bridgeServer && bridgeCore) {
      bridgeCore.onSessionStarted()
      return
    }

    bridgeCore = BridgeCore({
      sendUserMessage: (message: string, opts?: any) =>
        pi.sendUserMessage(message, opts),
      abort: () => {
        pi.events.emit('page:midrun-compact-cancel', {})
        currentCtx?.abort()
      },
      switchSession: (sessionFile: string, cwd?: string) => {
        pendingSwitchCwd = cwd || null
        setImmediate(() => {
          pi.sendUserMessage(`/page-switch-context ${sessionFile}`, {
            expandPromptTemplates: true,
          })
        })
      },
      getInfo: () => ({
        agent: process.env.PAGE_AGENT || '',
        home: process.env.PAGE_AGENT_HOME || '',
        sessionId: currentCtx?.sessionManager.getSessionId() || '',
        sessionFile: currentCtx?.sessionManager.getSessionFile() || '',
        sessionName: pi.getSessionName() || '',
        cwd: currentCtx?.cwd || process.cwd(),
      }),
      isIdle: () => (currentCtx ? currentCtx.isIdle() : true),
      idleTimeoutMs: Number(process.env.PAGE_IDLE_TIMEOUT_MS || 0) || 0,
      onIdleTimeout: () => {
        console.log('[control-bridge] Idle timeout reached; sleeping.')
        const stopPromise = bridgeServer?.stop?.() || Promise.resolve()
        bridgeCore?.shutdown?.()
        Promise.resolve(stopPromise).finally(() => process.exit(0))
      },
    })

    bridgeServer = BridgeServer({ socketPath, core: bridgeCore })
    try {
      await bridgeServer.start()
    } catch (err: any) {
      const msg = `[control-bridge] Failed to bind ${socketPath}: ${err?.message || err}`
      if (ctx.hasUI) ctx.ui.notify(msg, 'error')
      else console.error(msg)
    }
  })

  const notifyIfUserPersisted = (ctx: any) => {
    const active = currentCtx || ctx
    const sessionFile = active?.sessionManager?.getSessionFile?.() || ''
    const entries = active?.sessionManager?.getEntries?.() || []
    const hasUserEntry = entries.some(
      (e: any) => e?.type === 'message' && e?.message?.role === 'user',
    )
    if (hasUserEntry && (!sessionFile || fs.existsSync(sessionFile))) {
      bridgeCore?.onUserMessagePersisted({ sessionFile: sessionFile || null })
    }
  }

  pi.on('agent_start', async (_event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onAgentStart()
  })

  pi.on('message_end', async (event, ctx) => {
    currentCtx = ctx
    if ((event as any)?.message?.role === 'user') {
      setImmediate(() => notifyIfUserPersisted(ctx))
    }
  })

  pi.on('tool_execution_end', async (event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onToolExecutionEnd({ toolName: event.toolName })
  })

  pi.on('turn_end', async (event, ctx) => {
    currentCtx = ctx
    notifyIfUserPersisted(ctx)
    bridgeCore?.onTurnEnd({ message: event.message })
  })

  pi.on('agent_settled', async (event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onAgentSettled({ aborted: Boolean(event?.aborted) })
  })

  pi.on('session_shutdown', async (event) => {
    currentCtx = null
    const reason = (event as any)?.reason
    if (reason && SESSION_REPLACE_REASONS.has(reason)) {
      return
    }
    if (bridgeServer) {
      await bridgeServer.stop()
      bridgeServer = null
    }
    bridgeCore = null
  })
}
