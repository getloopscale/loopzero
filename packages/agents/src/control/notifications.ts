/**
 * Durable notifications into a session: an event from outside (CI, a review, a reminder) reaches the
 * agent that owns the conversation, in that conversation's history, instead of starting a fresh
 * agent that knows nothing of it.
 *
 * `send` records the notification first, then delivers it: into the running turn when there is one
 * (`steer`), else as a turn of its own on the same session. A delivery that fails stays `pending`
 * with its error, and `deliverDue` (run it from a scheduled job) tries again until `maxAttempts`.
 * `idempotencyKey` makes a resend a no-op, so a webhook retried by its sender lands once.
 *
 * Each attempt holds a lease, renewed while the turn runs, so two workers never deliver the same
 * notification at once. Delivery is at least once: a worker that dies after the turn and before the
 * result is written leaves a notification that is delivered again when its lease runs out.
 */

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import { attemptDelivery, existing, type Delivery } from './notification-delivery.js'
import { defaultNotificationPolicy, type NotificationPolicy } from './notification-policy.js'
import {
  createInMemoryNotificationStore,
  type NotificationPriority,
  type NotificationRecord,
  type NotificationStore,
} from './notification-store.js'
import { SESSION_ID, type SessionStore } from './session-store.js'

/** What a caller sends. */
export interface NotificationInput {
  /** What the notification is about, such as `ci` or `review`. Shown to the model. */
  kind: string
  body: string
  /** Default `medium`. */
  priority?: NotificationPriority
  /** A second send with the same key on the same session returns the first record. */
  idempotencyKey?: string
  /** Not delivered before this instant; `deliverDue` picks it up once due. */
  notBefore?: Date
}

/** A delivery that left the notification `pending`; a job running `deliver` retries on it. */
export class NotificationDeliveryError extends LoopZeroAgentError {
  override readonly name = 'NotificationDeliveryError'
  constructor(readonly record: NotificationRecord) {
    super(
      `notification ${record.id} to session ${record.sessionId} was not delivered (attempt ${String(record.attempts)}): ${record.lastError ?? 'held back by the policy or by another worker'}`,
      { code: 'NOTIFICATION_NOT_DELIVERED', isRetryable: true },
    )
  }
}

export interface NotificationCenterOptions {
  /** The sessions notifications are delivered into. */
  sessions: SessionStore
  /** Default: in memory. */
  store?: NotificationStore
  /** Attempts before a notification is marked `failed`. Default 5. */
  maxAttempts?: number
  /** How long an attempt holds a notification without a renewal. Default 60000. */
  leaseMs?: number
  /** Where a lease that could not be renewed is written, one line each. */
  report?: (line: string) => void
  /** Default `() => new Date()`. */
  clock?: () => Date
  /** The text the agent receives. Default `[notification: <kind>, priority <p>]\n<body>`. */
  format?: (record: NotificationRecord) => string
  /** When and how each notification reaches the agent. Default {@link defaultNotificationPolicy}. */
  policy?: NotificationPolicy
  /** The text of summarized notifications. Default one line each: the kind and the body's first line. */
  formatSummary?: (records: readonly NotificationRecord[]) => string
}

export interface NotificationCenter {
  /** Record a notification and deliver it now, unless `notBefore` is in the future. */
  send(sessionId: string, input: NotificationInput): Promise<NotificationRecord>
  /**
   * Record a notification and leave it `pending` for `deliver` or `deliverDue`, for a caller that
   * cannot wait for the turn, such as a webhook. `created` is false for a repeated `idempotencyKey`.
   */
  enqueue(
    sessionId: string,
    input: NotificationInput,
  ): Promise<{ record: NotificationRecord; created: boolean }>
  /**
   * One delivery attempt of one notification, for a job queue with retries: returns the record once
   * it is no longer `pending`, and throws {@link NotificationDeliveryError} while it still is.
   */
  deliver(id: string): Promise<NotificationRecord>
  /** Deliver every pending notification that is due; returns them after the attempt. */
  deliverDue(now?: Date): Promise<NotificationRecord[]>
  /**
   * Withdraw a notification. One already settled, or being delivered right now, is returned as it
   * is: read `status` to tell.
   */
  discard(id: string): Promise<NotificationRecord>
}

const PRIORITIES: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'urgent'])
const DEFAULT_MAX_ATTEMPTS = 5
const DEFAULT_LEASE_MS = 60_000

function validated(input: NotificationInput): NotificationInput {
  if (typeof input.kind !== 'string' || input.kind.trim() === '') {
    throw new TypeError('sendNotification: kind must be a non-empty string')
  }
  if (typeof input.body !== 'string' || input.body.trim() === '') {
    throw new TypeError('sendNotification: body must be a non-empty string')
  }
  if (input.priority !== undefined && !PRIORITIES.has(input.priority)) {
    throw new TypeError(
      `sendNotification: priority must be low, medium, high or urgent (got ${input.priority})`,
    )
  }
  if (input.notBefore !== undefined && Number.isNaN(input.notBefore.getTime())) {
    throw new TypeError('sendNotification: notBefore must be a valid Date')
  }
  return input
}

function defaultFormat(record: NotificationRecord): string {
  return `[notification: ${record.kind}, priority ${record.priority}]\n${record.body}`
}

const SUMMARY_LINE_CHARS = 200

function defaultFormatSummary(records: readonly NotificationRecord[]): string {
  const lines = records.map(({ kind, body }) => {
    const [line = ''] = body.trim().split('\n', 1)
    const cut = line.length > SUMMARY_LINE_CHARS ? `${line.slice(0, SUMMARY_LINE_CHARS)}...` : line
    return `- ${kind}: ${cut}`
  })
  const count = records.length === 1 ? '1 notification' : `${String(records.length)} notifications`
  return `[${count}]\n${lines.join('\n')}`
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`createNotificationCenter: ${name} must be a positive integer`)
  }
  return value
}

/** Build the center that records and delivers notifications into `sessions`. */
export function createNotificationCenter(options: NotificationCenterOptions): NotificationCenter {
  const delivery: Delivery = {
    sessions: options.sessions,
    store: options.store ?? createInMemoryNotificationStore(),
    maxAttempts: positiveInteger('maxAttempts', options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
    leaseMs: positiveInteger('leaseMs', options.leaseMs ?? DEFAULT_LEASE_MS),
    clock: options.clock ?? (() => new Date()),
    policy: options.policy ?? defaultNotificationPolicy,
    format: options.format ?? defaultFormat,
    formatSummary: options.formatSummary ?? defaultFormatSummary,
    report: options.report,
  }
  const attemptOne = async (id: string): Promise<NotificationRecord> =>
    (await attemptDelivery(delivery, [id])).at(0) ?? existing(delivery.store, id)

  const enqueue: NotificationCenter['enqueue'] = async (sessionId, input) => {
    if (!SESSION_ID.test(sessionId)) {
      throw new TypeError(
        `sendNotification: session id must be 1 to 64 letters, digits, "_" or "-" (got ${JSON.stringify(sessionId)})`,
      )
    }
    const { kind, body, priority, idempotencyKey, notBefore } = validated(input)
    return delivery.store.insert({
      id: crypto.randomUUID(),
      sessionId,
      kind,
      body,
      priority: priority ?? 'medium',
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ...(notBefore === undefined ? {} : { notBefore }),
      createdAt: delivery.clock(),
      status: 'pending',
      attempts: 0,
    })
  }

  return {
    enqueue,
    async send(sessionId, input) {
      const { record, created } = await enqueue(sessionId, input)
      const early = input.notBefore !== undefined && input.notBefore > delivery.clock()
      return created && !early ? attemptOne(record.id) : record
    },
    async deliver(id) {
      const record = await existing(delivery.store, id)
      if (record.status !== 'pending') return record
      const after = await attemptOne(id)
      if (after.status === 'pending') throw new NotificationDeliveryError(after)
      return after
    },
    async deliverDue(now = delivery.clock()) {
      const due = await delivery.store.listDue(now)
      return attemptDelivery(
        delivery,
        due.map((record) => record.id),
      )
    },
    async discard(id) {
      return (await delivery.store.discard(id, delivery.clock())) ?? existing(delivery.store, id)
    },
  }
}
