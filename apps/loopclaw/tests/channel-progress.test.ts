import 'reflect-metadata'

import { describe, expect, it } from 'vitest'

import type { GatewayContext, MessageEvent, PlatformName } from 'loopzero-gateway'

import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { DisplayConfig } from 'loopzero-host/reply-output'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { FakeAgent, assistant, finished, messageEvent, thinking, noStream } from './fakes.js'

const toolCall = (name: string, args: unknown) => ({ type: 'tool_call', call_id: `c-${name}`, name, status: 'running', args })

const WITH_TOOLS = [thinking('hmm'), toolCall('read', { path: '/a' }), toolCall('read', { path: '/b' }), assistant('Done.'), finished()]

async function turn(platform: PlatformName, display?: DisplayConfig, frames = WITH_TOOLS): Promise<string[]> {
  const agent = new FakeAgent({ frames })
  const event: MessageEvent = messageEvent(platform, 'go')
  const sent: string[] = []
  const ctx: GatewayContext = {
    stream: noStream,
    event,
    reply: async (text) => {
      sent.push(text)
      return { ok: true, messageId: 'm' }
    },
  }
  const withAgent = async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>) =>
    work({ agent, agentId: 'a-1', release: () => undefined })
  await createReplyHandler({ reset: async () => undefined, withAgent, ...(display ? { display } : {}) })(event, ctx)
  return sent
}

describe('display tiers in the reply path', () => {
  it.each(['telegram', 'slack'] as const)('%s receives only the answer: tool progress is off', async (platform) => {
    expect(await turn(platform)).toEqual(['Done.'])
  })

  it('email and sms receive only the answer', async () => {
    expect(await turn('email')).toEqual(['Done.'])
    expect(await turn('sms')).toEqual(['Done.'])
  })

  it('discord (high) sends a progress line per tool call, with a preview, before the answer', async () => {
    const sent = await turn('discord')
    expect(sent).toHaveLength(3)
    expect(sent[0]).toContain('read')
    expect(sent[0]).toContain('/a')
    expect(sent.at(-1)).toBe('Done.')
  })

  it('matrix (medium) sends one verb-only line for repeated calls of one tool', async () => {
    expect(await turn('matrix')).toEqual(['read', 'Done.'])
  })

  it('an override turns Telegram progress on, and reasoning display on', async () => {
    const sent = await turn('telegram', { platforms: { telegram: { tool_progress: 'new', show_reasoning: true } } })
    // One progress line per event: a reasoning line held back until the next event shares its message (loopzero-gateways#712).
    expect(sent).toEqual(['hmm\nread {"path":"/a"}', 'Done.'])
  })

  it('sends the reasoning of a turn that called no tool, ahead of its answer', async () => {
    const reasoningOn = { platforms: { telegram: { show_reasoning: true } } }
    // The SDK's stream ends on the assistant message, with no status frame after it (seen on 2026-11-30),
    // so nothing follows the reasoning that would release it.
    expect(await turn('telegram', reasoningOn, [thinking('17 times 23 is 391'), assistant('351')])).toEqual(['17 times 23 is 391', '351'])
    // Reasoning after the last tool call is held back the same way.
    expect(await turn('telegram', reasoningOn, [toolCall('read', { path: '/a' }), thinking('so it is 351'), assistant('351')])).toEqual(['so it is 351', '351'])
  })

  it('never sends reasoning by default, even where progress is on', async () => {
    expect((await turn('discord')).join('\n')).not.toContain('hmm')
  })
})
