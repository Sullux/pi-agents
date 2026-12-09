import type {
  ExtensionAPI,
  ExtensionContext,
} from '@earendil-works/pi-coding-agent'
import { MemoryStore } from '../../skills/memory/lib/store'
import {
  MemoryBridge,
  resolveMemoryBridgeDbPath,
} from '../../src/runtime/memoryBridge'

const extractResultText = (content: any): string => {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block: any) => block?.type === 'text' && block.text)
    .map((block: any) => block.text)
    .join('\n')
}

export default function (pi: ExtensionAPI) {
  let store: ReturnType<typeof MemoryStore> | null = null
  let bridge: ReturnType<typeof MemoryBridge> | null = null

  const ensureBridge = (ctx: ExtensionContext) => {
    if (!store) {
      const dbPath = resolveMemoryBridgeDbPath({ env: process.env })
      store = MemoryStore({ dbPath })
    }
    if (!bridge) {
      bridge = MemoryBridge({ store })
    }
    return bridge
  }

  pi.on('session_start', async (_event, ctx) => {
    const active = ensureBridge(ctx)
    active.onSessionStart({
      sessionId: ctx.sessionManager.getSessionId() || '',
      sessionName: pi.getSessionName() || process.env.PAGE_CONTEXT || '',
      cwd: ctx.cwd || process.cwd(),
      branchEntries: ctx.sessionManager.getBranch?.() || [],
    })
  })

  pi.on('before_agent_start', async (event, ctx) => {
    const active = ensureBridge(ctx)
    const injection = active.onBeforeAgentStart({
      prompt: (event as any).prompt || '',
      messageType: (event as any).messageType || 'user',
    })
    if (!injection) return
    return {
      message: {
        customType: 'page-memory-recall',
        content: injection.content,
        display: false,
      },
    }
  })

  pi.on('tool_result', async (event, ctx) => {
    const active = ensureBridge(ctx)
    const hint = active.onToolResult({
      toolName: event.toolName,
      input: event.input,
      isError: Boolean(event.isError),
      resultText: extractResultText(event.content),
    })
    if (!hint) return
    const nextContent = [
      ...(Array.isArray(event.content) ? event.content : []),
      { type: 'text' as const, text: `\n${hint}` },
    ]
    return {
      content: nextContent,
      ...(event.structuredContent !== undefined
        ? { structuredContent: event.structuredContent }
        : {}),
    }
  })

  pi.on('turn_end', async (event, ctx) => {
    const active = ensureBridge(ctx)
    active.onTurnEnd({ message: event.message })
  })

  pi.on('agent_settled', async (event, ctx) => {
    if (!bridge) return
    const entryId = ctx.sessionManager.getLeafId?.() || ''
    await bridge.onAgentSettled({
      aborted: Boolean((event as any)?.aborted),
      sessionId: ctx.sessionManager.getSessionId() || '',
      entryId,
    })
  })

  pi.on('session_compact', async (event) => {
    if (!bridge) return
    const entry = (event as any)?.compactionEntry || {}
    const res = await bridge.onSessionCompact({
      summary: entry.summary || '',
      entryId: entry.id || '',
      timestamp: Date.parse(entry.timestamp || '') || Date.now(),
    })
    if (res?.reseedContent) {
      pi.sendMessage(
        {
          customType: 'page-memory-reseed',
          content: res.reseedContent,
          display: false,
        },
        { deliverAs: 'nextTurn' },
      )
    }
  })

  pi.on('session_shutdown', async () => {
    bridge = null
    if (store) {
      await store.close()
      store = null
    }
  })
}
