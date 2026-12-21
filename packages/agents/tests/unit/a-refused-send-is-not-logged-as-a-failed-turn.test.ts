/**
 * A send the SDK refuses before the turn starts is an answer: the route turns it into a 400, or the
 * recovery worker into `taken`. Logging it as a failed turn, with a stack, sent operators looking
 * for a fault in an expected outcome (getloopscale/loopzero#178): two servers that recover the same
 * stopped turn printed one such block on every race.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { presentUIMessageStream } from '../../src/bridge/present-ui-message-stream.js'
import { sdkErrorEvent } from '../../src/bridge/sdk-error.js'

async function present(error: Error): Promise<void> {
  async function* turn(): AsyncGenerator<never, void, unknown> {
    yield sdkErrorEvent(error) as never
  }
  for await (const _chunk of presentUIMessageStream(turn(), { textId: 't' })) {
    // drain
  }
}

/** A turn whose event source throws instead of yielding an `error` event. */
async function presentThrown(error: Error): Promise<void> {
  async function* turn(): AsyncGenerator<never, void, unknown> {
    yield* []
    throw error
  }
  for await (const _chunk of presentUIMessageStream(turn(), { textId: 't' })) {
    // drain
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a refused send on the server log', () => {
  it('is one warning that names the refusal, with no stack', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await present(
      Object.assign(new Error('another process is already writing this session'), {
        code: 'session_busy',
      }),
    )

    expect(errors).not.toHaveBeenCalled()
    expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
      '[loopzero] agent turn refused (session_busy): another process is already writing this session',
    ])
  })

  it('leaves a failed turn logged as an error with its stack', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const thrown = Object.assign(new Error('the provider closed the stream'), { code: 'SDK_ERROR' })

    await present(thrown)

    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      '[loopzero] agent turn failed (SDK_ERROR): the provider closed the stream',
      String(thrown.stack),
    ])
  })

  it('logs a turn whose event source throws, with its stack', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const thrown = Object.assign(new Error('the event source broke'), { code: 'SDK_ERROR' })

    await presentThrown(thrown)

    expect(errors.mock.calls.map((call) => String(call[0]))).toEqual([
      '[loopzero] agent turn failed (SDK_ERROR): the event source broke',
      String(thrown.stack),
    ])
  })

  it('logs a refusal thrown by the event source as one warning', async () => {
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    await presentThrown(
      Object.assign(new Error('another process is already writing this session'), {
        code: 'session_busy',
      }),
    )

    expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
      '[loopzero] agent turn refused (session_busy): another process is already writing this session',
    ])
  })
})
