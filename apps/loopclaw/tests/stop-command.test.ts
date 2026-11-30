/** OC-105: `/stop` on a channel ends the turn that is running, and never becomes a prompt. */
import { describe, expect, it } from 'vitest'

import type { GatewayContext, MessageEvent } from 'loopzero-gateway'

import { createReplyHandler, STOP_IDLE_REPLY, STOPPED_REPLY } from '../src/channels/reply-handler.js'
import { HELP_COMMANDS } from '../src/channels/help-hook.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { FakeAgent, assistant, finished, messageEvent } from './fakes.js'

function setup() {
  // `before` never resolves: only an abort lets the turn end, as with a model that keeps streaming.
  const agent = new FakeAgent({ frames: [assistant('1. a 2. b 3. c'), finished()], before: new Promise<void>(() => undefined) })
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> =>
      work({ agent: agent as never, release: () => undefined }),
  })
  const replies: string[] = []
  const call = (text: string) => {
    const event = messageEvent('telegram', text)
    const ctx: GatewayContext = {
      event,
      reply: async (reply) => (replies.push(reply), { ok: true, messageId: 'm' }),
    }
    return handler(event, ctx)
  }
  return { call, agent, replies }
}

describe('/stop on a channel', () => {
  it('is a command the channel help lists', () => {
    expect(HELP_COMMANDS).toContain('/stop')
  })

  it('stops the running turn and sends nothing to the model', async () => {
    const t = setup()
    const turn = t.call('list every fruit')
    await new Promise((r) => setTimeout(r, 10))
    await t.call('/stop')
    await turn
    expect(t.agent.sent).toEqual(['list every fruit'])
    expect(t.agent.signals[0]?.aborted).toBe(true)
    expect(t.agent.cancels).toBe(1)
    expect(t.replies).toContain(STOPPED_REPLY)
  })

  it('says so when nothing is running', async () => {
    const t = setup()
    await t.call('/STOP@loopclaw')
    expect(t.agent.sent).toEqual([])
    expect(t.replies).toEqual([STOP_IDLE_REPLY])
  })
})
