import { afterEach, describe, expect, it } from 'vitest'

import {
  createDaemonRunner,
  type DaemonRunner,
} from '../../packages/loopzero/src/server/daemon/daemon-runner.js'
import { JobsBackendNotConfiguredError } from '../../packages/loopzero/src/server/daemon/daemon-queue.js'
import type { DaemonQueue } from '../../packages/loopzero/src/server/daemon/daemon-queue.js'
import { defineDaemon } from '../../packages/loopzero/src/server/daemon/define-daemon.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import type { JobBackend } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { createLogger } from '../../packages/loopzero/src/server/observability/logger.js'

/**
 * A daemon enqueues jobs the way a cron does, so a bot can hand each message to the job worker. A
 * daemon has no handler that returns, so `ctx.queue.enqueue` writes to the backend at once.
 */
let runner: DaemonRunner | undefined
let backend: InMemoryJobBackend | undefined

afterEach(async () => {
  await runner?.stop()
  runner = undefined
  backend?.destroy()
  backend = undefined
})

/** Start one daemon on `jobBackend` and hand back the `ctx.queue` it received. */
async function queueOf(jobBackend: JobBackend | undefined): Promise<DaemonQueue> {
  let queue: DaemonQueue | undefined
  runner = createDaemonRunner(
    [
      defineDaemon('bot', {
        start: (ctx) => {
          queue = ctx.queue
        },
      }),
    ],
    { backend: jobBackend, logger: createLogger({ level: 'silent' }) },
  )
  runner.start()
  await new Promise((resolve) => setImmediate(resolve))
  if (queue === undefined) throw new Error('the daemon did not start')
  return queue
}

describe('ctx.queue in a daemon', () => {
  it('writes the job to the backend at once, keyed by its idempotency key', async () => {
    backend = new InMemoryJobBackend()
    const queue = await queueOf(backend)

    const first = await queue.enqueue('test-job', { messageId: 'm1' }, { idempotencyKey: 'm1' })
    const again = await queue.enqueue('test-job', { messageId: 'm1' }, { idempotencyKey: 'm1' })

    expect(again.jobId).toBe(first.jobId)
    const leases = await backend.dequeue({ batchSize: 10 })
    expect(leases).toHaveLength(1)
    expect(leases[0]).toMatchObject({
      jobId: first.jobId,
      name: 'test-job',
      input: { messageId: 'm1' },
    })
    expect(leases[0].traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/)
  })

  it('rejects with JobsBackendNotConfiguredError naming jobs.backend when none is set', async () => {
    const queue = await queueOf(undefined)

    const attempt = queue.enqueue('test-job', {})

    await expect(attempt).rejects.toBeInstanceOf(JobsBackendNotConfiguredError)
    await expect(attempt).rejects.toThrow(/test-job.*jobs\.backend/)
  })
})
