/** OC-105: the owner's read-only chat commands and `/reasoning`, none of which runs a model turn. */
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import { HELP_COMMANDS } from '../src/channels/help-hook.js'
import { createReasoningSwitch, OWNER_ONLY_REPLY, REASONING_USAGE_REPLY, type OwnerInspection } from '../src/channels/owner-commands.js'
import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { assistant, FakeAgent, finished, messageEvent, noStream } from './fakes.js'

const INSPECT: OwnerInspection = {
  isOwner: (event) => event.sender.id === 'owner',
  skills: async () => [{ name: 'fruit-word', description: 'Answers with the fruit word.' }],
  plugins: () => ['weather'],
  mcpServers: () => ['files', 'github'],
  settings: () => ['LOOPCLAW_MODEL', 'LOOPCLAW_OWNERS'],
}

function setup(inspect: OwnerInspection | null = INSPECT, frames = [assistant('from the model'), finished()]) {
  const agent = new FakeAgent({ frames })
  const reasoning = createReasoningSwitch()
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> => work({ agent: agent as never, release: () => undefined }),
    reasoning,
    ...(inspect === null ? {} : { inspect }),
  })
  const replies: string[] = []
  const call = async (text: string, sender = 'owner'): Promise<void> => {
    const event = messageEvent('telegram', text, sender)
    const ctx: GatewayContext = { stream: noStream, event, reply: async (reply) => (replies.push(String(reply)), { ok: true, messageId: 'm' }) }
    await handler(event, ctx)
  }
  return { call, agent, replies, reasoning }
}

describe('the owner commands on a channel', () => {
  it('answer an owner from what the process knows, with no model turn', async () => {
    const t = setup()
    await t.call('/skills')
    await t.call('/plugins')
    await t.call('/mcp')
    await t.call('/config')
    expect(t.replies).toEqual([
      'Skills (1):\n- fruit-word: Answers with the fruit word.',
      'Plugins (1):\n- weather',
      'MCP servers (2):\n- files\n- github',
      'Settings that are set, by name (2):\n- LOOPCLAW_MODEL\n- LOOPCLAW_OWNERS',
    ])
    expect(t.agent.sent).toEqual([])
  })

  it('say so when there is nothing to list', async () => {
    const t = setup({ ...INSPECT, skills: async () => [], plugins: () => [], mcpServers: () => [], settings: () => [] })
    await t.call('/skills')
    await t.call('/plugins')
    await t.call('/mcp')
    expect(t.replies).toEqual([
      'No skill is offered to this chat.',
      'No plugin is installed (loopclaw plugins install <dir>).',
      'No MCP server is configured (LOOPCLAW_EXTERNAL_TOOLS).',
    ])
  })

  it('refuse anyone who is not an owner, and still run no model turn', async () => {
    const t = setup()
    for (const command of ['/skills', '/plugins', '/mcp', '/config']) await t.call(command, 'stranger')
    expect(t.replies).toEqual([OWNER_ONLY_REPLY, OWNER_ONLY_REPLY, OWNER_ONLY_REPLY, OWNER_ONLY_REPLY])
    expect(t.agent.sent).toEqual([])
  })

  it('are ordinary messages on a handler built without them, and with an argument', async () => {
    const bare = setup(null)
    await bare.call('/skills')
    expect(bare.agent.sent).toEqual(['/skills'])
    const t = setup()
    await t.call('/config show me everything')
    expect(t.agent.sent).toEqual(['/config show me everything'])
  })

  it('are all listed by /help', () => {
    for (const command of ['/skills', '/plugins', '/mcp', '/config', '/reasoning']) expect(HELP_COMMANDS).toContain(command)
  })
})

describe('/reasoning on a channel', () => {
  it('turns the reasoning of that chat on and off, for any sender, and explains itself otherwise', async () => {
    const t = setup()
    const event = messageEvent('telegram', 'x', 'stranger')
    expect(t.reasoning.shown(event)).toBeUndefined()
    await t.call('/reasoning on', 'stranger')
    expect(t.reasoning.shown(event)).toBe(true)
    await t.call('/REASONING off', 'stranger')
    expect(t.reasoning.shown(event)).toBe(false)
    await t.call('/reasoning')
    await t.call('/reasoning loud')
    expect(t.replies).toEqual(['This chat now shows the model reasoning.', 'This chat no longer shows the model reasoning.', REASONING_USAGE_REPLY, REASONING_USAGE_REPLY])
    expect(t.agent.sent).toEqual([])
  })

  it('keeps one chat apart from another', () => {
    const reasoning = createReasoningSwitch()
    reasoning.set(messageEvent('telegram', 'x', 'a'), true)
    expect(reasoning.shown({ ...messageEvent('telegram', 'x', 'a'), channel: { type: 'dm', id: 'another-chat' } } as MessageEvent)).toBeUndefined()
  })
})
