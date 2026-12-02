import { describe, expect, it } from 'vitest'

import type { ScheduledJob } from '../../src/schedule/job-store.js'
import { jobAgentRunPort } from '../../src/schedule/run-ports.js'
import type { RunPort } from '../../src/schedule/scheduler.js'

const job = (agent?: string): ScheduledJob => ({
  id: 'job-1',
  cron: '@daily',
  prompt: 'p',
  target: { platform: 'inbox', channelId: 'main' },
  createdAt: 1,
  ...(agent === undefined ? {} : { agent }),
})

const answering =
  (name: string, seen: string[]): RunPort =>
  (prompt) => {
    seen.push(`${name}:${prompt}`)
    return Promise.resolve({ ok: true, text: name })
  }

const signal = new AbortController().signal

describe('jobAgentRunPort', () => {
  it('runs a job that names no agent on the own port', async () => {
    const seen: string[] = []
    const port = jobAgentRunPort({
      own: answering('own', seen),
      forAgent: () => answering('other', seen),
    })
    expect(await port('hi', signal, job())).toEqual({ ok: true, text: 'own' })
    expect(seen).toEqual(['own:hi'])
  })

  it('runs a bare prompt with no job on the own port', async () => {
    const seen: string[] = []
    const port = jobAgentRunPort({ own: answering('own', seen), forAgent: () => undefined })
    expect(await port('hi', signal)).toEqual({ ok: true, text: 'own' })
  })

  it('runs a job as the agent it names', async () => {
    const seen: string[] = []
    const asked: string[] = []
    const port = jobAgentRunPort({
      own: answering('own', seen),
      forAgent: (agentId) => {
        asked.push(agentId)
        return answering(agentId, seen)
      },
    })
    expect(await port('hi', signal, job('research'))).toEqual({ ok: true, text: 'research' })
    expect(asked).toEqual(['research'])
    expect(seen).toEqual(['research:hi'])
  })

  it('fails a job whose agent has no port instead of running it on the own agent', async () => {
    const seen: string[] = []
    const port = jobAgentRunPort({ own: answering('own', seen), forAgent: () => undefined })
    expect(await port('hi', signal, job('ghost'))).toEqual({
      ok: false,
      error: 'agent ghost has no run port',
    })
    expect(seen).toEqual([])
  })

  it('uses the host text for an unknown agent', async () => {
    const port = jobAgentRunPort({
      own: answering('own', []),
      forAgent: () => undefined,
      unknownAgent: (agentId) => `no agent ${agentId} here`,
    })
    expect(await port('hi', signal, job('ghost'))).toEqual({
      ok: false,
      error: 'no agent ghost here',
    })
  })
})
