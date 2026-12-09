import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { handleChannelWebhook } from '../../packages/loopzero/src/server/agent/channel-webhook.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import type { JobBackend } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { telegram } from '../../packages/loopzero/src/server/webhook/providers/telegram.js'

/**
 * A channel webhook that accepts and enqueues: the job is written before the 200, so a process that
 * stops right after answering loses no message, and a redelivery of one event is one job.
 */

const update = (updateId: number, chatId: number, text: string): Request =>
  new Request('http://x/api/agents/support/channels/telegram/webhook', {
    method: 'POST',
    headers: { 'x-telegram-bot-api-secret-token': 's3cr3t', 'content-type': 'application/json' },
    body: JSON.stringify({ update_id: updateId, message: { chat: { id: chatId }, text } }),
  })

interface Update {
  update_id: number
  message: { chat: { id: number } }
}

const config = (backend: JobBackend) => ({
  validators: { telegram: telegram({ secretToken: 's3cr3t' }) },
  enqueue: {
    backend,
    job: 'telegram-reply',
    eventId: ({ payload }: { payload: unknown }) => String((payload as Update).update_id),
    concurrencyKey: ({ payload }: { payload: unknown }) =>
      String((payload as Update).message.chat.id),
  },
})

describe('a channel webhook that accepts and enqueues', () => {
  let backend: InMemoryJobBackend

  beforeEach(() => {
    backend = new InMemoryJobBackend()
  })

  afterEach(() => {
    backend.destroy()
  })

  it('has the job written before it answers 200', async () => {
    const res = await handleChannelWebhook(
      update(1, 42, 'hi'),
      '/api/agents/support/channels/telegram/webhook',
      config(backend),
    )
    expect(res.status).toBe(200)
    const [lease] = await backend.dequeue({ batchSize: 10 })
    expect(lease.name).toBe('telegram-reply')
    expect(lease.input).toMatchObject({
      agent: 'support',
      platform: 'telegram',
      payload: { update_id: 1 },
    })
  })

  it('turns a redelivered event into one job, even after that job finished', async () => {
    const path = '/api/agents/support/channels/telegram/webhook'
    await handleChannelWebhook(update(7, 42, 'hi'), path, config(backend))
    const [lease] = await backend.dequeue({ batchSize: 10 })
    await backend.ack(lease.jobId, { leaseToken: lease.leaseToken })
    const again = await handleChannelWebhook(update(7, 42, 'hi'), path, config(backend))
    expect(again.status).toBe(200)
    expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(0)
  })

  it('queues the messages of one chat behind each other', async () => {
    const path = '/api/agents/support/channels/telegram/webhook'
    await handleChannelWebhook(update(1, 42, 'one'), path, config(backend))
    await handleChannelWebhook(update(2, 42, 'two'), path, config(backend))
    await handleChannelWebhook(update(3, 99, 'other chat'), path, config(backend))
    expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(2)
  })

  it('answers 503 when the job cannot be written, so the platform delivers again', async () => {
    const broken: JobBackend = {
      name: 'broken',
      enqueue: () => Promise.reject(new Error('database is down')),
      dequeue: () => Promise.resolve([]),
      ack: () => Promise.resolve(),
      nack: () => Promise.resolve(),
    }
    const res = await handleChannelWebhook(
      update(1, 42, 'hi'),
      '/api/agents/support/channels/telegram/webhook',
      config(broken),
    )
    expect(res.status).toBe(503)
  })

  it('holds a message for the settle window, so the next ones of the chat join it', async () => {
    const base = config(backend)
    const res = await handleChannelWebhook(
      update(1, 42, 'hi'),
      '/api/agents/support/channels/telegram/webhook',
      { ...base, enqueue: { ...base.enqueue, settle: { seconds: 60 } } },
    )

    expect(res.status).toBe(200)
    expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(0)
  })

  it('queues a message without a chat at once, even with a settle window', async () => {
    const base = config(backend)
    const res = await handleChannelWebhook(
      update(1, 42, 'hi'),
      '/api/agents/support/channels/telegram/webhook',
      {
        ...base,
        enqueue: { ...base.enqueue, concurrencyKey: () => undefined, settle: { seconds: 60 } },
      },
    )

    expect(res.status).toBe(200)
    expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(1)
  })

  it('refuses a config with both onMessage and enqueue', async () => {
    await expect(
      handleChannelWebhook(update(1, 42, 'hi'), '/api/agents/support/channels/telegram/webhook', {
        ...config(backend),
        onMessage: () => undefined,
      }),
    ).rejects.toThrow(/either onMessage or enqueue/)
  })
})
