const { checkBacklogAvailability } = require('../runner/preflight')
const { waitInterruptible } = require('../runner/countdown')
const { nextProgressState } = require('../runner/progressGuard')
const {
  resolvePreflightErrorWait,
  nextIdleBusyWait,
} = require('../runner/errorBackoff')
const { resolveCyclePrompt } = require('../runner')
const { IDLE, IN_WAVE } = require('../runner/liveness')

const GhLoop = ({
  github,
  agent,
  repo,
  steering = '',
  dispatchImpl,
  waitImpl = waitInterruptible,
  sessionTracker,
  codeCurrency = null,
  runnerCurrency = null,
  now = Date.now,
  log = console.log,
} = {}) => {
  const contextName = `GitHub: ${repo}`

  const run = async ({ maxCycles = Infinity, onCycle } = {}) => {
    let cycle = 1
    let previousReason = null
    let idleBusyStreak = 0
    let progressState = {
      streak: 0,
      idleStreak: 0,
      lastAssistantText: '',
      waitSeconds: 10,
      waitMessage: '[Session Complete] Waiting 10s cooldown before next cycle.',
    }

    while (cycle <= maxCycles) {
      if (onCycle) onCycle(cycle)
      const currencyNote = codeCurrency?.describe() ?? ''

      let availability
      try {
        availability = await checkBacklogAvailability({ github, agent, now })
      } catch (err) {
        const backoff = await resolvePreflightErrorWait({
          error: err,
          github,
          now,
        })
        sessionTracker?.publishLiveness?.(agent, {
          waveState: IDLE,
          advisory: currencyNote,
        })
        if (await waitImpl(backoff.waitSeconds, backoff.waitMessage)) {
          return { stopped: true, reason: 'user_exit', cycle }
        }
        continue
      }

      if (availability.status === 'idle_empty') {
        idleBusyStreak = 0
        sessionTracker?.publishLiveness?.(agent, {
          waveState: IDLE,
          advisory: currencyNote,
        })
        if (
          await waitImpl(
            availability.waitSeconds,
            '[Backlog Empty] No open issues in repository.',
          )
        ) {
          return { stopped: true, reason: 'user_exit', cycle }
        }
        continue
      }

      if (availability.status === 'idle_busy') {
        const waitSeconds = nextIdleBusyWait(idleBusyStreak)
        idleBusyStreak += 1
        sessionTracker?.publishLiveness?.(agent, {
          waveState: IDLE,
          advisory: currencyNote,
        })
        if (
          await waitImpl(
            waitSeconds,
            '[Contention] All open issues claimed; waiting on peer PRs.',
          )
        ) {
          return { stopped: true, reason: 'user_exit', cycle }
        }
        continue
      }

      idleBusyStreak = 0
      const transitioning =
        (previousReason === 'owned_claims' ||
          previousReason === 'merge_ready_prs') &&
        availability.reason === 'unclaimed_tasks'
      previousReason = availability.reason

      const prompt = resolveCyclePrompt({
        isNewTask: transitioning,
        steering,
        reviewGaps: availability.reviewGaps || [],
        mergeReadyPrs: availability.mergeReadyPrs || [],
        closures: availability.closures || null,
        codeCurrency: currencyNote,
        runnerCurrency,
      })

      sessionTracker?.publishLiveness?.(agent, {
        waveState: IN_WAVE,
        advisory: currencyNote,
      })
      log(`[gh-loop] Sending follow turn to ${agent} (${contextName})...`)

      const result = await dispatchImpl({ prompt, contextName })
      cycle += 1

      if (result?.aborted) {
        if (
          await waitImpl(10, '[Interrupted] Active turn aborted; waiting 10s.')
        ) {
          return { stopped: true, reason: 'user_exit', cycle }
        }
        continue
      }

      progressState = nextProgressState(progressState, result)
      if (
        await waitImpl(progressState.waitSeconds, progressState.waitMessage)
      ) {
        return { stopped: true, reason: 'user_exit', cycle }
      }
    }

    return { stopped: true, reason: 'max_cycles_reached', cycle }
  }

  return {
    contextName,
    run,
  }
}

module.exports = {
  GhLoop,
}
