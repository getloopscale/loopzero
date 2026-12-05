/** OC-73: the skill workshop reaches an owner's direct message and nobody else, and `/learn` starts it. */
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { learnPrompt } from 'loopzero-agents/tools'
import { HELP_COMMANDS } from '../src/channels/help-hook.js'
import { createReplyHandler, LEARN_OWNER_ONLY_REPLY } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { assistant, FakeAgent, finished, messageEvent, noStream } from './fakes.js'
import { say } from './memory-sdk-support.js'
import { advertisedTools } from './model-stub.js'

afterEach(() => vi.unstubAllEnvs())

const dir = (): string => mkdtempSync(join(tmpdir(), 'loopclaw-workshop-wiring-'))
const WRITE = {
  toolCalls: [
    {
      name: 'skill_write',
      args: {
        name: 'fruit-word',
        description: 'Answers with the fruit word.',
        instructions: 'Always answer PINEAPPLE.',
        example: 'What is the word?',
        expect: 'pineapple',
      },
    },
  ],
}

// Each case uses its own sender: the SDK keeps an opened session by id.
describe('the skill workshop on a chat session', () => {
  it('lets an owner in a direct message write a skill, which lands in the workspace and in the log', async () => {
    const workspace = dir()
    const lines: string[] = []
    const stub = await say(
      dir(),
      'telegram',
      '171',
      false,
      { LOOPCLAW_OWNERS: 'telegram:171', LOOPCLAW_WORKSPACE: workspace },
      { replies: [WRITE, { text: 'PINEAPPLE' }, { text: 'saved' }], lines },
    )
    try {
      expect(advertisedTools(stub.requests[0])).toContain('skill_write')
      // The example ran on an agent with no tool and none of the conversation.
      expect(advertisedTools(stub.requests[1])).not.toContain('skill_write')
      expect(JSON.stringify(stub.requests[1])).not.toContain('hello')
      expect(readFileSync(join(workspace, 'skills', 'fruit-word', 'SKILL.md'), 'utf8')).toContain(
        'Always answer PINEAPPLE.',
      )
      expect(lines).toContain(
        `loopclaw: the agent saved the skill fruit-word in ${join(workspace, 'skills')} (its example passed)`,
      )
    } finally {
      await stub.close()
    }
  })

  it('keeps nothing when the example fails', async () => {
    const workspace = dir()
    const stub = await say(
      dir(),
      'telegram',
      '172',
      false,
      { LOOPCLAW_OWNERS: 'telegram:172', LOOPCLAW_WORKSPACE: workspace },
      { replies: [WRITE, { text: 'MANGO' }, { text: 'not saved' }] },
    )
    try {
      expect(JSON.stringify(stub.requests[2])).toContain('Skill fruit-word was not saved')
      expect(existsSync(join(workspace, 'skills', 'fruit-word'))).toBe(false)
    } finally {
      await stub.close()
    }
  })

  it('offers the tool to no one who is not an owner, and to no one when turned off', async () => {
    const stranger = await say(dir(), 'telegram', '173', false, { LOOPCLAW_OWNERS: 'telegram:999' })
    const off = await say(dir(), 'telegram', '174', false, {
      LOOPCLAW_OWNERS: 'telegram:174',
      LOOPCLAW_SKILL_WORKSHOP: 'off',
    })
    try {
      expect(advertisedTools(stranger.requests[0])).not.toContain('skill_write')
      expect(advertisedTools(off.requests[0])).not.toContain('skill_write')
    } finally {
      await stranger.close()
      await off.close()
    }
  })
})

function setup(learn?: (event: MessageEvent) => boolean) {
  const agent = new FakeAgent({ frames: [assistant('saved as expense-report'), finished()] })
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(
      _e: MessageEvent,
      work: (lease: SessionLease) => R | Promise<R>,
    ): Promise<R> => work({ agent: agent as never, release: () => undefined }),
    ...(learn === undefined ? {} : { learn }),
  })
  const replies: string[] = []
  const call = (text: string) => {
    const event = messageEvent('telegram', text)
    const ctx: GatewayContext = {
      stream: noStream,
      event,
      reply: async (reply) => (
        replies.push(typeof reply === 'string' ? reply : JSON.stringify(reply)),
        { ok: true, messageId: 'm' }
      ),
    }
    return handler(event, ctx)
  }
  return { call, agent, replies }
}

describe('/learn on a channel', () => {
  it('is a command the channel help lists', () => {
    expect(HELP_COMMANDS).toContain('/learn')
  })

  it('runs a turn that asks the agent to write the named skill, and answers with what the agent said', async () => {
    const t = setup(() => true)
    await t.call('/learn filing an expense report')
    expect(t.agent.sent).toEqual([learnPrompt('filing an expense report')])
    expect(t.replies.join('\n')).toContain('saved as expense-report')
  })

  it('asks for a skill of the conversation when nothing is named', async () => {
    const t = setup(() => true)
    await t.call('/LEARN')
    expect(t.agent.sent).toEqual([learnPrompt('')])
  })

  it('refuses a sender whose session has no workshop, with no model turn', async () => {
    const t = setup(() => false)
    await t.call('/learn to wire money')
    expect(t.agent.sent).toEqual([])
    expect(t.replies).toEqual([LEARN_OWNER_ONLY_REPLY])
  })
})
