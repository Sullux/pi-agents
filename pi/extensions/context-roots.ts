import path from 'node:path'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import {
  parseJsonArrayEnv,
  resolveComputedContextFiles,
  safeRealpath,
} from '../../src/runtime/contextRoots'

export default function (pi: ExtensionAPI) {
  pi.on('before_agent_start', async (event, ctx) => {
    const options = (event as any)?.systemPromptOptions
    if (!options || !Array.isArray(options.contextFiles)) return

    const configuredRoots = parseJsonArrayEnv(process.env.PAGE_CONTEXT_ROOTS)
    const contextRoots =
      configuredRoots.length > 0
        ? configuredRoots
        : process.env.PAGE_AGENT_HOME
          ? [process.env.PAGE_AGENT_HOME]
          : []
    const promptFiles = parseJsonArrayEnv(process.env.PAGE_PROMPT_FILES)
    const instructions = parseJsonArrayEnv(process.env.PAGE_INSTRUCTIONS)

    const computed = resolveComputedContextFiles({
      cwd: options.cwd || ctx.cwd || process.cwd(),
      contextRoots,
      promptFiles,
      instructions,
    })

    const computedRealPaths = new Set(
      computed.map((entry: { path: string }) =>
        entry.path.startsWith('page:') ? entry.path : safeRealpath(entry.path),
      ),
    )

    // Preserve any non-standard synthetic entries injected by third-party extensions,
    // while dropping CLAUDE.md and Pi's raw walk duplicates.
    const preserved = options.contextFiles.filter(
      (entry: { path?: string }) => {
        const p = String(entry?.path || '')
        if (!p) return false
        const base = path.basename(p).toLowerCase()
        if (
          base === 'claude.md' ||
          base === 'agents.md' ||
          base === 'agents.override.md'
        ) {
          return false
        }
        return !computedRealPaths.has(safeRealpath(p))
      },
    )

    options.contextFiles.splice(
      0,
      options.contextFiles.length,
      ...computed,
      ...preserved,
    )
  })
}
