/**
 * Signals: something a session follows changed outside, and the session is told. A session
 * subscribes to a resource, such as a pull request or a document of an MCP server. Whoever hears
 * about the resource (a webhook, an MCP event, an MCP notification) calls `notify`, and every
 * session that follows it gets a notification in its own history.
 */
import type { NotificationRecord } from './notification-store.js'
import type { NotificationCenter, NotificationInput } from './notifications.js'
import {
  createInMemorySignalSubscriptionStore,
  type SignalSubscriptionStore,
} from './signal-subscriptions.js'

/** What happened to a resource. `idempotencyKey` makes a repeated event reach each session once. */
export interface Signal extends NotificationInput {
  readonly resource: string
}

export interface SignalProvider {
  subscribe(sessionId: string, resource: string): Promise<void>
  /** Whether the session followed it. */
  unsubscribe(sessionId: string, resource: string): Promise<boolean>
  /** What `sessionId` follows. */
  subscriptions(sessionId: string): Promise<string[]>
  /**
   * Record the signal for every session that follows its resource, and start delivering it. It
   * resolves once recorded, before any turn runs, so the sender of a webhook is answered in time.
   * Rejects when it could not be recorded for some session: the sender should try again, with the
   * same `idempotencyKey`.
   */
  notify(signal: Signal): Promise<NotificationRecord[]>
  /** Resolves when every delivery started so far has ended, for shutdown and tests. */
  idle(): Promise<void>
}

export interface SignalProviderOptions {
  /** Delivers into the sessions. Run its `deliverDue` from a job: it retries what failed here. */
  readonly center: Pick<NotificationCenter, 'enqueue' | 'deliver'>
  /** Default: in memory, so a restart forgets who follows what. */
  readonly subscriptions?: SignalSubscriptionStore
  /** Where a delivery that has to be tried again is written, one line each. */
  readonly report?: (line: string) => void
}

export function createSignalProvider(options: SignalProviderOptions): SignalProvider {
  const { center, report } = options
  const store = options.subscriptions ?? createInMemorySignalSubscriptionStore()
  const running = new Set<Promise<void>>()

  const deliver = async (id: string): Promise<void> => {
    try {
      await center.deliver(id)
    } catch (error) {
      report?.(`signal ${id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  return {
    subscribe: (sessionId, resource) => store.add(sessionId, resource),
    unsubscribe: (sessionId, resource) => store.remove(sessionId, resource),
    subscriptions: (sessionId) => store.resourcesOf(sessionId),
    async notify({ resource, ...input }) {
      const sessions = await store.sessionsOf(resource)
      const results = await Promise.allSettled(sessions.map((id) => center.enqueue(id, input)))
      const recorded = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
      for (const { record, created } of recorded) {
        if (!created || record.notBefore !== undefined) continue
        const delivery = deliver(record.id).finally(() => running.delete(delivery))
        running.add(delivery)
      }
      const failures = results.flatMap((r) =>
        r.status === 'rejected' ? [r.reason as unknown] : [],
      )
      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          `a signal about ${resource} was not recorded for ${String(failures.length)} of ${String(sessions.length)} sessions`,
        )
      }
      return recorded.map(({ record }) => record)
    },
    async idle() {
      while (running.size > 0) await Promise.all(running)
    },
  }
}
