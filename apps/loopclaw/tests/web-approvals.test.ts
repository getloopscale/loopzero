import { describe, expect, it } from 'vitest'

import { createWebApprovals } from '../src/webchat/web-approvals.js'

/**
 * The approvals an owner answers from the browser (getloopscale/loopzero#54). On 2026-12-09 a shell
 * command could not be approved from the web at all; OpenClaw showed a card with Allow once and Deny.
 */

describe('web approvals', () => {
  it('lists a command waiting for an answer', () => {
    const approvals = createWebApprovals()

    void approvals.ask('webchat-dm-a', 'node --version')

    expect(approvals.pending()).toEqual([
      expect.objectContaining({ command: 'node --version', id: expect.any(String) }),
    ])
  })

  it('runs a command approved once, recording who approved it', async () => {
    const approvals = createWebApprovals()
    const answer = approvals.ask('webchat-dm-a', 'node --version')

    approvals.decide(approvals.pending()[0]!.id, 'once')

    expect(await answer).toEqual({ answer: 'once', by: 'webchat:owner' })
  })

  it('passes "always" on, so the gate saves the approval', async () => {
    const approvals = createWebApprovals()
    const answer = approvals.ask('webchat-dm-a', 'ls')

    approvals.decide(approvals.pending()[0]!.id, 'always')

    expect(await answer).toMatchObject({ answer: 'always' })
  })

  it('refuses a denied command and drops it from the list', async () => {
    const approvals = createWebApprovals()
    const answer = approvals.ask('webchat-dm-a', 'rm -rf x')

    approvals.decide(approvals.pending()[0]!.id, 'deny')

    expect(await answer).toMatchObject({ answer: 'deny' })
    expect(approvals.pending()).toEqual([])
  })

  it('refuses a command nobody answered in time', async () => {
    const approvals = createWebApprovals({ timeoutMs: 20 })
    const answer = approvals.ask('webchat-dm-a', 'sleep 1')

    expect(await answer).toBe('deny')
    expect(approvals.pending()).toEqual([])
  })

  it('answers false for an id that is not waiting', () => {
    expect(createWebApprovals().decide('nope', 'once')).toBe(false)
  })

  it('tells a listener when the list changes', () => {
    const approvals = createWebApprovals()
    let changes = 0
    approvals.onChange(() => {
      changes += 1
    })

    void approvals.ask('webchat-dm-a', 'ls')
    approvals.decide(approvals.pending()[0]!.id, 'deny')

    expect(changes).toBe(2)
  })
})
