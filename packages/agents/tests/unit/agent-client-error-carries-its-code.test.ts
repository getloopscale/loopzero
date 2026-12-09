import { describe, expect, it } from 'vitest'

import { AgentTurnError } from '../../src/client/agent-turn-error.js'
import { consumeChunkStream } from '../../src/wire/consume-ui-message-stream.js'

/**
 * A failed turn reaches the client with its code (getloopscale/loopzero#48).
 *
 * The server masks the text of a turn's error before a browser reads it and sends the code in a
 * `data-error-code` part just ahead of the `error` chunk (`errorChunks` in
 * `present-ui-message-stream.ts`). The client read the text and dropped the code, so an app could
 * not tell an invalid key from an empty balance and had nothing to show but "An error occurred.".
 */

function streamOf(chunks: readonly unknown[]): ReadableStream<never> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk as never)
      controller.close()
    },
  })
}

const FAILED_TURN = [
  { type: 'start' },
  { type: 'data-error-code', data: { code: 'provider_quota_exceeded' }, transient: true },
  { type: 'error', errorText: 'An error occurred.' },
  { type: 'finish' },
]

describe('an error chunk with a code', () => {
  it('test_the_rejection_carries_the_code_sent_before_the_error', async () => {
    const consumed = consumeChunkStream(streamOf(FAILED_TURN), () => undefined)

    await expect(consumed).rejects.toMatchObject({ code: 'provider_quota_exceeded' })
  })

  it('test_the_rejection_keeps_the_masked_text', async () => {
    const consumed = consumeChunkStream(streamOf(FAILED_TURN), () => undefined)

    await expect(consumed).rejects.toThrow('An error occurred.')
  })

  it('test_the_rejection_is_an_agent_turn_error', async () => {
    const consumed = consumeChunkStream(streamOf(FAILED_TURN), () => undefined)

    await expect(consumed).rejects.toBeInstanceOf(AgentTurnError)
  })

  it('test_an_error_without_a_code_rejects_as_before', async () => {
    const chunks = [{ type: 'start' }, { type: 'error', errorText: 'boom' }, { type: 'finish' }]

    const consumed = consumeChunkStream(streamOf(chunks), () => undefined)

    await expect(consumed).rejects.toThrow('boom')
    await expect(consumed).rejects.not.toBeInstanceOf(AgentTurnError)
  })
})
