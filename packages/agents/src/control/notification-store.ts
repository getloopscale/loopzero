// What a notification is, and where notifications are kept between delivery attempts.
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

export type NotificationPriority = 'low' | 'medium' | 'high' | 'urgent'
/** `stored` is kept for the app to read and never shown to the agent. */
export type NotificationStatus = 'pending' | 'delivered' | 'failed' | 'stored' | 'discarded'

/** One notification, as the store keeps it. */
export interface NotificationRecord {
  readonly id: string
  readonly sessionId: string
  readonly kind: string
  readonly body: string
  readonly priority: NotificationPriority
  readonly idempotencyKey?: string
  readonly notBefore?: Date
  readonly createdAt: Date
  readonly status: NotificationStatus
  readonly attempts: number
  /** How it reached the agent: into a running turn, or as a turn of its own. */
  readonly deliveredVia?: 'steer' | 'turn'
  readonly deliveredAt?: Date
  /** The agent was given one line of it, in a summary. */
  readonly summarized?: boolean
  /** Why the last attempt failed. */
  readonly lastError?: string
}

/** A worker's hold on one notification while it delivers it. */
export interface NotificationLease {
  readonly token: string
  readonly now: Date
  /** The hold ends here unless it is renewed. */
  readonly until: Date
}

/** What one attempt came to. */
export type NotificationResult =
  | {
      readonly status: 'delivered'
      readonly deliveredVia: 'steer' | 'turn'
      readonly deliveredAt: Date
      readonly summarized?: boolean
      /** The turn ended in an error after the model had read the notification. */
      readonly lastError?: string
    }
  | { readonly status: 'pending' | 'failed'; readonly lastError: string }
  /** Held back, not tried: `attempts` is given back, and `notBefore` moves the date when set. */
  | { readonly status: 'pending'; readonly attempts: number; readonly notBefore?: Date }
  | { readonly status: 'stored' | 'discarded' }

/**
 * Where notifications are kept. Every write is atomic, since several workers may share one store.
 */
export interface NotificationStore {
  /**
   * Keep `record`. When one with the same (`sessionId`, `idempotencyKey`) exists, return that one
   * with `created: false`.
   */
  insert(record: NotificationRecord): Promise<{ record: NotificationRecord; created: boolean }>
  /**
   * Start an attempt: raise `attempts` by one and hold the record until `lease.until`. `undefined`
   * when it is not `pending` or another worker's lease is still running.
   */
  claim(id: string, lease: NotificationLease): Promise<NotificationRecord | undefined>
  /** Hold a claimed record until `until`; `false` when `token` no longer holds it. */
  renew(id: string, token: string, until: Date): Promise<boolean>
  /** Write the attempt's result and release the record; `undefined` when `token` no longer holds it. */
  settle(
    id: string,
    token: string,
    result: NotificationResult,
  ): Promise<NotificationRecord | undefined>
  /** Withdraw a `pending` record no lease holds at `now`; otherwise `undefined`. */
  discard(id: string, now: Date): Promise<NotificationRecord | undefined>
  get(id: string): Promise<NotificationRecord | undefined>
  /** Every record of one session, oldest first. */
  list(sessionId: string): Promise<NotificationRecord[]>
  /** `pending` records due at `now` that no lease holds, oldest first. */
  listDue(now: Date): Promise<NotificationRecord[]>
}

/** Thrown for a notification id the store does not hold. */
export class NotificationNotFoundError extends LoopZeroAgentError {
  override readonly name = 'NotificationNotFoundError'
  constructor(readonly notificationId: string) {
    super(`notification ${notificationId} does not exist`, {
      code: 'NOTIFICATION_NOT_FOUND',
      isRetryable: false,
    })
  }
}

interface Held {
  record: NotificationRecord
  lease?: { readonly token: string; readonly until: Date }
}

function isHeld(entry: Held, now: Date): boolean {
  return entry.lease !== undefined && entry.lease.until.getTime() > now.getTime()
}

function isDue(entry: Held, now: Date): boolean {
  const { status, notBefore } = entry.record
  return (
    status === 'pending' &&
    !isHeld(entry, now) &&
    (notBefore === undefined || notBefore.getTime() <= now.getTime())
  )
}

/** A store in this process's memory: lost on restart, fine for one replica and for tests. */
export function createInMemoryNotificationStore(): NotificationStore {
  const entries = new Map<string, Held>()
  const byKey = new Map<string, Held>()
  const free = (id: string, now: Date): Held | undefined => {
    const entry = entries.get(id)
    return entry?.record.status === 'pending' && !isHeld(entry, now) ? entry : undefined
  }
  const heldBy = (id: string, holder: string): Held | undefined => {
    const entry = entries.get(id)
    return entry?.lease?.token === holder ? entry : undefined
  }
  return {
    insert(record) {
      const key =
        record.idempotencyKey === undefined
          ? undefined
          : JSON.stringify([record.sessionId, record.idempotencyKey])
      const existing = key === undefined ? undefined : byKey.get(key)
      if (existing !== undefined) {
        return Promise.resolve({ record: existing.record, created: false })
      }
      const entry: Held = { record }
      entries.set(record.id, entry)
      if (key !== undefined) byKey.set(key, entry)
      return Promise.resolve({ record, created: true })
    },
    claim(id, { token, now, until }) {
      const entry = free(id, now)
      if (entry === undefined) return Promise.resolve(undefined)
      entry.lease = { token, until }
      entry.record = { ...entry.record, attempts: entry.record.attempts + 1 }
      return Promise.resolve(entry.record)
    },
    renew(id, token, until) {
      const entry = heldBy(id, token)
      if (entry === undefined) return Promise.resolve(false)
      entry.lease = { token, until }
      return Promise.resolve(true)
    },
    settle(id, token, result) {
      const entry = heldBy(id, token)
      if (entry === undefined) return Promise.resolve(undefined)
      delete entry.lease
      entry.record = { ...entry.record, ...result }
      return Promise.resolve(entry.record)
    },
    discard(id, now) {
      const entry = free(id, now)
      if (entry === undefined) return Promise.resolve(undefined)
      entry.record = { ...entry.record, status: 'discarded' }
      return Promise.resolve(entry.record)
    },
    get: (id) => Promise.resolve(entries.get(id)?.record),
    list: (sessionId) =>
      Promise.resolve(
        [...entries.values()].map((e) => e.record).filter((r) => r.sessionId === sessionId),
      ),
    listDue: (now) =>
      Promise.resolve([...entries.values()].filter((e) => isDue(e, now)).map((e) => e.record)),
  }
}
