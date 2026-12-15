// One delivery attempt: hold the notification, follow the policy, put it in front of the agent, and
// write what came of it.
import type { NotificationPolicy } from './notification-policy.js'
import {
  NotificationNotFoundError,
  type NotificationRecord,
  type NotificationResult,
  type NotificationStore,
} from './notification-store.js'
import type { SessionStore } from './session-store.js'

/** Events only a model that has read the message can cause. */
const MODEL_EVENTS: ReadonlySet<string> = new Set([
  'text_delta',
  'thinking',
  'partial_tool_call',
  'tool_call',
  'tool_result',
])

/** A notification this worker holds, until `release`. */
interface Claim {
  readonly record: NotificationRecord
  readonly token: string
  readonly release: () => void
}

/** What putting a text in front of the agent came to. */
type Reach =
  | { readonly as: 'read'; readonly via: 'steer' | 'turn'; readonly error?: string }
  | { readonly as: 'unread'; readonly error: string }
  | { readonly as: 'busy' }

/**
 * What a delivery works with. It also owns the turns it starts, so a socket's cancel never stops
 * them.
 */
export interface Delivery {
  readonly sessions: SessionStore
  readonly store: NotificationStore
  readonly maxAttempts: number
  readonly leaseMs: number
  readonly clock: () => Date
  readonly policy: NotificationPolicy
  readonly format: (record: NotificationRecord) => string
  readonly formatSummary: (records: readonly NotificationRecord[]) => string
  readonly report: ((line: string) => void) | undefined
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function leaseEnd(d: Delivery): Date {
  return new Date(d.clock().getTime() + d.leaseMs)
}

/** The record, or a {@link NotificationNotFoundError}. */
export async function existing(store: NotificationStore, id: string): Promise<NotificationRecord> {
  const record = await store.get(id)
  if (record === undefined) throw new NotificationNotFoundError(id)
  return record
}

/** Renew the lease a third of the way through, until the returned function is called. */
function keepLease(d: Delivery, id: string, token: string): () => void {
  const renew = async (): Promise<void> => {
    try {
      if (!(await d.store.renew(id, token, leaseEnd(d)))) {
        d.report?.(`notification ${id}: lease lost while it was being delivered`)
      }
    } catch (error) {
      // The last renewed lease still holds; the next tick tries again.
      d.report?.(`notification ${id}: lease renewal failed: ${describe(error)}`)
    }
  }
  const timer = setInterval(() => void renew(), Math.max(1, Math.floor(d.leaseMs / 3)))
  timer.unref()
  return () => {
    clearInterval(timer)
  }
}

/** Put `text` in front of the agent: into the running turn, or in a new one. */
async function reach(d: Delivery, sessionId: string, text: string): Promise<Reach> {
  if ((await d.sessions.steer(sessionId, text)) === 'steered') return { as: 'read', via: 'steer' }
  let read = false as boolean
  const outcome = await d.sessions.run(
    sessionId,
    text,
    (event) => {
      read ||= MODEL_EVENTS.has(event.type)
    },
    d,
  )
  if (outcome.ok) return { as: 'read', via: 'turn' }
  if (outcome.code === 'busy') return { as: 'busy' }
  const error =
    'reason' in outcome && typeof outcome.reason === 'string' ? outcome.reason : outcome.code
  // Another turn would repeat what the model did, or restart what the owner stopped.
  if (read || outcome.code === 'interrupted') return { as: 'read', via: 'turn', error }
  return { as: 'unread', error }
}

/** The attempt did not reach the model: tried again until the attempts run out. */
function failure(d: Delivery, record: NotificationRecord, lastError: string): NotificationResult {
  return { status: record.attempts >= d.maxAttempts ? 'failed' : 'pending', lastError }
}

/** Not tried: the attempt is given back. */
function heldBack(record: NotificationRecord, notBefore?: Date): NotificationResult {
  return {
    status: 'pending',
    attempts: record.attempts - 1,
    ...(notBefore === undefined ? {} : { notBefore }),
  }
}

function resultOf(
  d: Delivery,
  record: NotificationRecord,
  reached: Reach,
  summarized: boolean,
): NotificationResult {
  if (reached.as === 'busy') return heldBack(record)
  if (reached.as === 'unread') return failure(d, record, reached.error)
  return {
    status: 'delivered',
    deliveredVia: reached.via,
    deliveredAt: d.clock(),
    ...(summarized ? { summarized } : {}),
    ...(reached.error === undefined ? {} : { lastError: reached.error }),
  }
}

async function settle(
  d: Delivery,
  claim: Claim,
  result: NotificationResult,
): Promise<NotificationRecord> {
  try {
    const { id } = claim.record
    return (await d.store.settle(id, claim.token, result)) ?? (await existing(d.store, id))
  } finally {
    claim.release()
  }
}

/** Hold a notification, or `undefined` when it is settled or another worker is delivering it. */
async function claim(d: Delivery, id: string): Promise<Claim | undefined> {
  const token = crypto.randomUUID()
  const record = await d.store.claim(id, { token, now: d.clock(), until: leaseEnd(d) })
  return record === undefined ? undefined : { record, token, release: keepLease(d, id, token) }
}

/** Follow the policy for one held notification; `undefined` leaves it to a summary. */
async function follow(d: Delivery, held: Claim): Promise<NotificationResult | undefined> {
  const { record } = held
  if (record.attempts > d.maxAttempts) {
    return {
      status: 'failed',
      lastError: 'the worker delivering the last attempt stopped before it finished',
    }
  }
  try {
    const session = d.sessions.isBusy(record.sessionId) ? 'busy' : 'idle'
    const decision = await d.policy({ record, session, now: d.clock() })
    switch (decision.action) {
      case 'deliver':
        return resultOf(d, record, await reach(d, record.sessionId, d.format(record)), false)
      case 'summarize':
        return undefined
      case 'queue':
        return heldBack(record)
      case 'defer':
        return heldBack(record, decision.until)
      case 'persist':
        return { status: 'stored' }
      case 'discard':
        return { status: 'discarded' }
    }
  } catch (error) {
    return failure(d, record, describe(error))
  }
}

/** Deliver the summarized notifications of one session in one message. */
async function summarize(d: Delivery, claims: readonly Claim[]): Promise<NotificationRecord[]> {
  const first = claims.at(0)
  if (first === undefined) return []
  let toResult: (record: NotificationRecord) => NotificationResult
  try {
    const text = d.formatSummary(claims.map((c) => c.record))
    const reached = await reach(d, first.record.sessionId, text)
    toResult = (record) => resultOf(d, record, reached, true)
  } catch (error) {
    toResult = (record) => failure(d, record, describe(error))
  }
  return Promise.all(claims.map((c) => settle(d, c, toResult(c.record))))
}

/** One delivery attempt of each notification; returns them as the store holds them afterwards. */
export async function attemptDelivery(
  d: Delivery,
  ids: readonly string[],
): Promise<NotificationRecord[]> {
  const settled: NotificationRecord[] = []
  const summaries = new Map<string, Claim[]>()
  for (const id of ids) {
    const held = await claim(d, id)
    if (held === undefined) {
      settled.push(await existing(d.store, id))
      continue
    }
    const result = await follow(d, held)
    if (result !== undefined) {
      settled.push(await settle(d, held, result))
      continue
    }
    const { sessionId } = held.record
    summaries.set(sessionId, [...(summaries.get(sessionId) ?? []), held])
  }
  for (const claims of summaries.values()) settled.push(...(await summarize(d, claims)))
  return settled
}
