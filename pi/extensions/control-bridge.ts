import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import { BridgeCore, BridgeServer } from '../../src/bridge'

export default function (pi: ExtensionAPI) {
  let currentCtx: ExtensionContext | null = null
  let bridgeServer: ReturnType<typeof BridgeServer> | null = null
  let bridgeCore: ReturnType<typeof BridgeCore> | null = null

  pi.registerCommand('page-switch-context', {
    description: 'Switch active Pi session for a named page context',
    handler: async (args, ctx) => {
      const targetFile = args.trim()
      if (!targetFile) return
      await ctx.switchSession(targetFile)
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

    if (bridgeServer) {
      await bridgeServer.stop()
      bridgeServer = null
    }

    bridgeCore = BridgeCore({
      sendUserMessage: (message: string, opts?: any) =>
        pi.sendUserMessage(message, opts),
      abort: () => {
        pi.events.emit('page:midrun-compact-cancel', {})
        currentCtx?.abort()
      },
      switchSession: (sessionFile: string) => {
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

  pi.on('agent_start', async (_event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onAgentStart()
  })

  pi.on('tool_execution_end', async (event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onToolExecutionEnd({ toolName: event.toolName })
  })

  pi.on('turn_end', async (event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onTurnEnd({ message: event.message })
  })

  pi.on('agent_settled', async (event, ctx) => {
    currentCtx = ctx
    bridgeCore?.onAgentSettled({ aborted: Boolean(event?.aborted) })
  })

  pi.on('session_shutdown', async () => {
    currentCtx = null
    if (bridgeServer) {
      await bridgeServer.stop()
      bridgeServer = null
    }
    bridgeCore = null
  })
}
