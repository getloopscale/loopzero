import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CronLock } from '../../packages/loopzero/src/server/cron/cron-lock.js'
import { createCronScheduler } from '../../packages/loopzero/src/server/cron/cron-runtime-node.js'
import { defineDreamingCron } from '../../packages/loopzero/src/server/cron/dreaming-cron.js'

/**
 * The nightly dream as a framework cron (#38): at the configured time each agent's memory is
 * reflected and its dreaming runs once, and two replicas sharing the cron lock do not run it twice.
 */

const schedulers: { stop(): void }[] = []
afterEach(() => {
  for (const s of schedulers.splice(0)) s.stop()
  vi.useRealTimers()
})

/** A lock shared by the replicas: the first to ask for a tick wins it. */
function sharedLock(): CronLock {
  const won = new Set<string>()
  return {
    acquire: (name, scheduledAt) => {
      const key = `${name}@${scheduledAt.toISOString()}`
      if (won.has(key)) return Promise.resolve(false)
      won.add(key)
      return Promise.resolve(true)
    },
  }
}

function agentsRecording(steps: string[]) {
  return ['compass', 'quill'].map((agentId) => ({
    agentId,
    reflect: () => {
      steps.push(`reflect ${agentId}`)
      return Promise.resolve()
    },
    dreaming: {
      run: (opts: { trigger: 'schedule' }) => {
        steps.push(`dream ${agentId} (${opts.trigger})`)
        return Promise.resolve({ status: 'ok' })
      },
    },
  }))
}

describe('defineDreamingCron', () => {
  it('dreams once per agent at the configured time, across two replicas', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-09T02:59:59.000Z'))
    const steps: string[] = []
    const lock = sharedLock()
    const replicas = [1, 2].map(() =>
      createCronScheduler(
        [
          defineDreamingCron('nightly-dream', {
            schedule: '0 3 * * *',
            agents: () => agentsRecording(steps),
          }),
        ],
        { lock },
      ),
    )
    schedulers.push(...replicas)
    for (const r of replicas) r.start()

    await vi.advanceTimersByTimeAsync(999)
    expect(steps).toEqual([])

    await vi.advanceTimersByTimeAsync(1_000)
    expect(steps).toEqual([
      'reflect compass',
      'dream compass (schedule)',
      'reflect quill',
      'dream quill (schedule)',
    ])

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(steps).toHaveLength(4)
  })

  it('dreams for the other agents when one fails, and the tick reports the failure', async () => {
    const steps: string[] = []
    const agents = agentsRecording(steps)
    agents[0] = {
      ...agents[0],
      dreaming: { run: () => Promise.reject(new Error('the model is down')) },
    }
    const def = defineDreamingCron('nightly-dream', { schedule: '0 3 * * *', agents: () => agents })

    await expect(def.handler({ signal: new AbortController().signal } as never)).rejects.toThrow(
      /compass: the model is down/,
    )
    expect(steps).toEqual(['reflect compass', 'reflect quill', 'dream quill (schedule)'])
  })
})
