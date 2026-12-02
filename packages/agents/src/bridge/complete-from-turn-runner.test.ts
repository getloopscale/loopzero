import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from './agent-stream-events.js'
import type { BoundaryTurnOutcome, BoundaryTurnRunner } from './boundary-turn.js'
import { completeFromTurnRunner, TurnCompletionError } from './run-agent-turn.js'

const REQUEST = { model: 'm', messages: [{ role: 'user' as const, content: 'hi' }] }

/** A runner that streams `deltas` as `text_delta` events and resolves with `outcome`. */
function runnerOf(
  deltas: readonly string[],
  outcome: BoundaryTurnOutcome,
): BoundaryTurnRunner & {
  messages: string[]
} {
  const messages: string[] = []
  const runner = async (
    message: string,
    emit: (event: AgentStreamEvent) => void,
  ): Promise<BoundaryTurnOutcome> => {
    messages.push(message)
    for (const content of deltas) emit({ type: 'text_delta', content })
    return outcome
  }
  return Object.assign(runner, { messages })
}

describe('completeFromTurnRunner', () => {
  it("returns the joined text and the turn's token counts", async () => {
    const runner = runnerOf(['a', 'b'], {
      ok: true,
      usage: { inputTokens: 3, outputTokens: 2, model: 'm', costUnpriced: true },
    })

    const completion = await completeFromTurnRunner(runner)(REQUEST)

    expect(completion).toEqual({ text: 'ab', usage: { promptTokens: 3, completionTokens: 2 } })
  })

  it('sends the rendered transcript as the message', async () => {
    const runner = runnerOf([], { ok: true })

    await completeFromTurnRunner(runner)(REQUEST)

    expect(runner.messages).toHaveLength(1)
    expect(runner.messages[0]).toContain('hi')
  })

  it('passes every delta to onDelta as it arrives', async () => {
    const seen: string[] = []

    await completeFromTurnRunner(runnerOf(['x', 'y'], { ok: true }))(REQUEST, (text) =>
      seen.push(text),
    )

    expect(seen).toEqual(['x', 'y'])
  })

  it('reports a failed turn to onFailure and throws its reason', async () => {
    const reasons: string[] = []
    const runner = runnerOf([], {
      ok: false,
      code: 'turn_failed',
      reason: 'the run ended with status error',
    })

    const completing = completeFromTurnRunner(runner, {
      onFailure: (reason) => reasons.push(reason),
    })(REQUEST)

    await expect(completing).rejects.toThrow('the run ended with status error')
    expect(reasons).toEqual(['the run ended with status error'])
  })

  it('throws for a run the SDK cancelled by default', async () => {
    const runner = runnerOf(['partial'], { ok: true, cancelled: true })

    await expect(completeFromTurnRunner(runner)(REQUEST)).rejects.toThrow(
      'the run ended with status cancelled',
    )
  })

  it("returns a cancelled run's text with onCancelled 'complete'", async () => {
    const runner = runnerOf(['partial'], { ok: true, cancelled: true })

    const completion = await completeFromTurnRunner(runner, { onCancelled: 'complete' })(REQUEST)

    expect(completion).toEqual({ text: 'partial' })
  })

  it('throws a TurnCompletionError naming whether the turn failed or the run was cancelled', async () => {
    const failing = completeFromTurnRunner(
      runnerOf([], { ok: false, code: 'turn_failed', reason: 'boom' }),
    )
    const cancelled = completeFromTurnRunner(runnerOf([], { ok: true, cancelled: true }))

    const failure = await failing(REQUEST).catch((error: unknown) => error)
    const cancel = await cancelled(REQUEST).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(TurnCompletionError)
    expect(failure).toMatchObject({ code: 'turn_failed', reason: 'boom', isRetryable: false })
    expect(cancel).toMatchObject({
      code: 'run_cancelled',
      reason: 'the run ended with status cancelled',
    })
  })
})
