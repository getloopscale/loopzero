import { describe, expect, it } from 'vitest'

import type {
  JobBackend,
  JobEnqueueInput,
} from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { createOutbox } from '../../packages/loopzero/src/server/jobs/outbox.js'
import {
  createOutboxDispatcher,
  createQueueClient,
} from '../../packages/loopzero/src/server/jobs/queue-client.js'

/** `ctx.queue.enqueue` hands every option of an always-on job to the backend unchanged. */

function recordingBackend(seen: JobEnqueueInput[]): JobBackend {
  return {
    name: 'recording',
    enqueue: (input) => {
      seen.push(input)
      return Promise.resolve({ jobId: `job-${String(seen.length)}` })
    },
    dequeue: () => Promise.resolve([]),
    ack: () => Promise.resolve(),
    nack: () => Promise.resolve(),
  }
}

describe('the queue client', () => {
  it('forwards the conversation key, the kept key and the settle window', async () => {
    const seen: JobEnqueueInput[] = []
    const backend = recordingBackend(seen)
    const outbox = createOutbox()
    const queue = createQueueClient(backend, outbox, {})

    queue.enqueue(
      'test-job',
      { text: 'hi' },
      {
        idempotencyKey: 'evt-1',
        concurrencyKey: 'chat-1',
        keepKeyForSeconds: 3600,
        settle: { seconds: 3, maxSeconds: 20 },
      },
    )
    await outbox.flush(createOutboxDispatcher(backend))

    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      idempotencyKey: 'evt-1',
      concurrencyKey: 'chat-1',
      keepKeyForSeconds: 3600,
      settle: { seconds: 3, maxSeconds: 20 },
    })
  })
})
