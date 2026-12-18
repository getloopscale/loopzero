// T5a.1a — Web Standards migration (leaf-first slice). Web Crypto's
// `crypto.randomUUID()` is available on globalThis in every supported
// runtime (Node 22+, CF Workers, Bun, Deno, browsers).
// No node:crypto import needed.

import {
  type JobBackend,
  type JobDequeueOptions,
  type JobEnqueueInput,
  type JobLease,
  type JobLeaseFence,
  type JobNackOptions,
  type SettleWindow,
  JobLeaseLostError,
  settleWindowOf,
} from './job-backend.js'

/**
 * In-memory job backend for dev + tests + single-instance prototypes.
 *
 * Zero external dependencies. Storage is two Maps:
 *   - `pending: Map<jobId, PendingEntry>` — all enqueued jobs (locked or not)
 *   - `idempotencyMap: Map<name + key, { key; jobId; expiresAt }>` — dedup
 *     window, scoped to the job name like PostgresJobBackend's unique index
 *
 * A job that fails for good is dropped with a `console.warn` naming it and its
 * last error; this backend keeps no failed jobs and retries immediately, with
 * no backoff. `PostgresJobBackend` keeps failed jobs and backs off.
 *
 * This is one of two first-party backends shipped in core.
 * Production deploys plug in PostgresJobBackend (T3.1).
 *
 * EC-104 (jobs-crons-webhooks-cost-tracking-plan): registers a
 * `process.on('beforeExit')` handler that clears pending dispatch timers
 * and logs a warning with the dropped count. Failure mode is visible,
 * not silent. `destroy()` removes the listener for test isolation.
 */

export interface InMemoryJobBackendOptions {
  /** Maximum pending entries before oldest is dropped + warning logged. */
  maxPending?: number
}

interface PendingEntry {
  jobId: string
  name: string
  input: unknown
  attempts: number
  maxAttempts: number
  traceparent?: string
  availableAt: number
  lockExpiresAt: number | null
  leaseToken: string | null
  dispatchTimer: NodeJS.Timeout | null
  /** Enqueue order, to break ties between jobs available at the same time. */
  seq: number
  concurrencyKey?: string
  keepKeyForSeconds?: number
  idempotencyKey?: string
  /** The job whose lease holds this one as part of its batch. */
  batchLeader: string | null
  /** When the job was enqueued, for the limit of a settle window. */
  enqueuedAt: number
}

interface IdempotencyEntry {
  key: string
  jobId: string
  expiresAt: number
}

const DEFAULT_MAX_PENDING = 10_000

/** A job name cannot contain NUL (`defineJob` allows `[a-z0-9-]`), so the pair cannot collide. */
const scopedKey = (name: string, key: string): string => `${name}\u0000${key}`

const isHeld = (e: PendingEntry, now: number): boolean =>
  e.lockExpiresAt !== null && e.lockExpiresAt > now

/** Neither held by a lease nor waiting for its time. */
const isFree = (e: PendingEntry, now: number): boolean => !isHeld(e, now) && e.availableAt <= now

/** The concurrency scope of a job: its name and key, or none. */
const keyOf = (e: PendingEntry): string | undefined =>
  e.concurrencyKey === undefined ? undefined : scopedKey(e.name, e.concurrencyKey)

/**
 * Per concurrency key, the one job that may be leased: the oldest unfinished one available, and
 * only while no lease holds the key. The same rule as PostgresJobBackend's head-of-line check.
 */
function runnableHeads(ordered: readonly PendingEntry[], now: number): Map<string, PendingEntry> {
  const heads = new Map<string, PendingEntry>()
  const held = new Set<string>()
  for (const entry of ordered) {
    const key = keyOf(entry)
    if (key === undefined) continue
    if (isHeld(entry, now)) held.add(key)
    else if (!heads.has(key) && entry.availableAt <= now) heads.set(key, entry)
  }
  for (const key of held) heads.delete(key)
  return heads
}

function takeLease(
  e: PendingEntry,
  lease: { token: string; until: number },
  leader: string | null,
): void {
  e.lockExpiresAt = lease.until
  e.leaseToken = lease.token
  e.attempts += 1
  e.batchLeader = leader
}

/** The leader and the free jobs of its name and key, oldest first, up to `max`, all under its lease. */
function takeBatch(
  leader: PendingEntry,
  ordered: readonly PendingEntry[],
  opts: { max: number; now: number; lease: { token: string; until: number } },
): { jobId: string; input: unknown }[] {
  const batch = [{ jobId: leader.jobId, input: leader.input }]
  for (const other of ordered) {
    if (batch.length >= opts.max) break
    const sameKey = other.name === leader.name && other.concurrencyKey === leader.concurrencyKey
    if (other === leader || !sameKey || !isFree(other, opts.now)) continue
    takeLease(other, opts.lease, leader.jobId)
    batch.push({ jobId: other.jobId, input: other.input })
  }
  return batch
}

export class InMemoryJobBackend implements JobBackend {
  readonly name = 'memory'
  readonly #pending = new Map<string, PendingEntry>()
  readonly #idempotency = new Map<string, IdempotencyEntry>()
  readonly #maxPending: number
  #beforeExitHandler: (() => void) | null = null
  #destroyed = false
  #seq = 0

  constructor(opts: InMemoryJobBackendOptions = {}) {
    this.#maxPending = opts.maxPending ?? DEFAULT_MAX_PENDING
    // EC-104 — register graceful shutdown handler. We keep a reference
    // so `destroy()` can remove it (test isolation; avoid leaking
    // listeners across vitest test files).
    this.#beforeExitHandler = (): void => {
      this.#cleanupOnShutdown()
    }
    process.on('beforeExit', this.#beforeExitHandler)
  }

  async enqueue(input: JobEnqueueInput): Promise<{ jobId: string }> {
    // Overflow eviction (visible failure, not silent leak)
    if (this.#pending.size >= this.#maxPending) {
      const oldestKey = this.#pending.keys().next().value
      if (oldestKey) {
        const oldest = this.#pending.get(oldestKey)
        if (oldest?.dispatchTimer) clearTimeout(oldest.dispatchTimer)
        this.#pending.delete(oldestKey)
      }

      console.warn(
        `[loopzero:jobs:memory] pending overflow at ${this.#maxPending} — dropped oldest. ` +
          'Switch to PostgresJobBackend for production.',
      )
    }

    // Idempotency dedup
    if (input.idempotencyKey) {
      const existing = this.#idempotency.get(scopedKey(input.name, input.idempotencyKey))
      const now = Date.now()
      if (existing && existing.expiresAt > now) {
        return { jobId: existing.jobId }
      }
    }

    const settle = settleWindowOf(input)
    const jobId = globalThis.crypto.randomUUID()
    const now = Date.now()
    const scheduledAt = input.runAt?.getTime() ?? now + (input.delaySeconds ?? 0) * 1000
    const availableAt = settle ? Math.max(scheduledAt, now + settle.seconds * 1000) : scheduledAt
    if (settle) this.#holdTheBurst(input, settle, now)
    const entry: PendingEntry = {
      seq: this.#seq++,
      concurrencyKey: input.concurrencyKey,
      keepKeyForSeconds: input.keepKeyForSeconds,
      idempotencyKey: input.idempotencyKey,
      batchLeader: null,
      enqueuedAt: now,
      jobId,
      name: input.name,
      input: input.input,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 1,
      traceparent: input.traceparent,
      availableAt,
      lockExpiresAt: null,
      leaseToken: null,
      dispatchTimer: null,
    }
    this.#pending.set(jobId, entry)

    if (input.idempotencyKey) {
      // Default TTL window matches typical idempotency expectations;
      // explicit idempotency(key, ttl) check overrides per caller.
      this.#idempotency.set(scopedKey(input.name, input.idempotencyKey), {
        key: input.idempotencyKey,
        jobId,
        expiresAt: now + 60_000,
      })
    }

    return Promise.resolve({ jobId })
  }

  /**
   * Moves the jobs of the burst a settling job joins to the end of its window, never earlier than
   * they already were and never past their own `maxSeconds`. A job a worker holds is left alone.
   */
  #holdTheBurst(input: JobEnqueueInput, settle: SettleWindow, now: number): void {
    for (const entry of this.#pending.values()) {
      if (entry.name !== input.name || entry.concurrencyKey !== input.concurrencyKey) continue
      if (isHeld(entry, now) || entry.batchLeader !== null) continue
      const until = Math.min(
        now + settle.seconds * 1000,
        entry.enqueuedAt + settle.maxSeconds * 1000,
      )
      entry.availableAt = Math.max(entry.availableAt, until)
    }
  }

  async dequeue(opts: JobDequeueOptions): Promise<JobLease[]> {
    const batchSize = opts.batchSize ?? 1
    const lockSeconds = opts.lockSeconds ?? 30
    const now = Date.now()
    this.#failExpiredLastLeases(opts, now)

    const ordered = [...this.#pending.values()].sort(
      (a, b) => a.availableAt - b.availableAt || a.seq - b.seq,
    )
    const runnable = runnableHeads(ordered, now)
    const leases: JobLease[] = []
    for (const entry of ordered) {
      if (leases.length >= batchSize) break
      if (!isFree(entry, now)) continue
      const key = keyOf(entry)
      if (key !== undefined && runnable.get(key) !== entry) continue
      const lease = { token: globalThis.crypto.randomUUID(), until: now + lockSeconds * 1000 }
      takeLease(entry, lease, null)
      const max = opts.batchByName?.[entry.name]
      const batch =
        max !== undefined && key !== undefined
          ? takeBatch(entry, ordered, { max, now, lease })
          : undefined
      // The key is held now: no second job of it in this dequeue.
      if (key !== undefined) runnable.delete(key)
      leases.push({
        jobId: entry.jobId,
        name: entry.name,
        input: entry.input,
        attempts: entry.attempts,
        maxAttempts: entry.maxAttempts,
        traceparent: entry.traceparent,
        lockExpiresAt: new Date(lease.until),
        leaseToken: lease.token,
        batch,
      })
    }
    return Promise.resolve(leases)
  }

  /**
   * A lease that expired on the last attempt: the worker stopped without ack or nack, so the job is
   * failed here instead of being leased past its ceiling, as in PostgresJobBackend
   * (getloopscale/loopzero#11, getloopscale/loopzero#24).
   */
  #failExpiredLastLeases(opts: JobDequeueOptions, now: number): void {
    for (const entry of [...this.#pending.values()]) {
      const ceiling = opts.maxAttemptsByName?.[entry.name] ?? entry.maxAttempts
      const expired = entry.lockExpiresAt !== null && entry.lockExpiresAt <= now
      if (expired && entry.attempts >= ceiling) {
        const error =
          `lease expired on the last attempt (${String(entry.attempts)} of ${String(ceiling)}): ` +
          'the worker stopped without ack or nack'
        this.#drop(entry, error)
        opts.onExpiredLastLease?.({
          jobId: entry.jobId,
          name: entry.name,
          input: entry.input,
          attempts: entry.attempts,
          error,
        })
      }
    }
  }

  /** The job and the jobs its lease holds as a batch. */
  #group(jobId: string, entry: PendingEntry): PendingEntry[] {
    return [
      entry,
      ...[...this.#pending.values()].filter(
        (e) => e.batchLeader === jobId && e.leaseToken === entry.leaseToken,
      ),
    ]
  }

  async ack(jobId: string, fence?: JobLeaseFence): Promise<void> {
    const entry = this.#pending.get(jobId)
    this.#assertHeld(jobId, entry, fence, 'ack')
    if (!entry) return Promise.resolve()
    const now = Date.now()
    for (const done of this.#group(jobId, entry)) {
      if (done.dispatchTimer) clearTimeout(done.dispatchTimer)
      this.#pending.delete(done.jobId)
      // A kept key outlives the job, so a redelivery of the same event is not run again.
      if (done.idempotencyKey !== undefined && done.keepKeyForSeconds !== undefined) {
        const held = this.#idempotency.get(scopedKey(done.name, done.idempotencyKey))
        if (held) held.expiresAt = Math.max(held.expiresAt, now + done.keepKeyForSeconds * 1000)
      }
    }
    return Promise.resolve()
  }

  async extendLease(
    jobId: string,
    opts: { leaseToken: string; lockSeconds: number },
  ): Promise<Date> {
    const entry = this.#pending.get(jobId)
    this.#assertHeld(jobId, entry, opts, 'extend')
    if (!entry) throw new JobLeaseLostError(jobId, 'extend')
    const until = Date.now() + opts.lockSeconds * 1000
    for (const held of this.#group(jobId, entry)) held.lockExpiresAt = until
    return Promise.resolve(new Date(until))
  }

  async nack(jobId: string, opts: JobNackOptions): Promise<void> {
    const entry = this.#pending.get(jobId)
    this.#assertHeld(jobId, entry, opts, 'nack')
    if (!entry) return Promise.resolve()
    const group = this.#group(jobId, entry)
    if (opts.nonRetryable || entry.attempts >= (opts.maxAttempts ?? entry.maxAttempts)) {
      for (const failed of group) this.#drop(failed, opts.error)
    } else {
      // Release the lock of the job and of its batch: they come back together, after the wait the
      // handler asked for when it gave one.
      const availableAt =
        opts.retryAfterSeconds === undefined
          ? undefined
          : Date.now() + opts.retryAfterSeconds * 1000
      for (const released of group) {
        released.lockExpiresAt = null
        released.leaseToken = null
        released.batchLeader = null
        if (availableAt !== undefined) released.availableAt = availableAt
      }
    }
    return Promise.resolve()
  }

  async release(jobId: string, fence?: JobLeaseFence): Promise<void> {
    const entry = this.#pending.get(jobId)
    this.#assertHeld(jobId, entry, fence, 'release')
    if (!entry) return Promise.resolve()
    for (const released of this.#group(jobId, entry)) {
      released.lockExpiresAt = null
      released.leaseToken = null
      released.batchLeader = null
      released.attempts -= 1
    }
    return Promise.resolve()
  }

  /**
   * Fail a job for good. This backend keeps no failed jobs; it says so instead of dropping one
   * silently (getloopscale/loopzero#1014). PostgresJobBackend keeps them with `last_error`.
   */
  #drop(entry: PendingEntry, error: string): void {
    if (entry.dispatchTimer) clearTimeout(entry.dispatchTimer)
    this.#pending.delete(entry.jobId)
    console.warn(
      `[loopzero:jobs:memory] job "${entry.name}" (${entry.jobId}) failed after ${String(entry.attempts)} ` +
        `attempt(s) and was dropped: ${error}`,
    )
  }

  /**
   * The job holding `key` within its window, or null. With `name`, only that job type's key
   * matches, as `enqueue` deduplicates on (name, key); without it, the first job holding the key.
   */
  idempotency(key: string, ttlSeconds: number, name?: string): Promise<{ jobId: string } | null> {
    const now = Date.now()
    const existing =
      name === undefined
        ? [...this.#idempotency.values()].find((e) => e.key === key && e.expiresAt > now)
        : this.#idempotency.get(scopedKey(name, key))
    if (!existing || existing.expiresAt <= now) {
      return Promise.resolve(null)
    }
    // Renew if caller's ttl differs
    existing.expiresAt = Math.max(existing.expiresAt, now + ttlSeconds * 1000)
    return Promise.resolve({ jobId: existing.jobId })
  }

  /**
   * Remove the beforeExit listener and clear all pending timers.
   * Idempotent — safe to call multiple times. Use in test teardown to
   * avoid leaking listeners across vitest test files.
   */
  destroy(): void {
    if (this.#destroyed) return
    this.#destroyed = true
    if (this.#beforeExitHandler) {
      process.off('beforeExit', this.#beforeExitHandler)
      this.#beforeExitHandler = null
    }
    for (const entry of this.#pending.values()) {
      if (entry.dispatchTimer) clearTimeout(entry.dispatchTimer)
    }
  }

  /** A fenced call whose lease no longer holds the job is refused (getloopscale/loopzero#1012). */
  #assertHeld(
    jobId: string,
    entry: PendingEntry | undefined,
    fence: JobLeaseFence | undefined,
    operation: 'ack' | 'nack' | 'extend' | 'release',
  ): void {
    if (fence?.leaseToken === undefined) return
    if (entry?.leaseToken !== fence.leaseToken) throw new JobLeaseLostError(jobId, operation)
  }

  /** EC-104 test hook — invokes the shutdown handler synchronously. */
  triggerBeforeExitForTest(): void {
    this.#cleanupOnShutdown()
  }

  #cleanupOnShutdown(): void {
    const droppedCount = this.#pending.size
    for (const entry of this.#pending.values()) {
      if (entry.dispatchTimer) clearTimeout(entry.dispatchTimer)
    }
    if (droppedCount > 0) {
      console.warn(
        `[loopzero:jobs:memory] ${droppedCount} jobs dropped on shutdown — ` +
          'use PostgresJobBackend for durability across restarts.',
      )
    }
  }
}
