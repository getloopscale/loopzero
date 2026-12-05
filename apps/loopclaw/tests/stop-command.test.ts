/** OC-105: `/stop` on a channel ends the turn that is running, and never becomes a prompt. */
import { describe, expect, it } from 'vitest'

import type { GatewayContext, MessageEvent } from 'loopzero-gateway'

import { createTurnControl } from 'loopzero-agents/commands'

import {
  createReplyHandler,
  NEW_CONVERSATION_REPLY,
  STOP_IDLE_REPLY,
  STOPPED_REPLY,
} from '../src/channels/reply-handler.js'
import { HELP_COMMANDS } from '../src/channels/help-hook.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { FakeAgent, assistant, finished, messageEvent, noStream } from './fakes.js'

function setup() {
  // Until `open()`, only an abort lets a turn end, as with a model that keeps streaming.
  let open: () => void = () => undefined
  const before = new Promise<void>((resolve) => (open = resolve))
  const agent = new FakeAgent({ frames: [assistant('1. a 2. b 3. c'), finished()], before })
  const resets: string[] = []
  const handler = createReplyHandler({
    reset: async (event) => void resets.push(event.text),
    // The sessions' control, keyed by chat as `chatSessions` keys a session.
    turns: { control: createTurnControl(), keyOf: (event) => event.channel.id },
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> =>
      work({ agent: agent as never, release: () => undefined }),
  })
  const replies: string[] = []
  const call = (text: string) => {
    const event = messageEvent('telegram', text)
    const ctx: GatewayContext = {
      stream: noStream,
      event,
      reply: async (reply) => (replies.push(reply), { ok: true, messageId: 'm' }),
    }
    return handler(event, ctx)
  }
  return { call, agent, replies, resets, open: () => open() }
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

  it('ends the stopped turn with no error reply, and answers the next message', async () => {
    const t = setup()
    const turn = t.call('list every fruit')
    await new Promise((r) => setTimeout(r, 10))
    await t.call('/stop')
    // A stopped turn is cancelled, not failed: the handler resolves and sends no error line.
    await expect(turn).resolves.toBeUndefined()
    expect(t.replies).toEqual([STOPPED_REPLY])
    t.open()
    await t.call('and now vegetables')
    expect(t.agent.sent).toEqual(['list every fruit', 'and now vegetables'])
    expect(t.replies).toEqual([STOPPED_REPLY, '1. a 2. b 3. c'])
  })

  it('stops a turn whose model request is still being sent, before its run started', async () => {
    let started: () => void = () => undefined
    const sendGate = new Promise<void>((resolve) => (started = resolve))
    const agent = new FakeAgent({ frames: [assistant('a long story'), finished()], sendGate })
    const handler = createReplyHandler({
      reset: async () => undefined,
      withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> =>
        work({ agent: agent as never, release: () => undefined }),
    })
    const replies: string[] = []
    const call = (text: string) => {
      const event = messageEvent('telegram', text)
      return handler(event, { stream: noStream, event, reply: async (reply) => (replies.push(reply), { ok: true, messageId: 'm' }) })
    }
    const turn = call('write a long story')
    await new Promise((r) => setTimeout(r, 10))
    await call('/stop')
    started()
    await expect(turn).resolves.toBeUndefined()
    expect(agent.signals[0]?.aborted).toBe(true)
    expect(replies).toEqual([STOPPED_REPLY])
  })

  it('stops a turn whose session agent is still opening, so the model is never asked', async () => {
    let opened: () => void = () => undefined
    const opening = new Promise<void>((resolve) => (opened = resolve))
    const agent = new FakeAgent({ frames: [assistant('a long story'), finished()] })
    const handler = createReplyHandler({
      reset: async () => undefined,
      // The first lease of a session waits for its agent to open, as a real session pool's does.
      withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> => {
        await opening
        return work({ agent: agent as never, release: () => undefined })
      },
    })
    const replies: string[] = []
    const call = (text: string) => {
      const event = messageEvent('telegram', text)
      return handler(event, { stream: noStream, event, reply: async (reply) => (replies.push(reply), { ok: true, messageId: 'm' }) })
    }
    const turn = call('write a long story')
    await new Promise((r) => setTimeout(r, 10))
    await call('/stop')
    opened()
    await expect(turn).resolves.toBeUndefined()
    expect(agent.signals.every((signal) => signal?.aborted === true)).toBe(true)
    expect(replies).toEqual([STOPPED_REPLY])
  })

  it('/new stops the running turn before the session is reset', async () => {
    const t = setup()
    const turn = t.call('list every fruit')
    await new Promise((r) => setTimeout(r, 10))
    await t.call('/new')
    await expect(turn).resolves.toBeUndefined()
    expect(t.agent.cancels).toBe(1)
    expect(t.resets).toEqual(['/new'])
    expect(t.replies).toEqual([NEW_CONVERSATION_REPLY])
  })

  it('says so when nothing is running', async () => {
    const t = setup()
    await t.call('/STOP@loopclaw')
    expect(t.agent.sent).toEqual([])
    expect(t.replies).toEqual([STOP_IDLE_REPLY])
  })
})
