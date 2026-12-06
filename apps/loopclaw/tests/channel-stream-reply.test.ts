import 'reflect-metadata'

import { describe, expect, it } from 'vitest'

import { StreamingReply } from 'loopzero-gateway'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'

import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { TurnAgent } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { FakeAdapter, FakeAgent, assistant, finished, messageEvent } from './fakes.js'

/**
 * OC-49: LoopClaw asks `loopzero-gateway-agent` to stream the answer (`streamReply`), so a reply
 * that grows past a paragraph goes out through `ctx.stream` and ends in that message, not in a
 * second `ctx.reply`. On an adapter that cannot edit (this fake), the stream sends it once.
 */

const ANSWER = 'First paragraph of the answer.\n\nSecond paragraph, which ends it.'

/** A fake agent that reports the answer as text deltas while it runs, as the SDK's `onDelta` does. */
class DeltaAgent extends FakeAgent {
  constructor(private readonly deltas: readonly string[]) {
    super({ frames: [assistant(ANSWER), finished()] })
  }

  override async send(text: string, options?: Record<string, unknown>) {
    const run = await super.send(text, options)
    const onDelta = options?.onDelta as
      | ((args: { update: { type: string; text: string } }) => void)
      | undefined
    for (const delta of this.deltas) onDelta?.({ update: { type: 'text-delta', text: delta } })
    return run
  }
}

function withOne(agent: TurnAgent) {
  return async <R>(
    _event: MessageEvent,
    work: (lease: SessionLease) => R | Promise<R>,
  ): Promise<R> => work({ agent, release: () => undefined })
}

const noReset = async (): Promise<void> => undefined

describe('the reply handler streams the answer where the context can', () => {
  it('sends a multi-paragraph answer through ctx.stream, ending in that message, and never through ctx.reply', async () => {
    const adapter = new FakeAdapter('telegram')
    const event = messageEvent('telegram', 'hello')
    const replies: string[] = []
    let streams = 0
    const ctx: GatewayContext = {
      event,
      stream: (opts) => {
        streams += 1
        return new StreamingReply(adapter, { channel: event.channel, ...opts })
      },
      reply: async (text) => {
        replies.push(text)
        return { ok: true, messageId: 'r-1' }
      },
    }
    const agent = new DeltaAgent([
      'First paragraph of the answer.\n\n',
      'Second paragraph, which ends it.',
    ])

    await createReplyHandler({ reset: noReset, withAgent: withOne(agent) })(event, ctx)

    expect(streams).toBe(1)
    expect(replies).toEqual([])
    expect(adapter.sent.map((message) => message.text)).toEqual([ANSWER])
  })
})
