import { uuidv7 } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  convertToLlm,
  serializeConversation,
} from '@earendil-works/pi-coding-agent'
import {
  buildCompactionSummaryPrompt,
  isMidRunToolTurn,
  parsePreserveList,
  resolveCompactionPolicy,
  shouldTriggerCompaction,
} from '../../src/runtime/compactionPolicy'

export default function (pi: ExtensionAPI) {
  let midRunCompacting = false
  let midRunCancelled = false

  pi.events.on('page:midrun-compact-cancel', () => {
    if (midRunCompacting) {
      midRunCancelled = true
    }
  })

  const notify = (
    ctx: any,
    msg: string,
    level: 'info' | 'warning' | 'error' = 'info',
  ) => {
    if (ctx?.hasUI) {
      ctx.ui.notify(msg, level)
    } else if (level === 'error') {
      console.error(msg)
    } else if (level === 'warning') {
      console.warn(msg)
    } else {
      console.log(msg)
    }
  }

  const getPolicy = (ctx: any) => {
    const usage = ctx.getContextUsage()
    const modelId = ctx.model?.id || ''
    const provider = ctx.model?.provider || ''
    const reportedWindow = usage?.contextWindow || ctx.model?.contextWindow || 0
    return {
      usage,
      modelId,
      provider,
      policy: resolveCompactionPolicy({
        env: process.env,
        modelId,
        provider,
        reportedWindow,
      }),
    }
  }

  // 1. Session start: announce active context window and resolved compaction limit
  pi.on('session_start', async (_event, ctx) => {
    const { modelId, provider, policy } = getPolicy(ctx)
    const limitLabel = Number.isFinite(policy.effectiveLimitTokens)
      ? `${policy.effectiveLimitTokens} tokens`
      : `${policy.thresholdPercent}%`
    const windowLabel = policy.maxContextTokens
      ? `${policy.effectiveWindow} (capped from ${ctx.getContextUsage()?.contextWindow || ctx.model?.contextWindow || 0})`
      : `${policy.effectiveWindow}`
    notify(
      ctx,
      `[auto-compact] Context monitor active: model=${provider || 'default'}/${modelId}, window=${windowLabel}, trigger=${limitLabel} (mode=${policy.explicitMode})`,
      'info',
    )
  })

  // 2. Custom compaction summary preserving generalized state + capability-specific bullets
  pi.on('session_before_compact', async (event, ctx) => {
    const { preparation, signal } = event
    const {
      messagesToSummarize = [],
      turnPrefixMessages = [],
      tokensBefore = 0,
      firstKeptEntryId,
      previousSummary,
    } = preparation || {}

    if (!ctx.model || !firstKeptEntryId) {
      return
    }

    const reason = (event as any).reason || 'threshold'
    const isMidTurn =
      Boolean(preparation?.isSplitTurn) ||
      midRunCompacting ||
      reason === 'threshold' ||
      reason === 'overflow'
    notify(
      ctx,
      `[auto-compact] Compacting context ${isMidTurn ? 'mid-turn ' : ''}(reason: ${reason}) and preserving state...`,
      'info',
    )

    try {
      const allMessages = [...messagesToSummarize, ...turnPrefixMessages]
      const conversationText = serializeConversation(convertToLlm(allMessages))
      const preserveItems = parsePreserveList(process.env.PAGE_COMPACT_PRESERVE)
      const prompt = buildCompactionSummaryPrompt({
        conversationText,
        previousSummary: previousSummary || '',
        preserveItems,
      })

      // Turn off reasoning for summarization to avoid burning completion tokens on thinking
      const summarizerModel = { ...ctx.model, reasoning: false }

      const response = await ctx.modelRegistry.complete(
        summarizerModel,
        {
          messages: [
            {
              role: 'user',
              content: [{ type: 'text', text: prompt }],
              timestamp: Date.now(),
            },
          ],
        },
        {
          maxTokens: 8192,
          signal,
          cacheRetention: 'none',
          sessionId: uuidv7(),
        },
      )

      const summary = response.content
        .filter((c: any) => c.type === 'text')
        .map((c: any) => c.text)
        .join('\n')

      if (!summary.trim()) {
        return
      }

      return {
        compaction: {
          summary,
          firstKeptEntryId,
          tokensBefore,
          usage: response.usage,
        },
      }
    } catch (err: any) {
      notify(
        ctx,
        `[auto-compact] Custom summarization failed: ${err?.message || err}. Falling back to default.`,
        'warning',
      )
    }
  })

  // 3. Mid-run compaction at natural turn_end boundaries when tool work continues
  pi.on('turn_end', async (event, ctx) => {
    if (midRunCompacting || !isMidRunToolTurn(event?.message)) return

    const { usage, modelId, policy } = getPolicy(ctx)
    const tokens = usage?.tokens ?? 0
    const percent = usage?.percent ?? 0

    if (!shouldTriggerCompaction({ tokens, percent, policy })) return

    midRunCompacting = true
    midRunCancelled = false
    pi.events.emit('page:midrun-compact-start', {})
    notify(
      ctx,
      `[auto-compact] Mid-run context at ${tokens} tokens (limit ${policy.effectiveLimitTokens}, model: ${modelId || 'default'}). Compacting and resuming...`,
      'warning',
    )

    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (ok: boolean, msg: string) => {
        if (settled) return
        settled = true
        const wasCancelled = midRunCancelled
        midRunCompacting = false
        midRunCancelled = false
        pi.events.emit('page:midrun-compact-end', {})
        notify(ctx, msg, ok ? 'info' : 'warning')
        if (!wasCancelled) {
          setImmediate(() => {
            pi.sendUserMessage(
              'Context was compacted mid-task. Continue from your recent kept context and summary to complete the task.',
            )
          })
        }
        resolve()
      }

      ctx.compact({
        onComplete: () => {
          const after = ctx.getContextUsage()
          finish(
            true,
            `[auto-compact] Mid-run compaction completed (${after?.tokens ?? '?'} tokens). Resuming task...`,
          )
        },
        onError: (err) => {
          finish(
            false,
            `[auto-compact] Mid-run compaction failed (${err.message}). Resuming task...`,
          )
        },
      })
    })
  })

  // 4. Post-settlement compaction check before settling / exiting
  pi.on('agent_settled', async (_event, ctx) => {
    if (midRunCompacting) return

    const { usage, modelId, policy } = getPolicy(ctx)
    const tokens = usage?.tokens ?? 0
    const percent = usage?.percent ?? 0

    if (shouldTriggerCompaction({ tokens, percent, policy })) {
      notify(
        ctx,
        `[auto-compact] Context at ${tokens} tokens (${percent.toFixed(1)}%, model: ${modelId || 'default'}) exceeds limit (${policy.effectiveLimitTokens} tokens). Compacting...`,
        'warning',
      )

      await new Promise<void>((resolve) => {
        ctx.compact({
          onComplete: () => {
            const after = ctx.getContextUsage()
            notify(
              ctx,
              `[auto-compact] Compaction completed successfully. Context reduced to ${after?.tokens ?? '?'} tokens (${after?.percent?.toFixed(1) ?? '?'}%).`,
              'info',
            )
            resolve()
          },
          onError: (err) => {
            notify(
              ctx,
              `[auto-compact] Compaction failed: ${err.message}`,
              'error',
            )
            resolve()
          },
        })
      })
    }

    if (process.env.PI_AUTO_EXIT === '1') {
      notify(
        ctx,
        '[orchestrator] Turn settled and context verified. Closing TUI for next cycle...',
        'info',
      )
      ctx.shutdown()
    }
  })

  // 5. Diagnostic command to inspect current usage vs policy
  pi.registerCommand('check-context', {
    description: 'Check current context usage and active compaction threshold',
    handler: async (_args, ctx) => {
      const { usage, policy } = getPolicy(ctx)
      const percent = usage?.percent ?? 0
      ctx.ui.notify(
        `Current context: ${usage?.tokens ?? 0} tokens (${percent.toFixed(1)}%), trigger=${policy.effectiveLimitTokens} tokens (window=${policy.effectiveWindow})`,
        'info',
      )
    },
  })
}
