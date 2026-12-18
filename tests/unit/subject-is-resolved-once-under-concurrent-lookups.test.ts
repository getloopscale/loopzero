import { describe, expect, it } from 'vitest'

import { memoizeSubject } from '../../packages/loopzero/src/server/agent/agent-access.js'

/**
 * A request's subject resolver runs at most once, however many lookups the agent's code makes at
 * the same time: concurrent callers share the one answer.
 */
describe('memoizeSubject', () => {
  it('calls the resolver once when two lookups run at the same time', async () => {
    let calls = 0
    const subject = memoizeSubject(async () => {
      calls++
      await Promise.resolve()
      return { id: String(calls) }
    })

    const [a, b] = await Promise.all([subject?.(), subject?.()])

    expect(calls).toBe(1)
    expect([a?.id, b?.id]).toEqual(['1', '1'])
  })

  it('does not call the resolver again after it failed', async () => {
    let calls = 0
    const subject = memoizeSubject(() => {
      calls++
      return Promise.reject(new Error('identity service is down'))
    })

    const results = await Promise.allSettled([subject?.(), subject?.()])
    await expect(subject?.()).rejects.toThrow('identity service is down')

    expect(calls).toBe(1)
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  })
})
