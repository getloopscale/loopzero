import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import type { JobBackend } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import {
  type FailedJobRecord,
  afterTheLeaseExpires,
  assertExpiredLastLeaseFailsTheJob,
  assertExpiredLeaseIsRetriedUpToTheDefinitionCeiling,
} from './helpers/expired-last-lease-oracle.js'

interface BackendUnderTest {
  backend: JobBackend
  readFailure: (jobId: string) => Promise<FailedJobRecord>
  close: () => void
}

function memoryBackend(): BackendUnderTest {
  const backend = new InMemoryJobBackend()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  return {
    backend,
    // The memory backend keeps no failed jobs: it drops one and names it in a warning.
    readFailure: (jobId) => {
      const line = warn.mock.calls.map((c) => String(c[0])).find((l) => l.includes(jobId))
      return Promise.resolve({ failed: line !== undefined, lastError: line })
    },
    close: () => {
      backend.destroy()
      warn.mockRestore()
    },
  }
}

// pg-mem keeps a lease that expired as held, so the Postgres backend runs this contract against a
// real Postgres, in job-backend-postgres-real.test.ts when POSTGRES_URL is set.
const backends: [string, () => BackendUnderTest][] = [['memory', memoryBackend]]

describe.each(backends)('%s backend: a lease that expires on the last attempt', (_name, make) => {
  let under: BackendUnderTest

  beforeEach(() => {
    under = make()
  })

  afterEach(() => {
    under.close()
  })

  it('fails the job instead of leasing it again', async () => {
    await assertExpiredLastLeaseFailsTheJob(under)
  })

  it('is retried while the definition ceiling passed to dequeue allows it', async () => {
    await assertExpiredLeaseIsRetriedUpToTheDefinitionCeiling(under)
  })

  it('passes the definitions ceilings from the runner, so a crashed job is not run again', async () => {
    let runs = 0
    const crashes = defineJob('crashes', {
      maxAttempts: 1,
      handler() {
        runs++
      },
    })
    await under.backend.enqueue({ name: 'crashes', input: {}, maxAttempts: 5 })
    // A worker leases the job and dies before it acks: nothing but the lease records the attempt.
    await under.backend.dequeue({ batchSize: 1, lockSeconds: 0, maxAttemptsByName: { crashes: 1 } })
    await afterTheLeaseExpires()
    const runner = createJobRunner(under.backend, [crashes])
    expect(await runner.tick({ lockSeconds: 0 })).toBe(0)
    expect(runs).toBe(0)
  })
})
