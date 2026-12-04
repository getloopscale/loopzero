import { describe, expect, it } from 'vitest'

import { createAdminRpc } from '../../src/admin-rpc/index.js'
import { operatorConsoleMethods, type OperatorDreaming } from '../../src/operator-console/index.js'

const TOKEN = 'operator-dreaming-token-0123456789'

/** A refusal shaped like `loopzero-agents/dreaming`'s `DreamingError`: an Error with a code. */
function refused(code: string, message: string): Error {
  return Object.assign(new Error(message), { code })
}

/** A dreaming double typed against the structural port, recording what it was asked. */
function dreamingDouble(
  overrides: Partial<OperatorDreaming> = {},
): OperatorDreaming & { readonly calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    status: async () => ({ enabled: true, schedule: '0 3 * * *' }),
    run: async (options) => {
      calls.push(['run', options])
      return { id: 'd-1', status: 'ok', dryRun: options.dryRun === true }
    },
    undo: async (runId) => {
      calls.push(['undo', runId])
      return { runId: runId ?? 'd-1', removed: 1, missing: 0 }
    },
    setEnabled: async (enabled) => {
      calls.push(['setEnabled', enabled])
      return { enabled }
    },
    diary: (limit) => {
      calls.push(['diary', limit])
      return [{ runId: 'd-1', text: 'quiet night' }]
    },
    ...overrides,
  }
}

function endpoint(dreaming: OperatorDreaming) {
  const rpc = createAdminRpc({ token: TOKEN, methods: operatorConsoleMethods({ dreaming }) })
  return async (method: string, params?: unknown) => {
    const response = await rpc(
      new Request('http://instance.test/api/v1/admin/rpc', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(params === undefined ? { method } : { method, params }),
      }),
    )
    if (response === undefined) throw new Error('the endpoint did not answer its own path')
    return {
      status: response.status,
      body: (await response.json()) as {
        payload?: unknown
        error?: { code: string; message: string }
      },
    }
  }
}

describe('the dreaming methods of the operator console', () => {
  it('are offered only with a dreaming source', async () => {
    const without = createAdminRpc({ token: TOKEN, methods: operatorConsoleMethods({}) })
    const answer = await without(
      new Request('http://instance.test/api/v1/admin/rpc', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ method: 'dreaming.status' }),
      }),
    )
    expect(answer?.status).toBe(400)
    const call = endpoint(dreamingDouble())
    expect((await call('dreaming.status')).body.payload).toEqual({
      enabled: true,
      schedule: '0 3 * * *',
    })
  })

  it('runs a preview or a real run as a manual trigger, and refuses a dryRun that is not a boolean', async () => {
    const dreaming = dreamingDouble()
    const call = endpoint(dreaming)
    expect((await call('dreaming.run', { dryRun: true })).body.payload).toEqual({
      report: { id: 'd-1', status: 'ok', dryRun: true },
    })
    expect((await call('dreaming.run')).status).toBe(200)
    expect(dreaming.calls).toEqual([
      ['run', { dryRun: true, trigger: 'manual' }],
      ['run', { dryRun: false, trigger: 'manual' }],
    ])
    expect((await call('dreaming.run', { dryRun: 'yes' })).status).toBe(400)
  })

  it('answers a run in progress with UNAVAILABLE and an unknown undo with NOT_FOUND', async () => {
    const call = endpoint(
      dreamingDouble({
        run: async () =>
          Promise.reject(refused('DREAMING_BUSY', 'dreaming: a run is already in progress')),
        undo: async () =>
          Promise.reject(refused('DREAMING_RUN_NOT_FOUND', 'dreaming: no kept run "d-9"')),
      }),
    )
    const busy = await call('dreaming.run')
    expect(busy.status).toBe(503)
    expect(busy.body.error).toEqual({
      code: 'UNAVAILABLE',
      message: 'dreaming: a run is already in progress',
    })
    expect((await call('dreaming.undo', { runId: 'd-9' })).status).toBe(404)
  })

  it('lets an unexpected failure through as a server error', async () => {
    const call = endpoint(
      dreamingDouble({ run: async () => Promise.reject(new Error('disk on fire')) }),
    )
    expect((await call('dreaming.run')).status).toBe(503)
  })

  it('undoes the newest run or a named one, switches dreaming, and reads the diary within its limit', async () => {
    const dreaming = dreamingDouble()
    const call = endpoint(dreaming)
    expect((await call('dreaming.undo')).body.payload).toEqual({
      runId: 'd-1',
      removed: 1,
      missing: 0,
    })
    expect((await call('dreaming.undo', { runId: 'd-7' })).status).toBe(200)
    expect((await call('dreaming.setEnabled', { enabled: false })).body.payload).toEqual({
      enabled: false,
    })
    expect((await call('dreaming.setEnabled', {})).status).toBe(400)
    expect((await call('doctor.memory.dreamDiary', { limit: 5 })).body.payload).toEqual({
      found: true,
      entries: [{ runId: 'd-1', text: 'quiet night' }],
    })
    expect((await call('doctor.memory.dreamDiary', { limit: 0 })).status).toBe(400)
    expect(dreaming.calls).toEqual([
      ['undo', undefined],
      ['undo', 'd-7'],
      ['setEnabled', false],
      ['diary', 5],
    ])
  })
})
