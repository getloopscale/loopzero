import { describe, expect, it } from 'vitest'

import {
  EventBridgeError,
  leaseFromBoundary,
  parseReplyTarget,
} from '../../src/event-bridge/index.js'
import type { AgentBoundary } from '../../src/event-bridge/index.js'

interface FakeAgent {
  readonly id: string
}

const agent: FakeAgent = { id: 'event-agent' }

describe('leaseFromBoundary', () => {
  it('keeps the boundary open until release, and release resolves after the boundary has ended', async () => {
    const log: string[] = []
    const boundary: AgentBoundary<FakeAgent> = async (work) => {
      const result = await work(agent)
      await Promise.resolve()
      log.push('disposed')
      return result
    }
    const lease = await leaseFromBoundary(boundary)()
    expect(lease.agent).toBe(agent)
    expect(log).toEqual([])
    await lease.release()
    expect(log).toEqual(['disposed'])
  })

  it('rejects when the boundary fails before it hands out an agent', async () => {
    const failure = new Error('no agent')
    await expect(leaseFromBoundary<FakeAgent>(() => Promise.reject(failure))()).rejects.toBe(
      failure,
    )
  })

  it('reports a teardown error through release only, with no unhandled rejection', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const failure = new Error('teardown')
      const boundary: AgentBoundary<FakeAgent> = async (work) => {
        await work(agent)
        throw failure
      }
      const lease = await leaseFromBoundary(boundary)()
      await expect(lease.release()).rejects.toBe(failure)
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('opens one boundary per lease', async () => {
    let opened = 0
    const boundary: AgentBoundary<FakeAgent> = async (work) => {
      opened += 1
      return work({ id: `agent-${String(opened)}` })
    }
    const lease = leaseFromBoundary(boundary)
    const first = await lease()
    const second = await lease()
    expect([first.agent.id, second.agent.id]).toEqual(['agent-1', 'agent-2'])
    await Promise.all([first.release(), second.release()])
  })
})

describe('parseReplyTarget', () => {
  const configured = ['telegram', 'telegram@alerts', 'slack']

  it('reads a platform and a channel id, split at the first colon and trimmed', () => {
    expect(parseReplyTarget('slack:C1:thread', { configured })).toEqual({
      platform: 'slack',
      channelId: 'C1:thread',
    })
    expect(parseReplyTarget('telegram: 42 ', { configured })).toEqual({
      platform: 'telegram',
      channelId: '42',
    })
  })

  it('reads the account of a labelled channel', () => {
    expect(parseReplyTarget('telegram@alerts:42', { configured })).toEqual({
      platform: 'telegram',
      account: 'alerts',
      channelId: '42',
    })
  })

  it('refuses an account when the target takes none, before anything else', () => {
    const refused = (): unknown => parseReplyTarget('discord@x', { configured, accounts: false })
    expect(refused).toThrow(EventBridgeError)
    expect(refused).toThrow(
      expect.objectContaining({ code: 'reply_target_takes_no_account', target: 'discord@x' }),
    )
  })

  it('refuses a channel that is not configured, naming the channel and never the chat id', () => {
    let caught: unknown
    try {
      parseReplyTarget('telegram@other:secret-chat', { configured })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(EventBridgeError)
    expect(caught).toMatchObject({ code: 'reply_target_not_configured', target: 'telegram@other' })
    expect((caught as Error).message).not.toContain('secret-chat')
  })

  it('refuses a target without a channel id', () => {
    for (const text of ['telegram', 'telegram:', 'telegram:   ']) {
      expect(() => parseReplyTarget(text, { configured })).toThrow(
        expect.objectContaining({ code: 'reply_target_without_channel', target: 'telegram' }),
      )
    }
  })
})
