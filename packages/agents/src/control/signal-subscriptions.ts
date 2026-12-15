/** Which sessions follow what. */

/** Where subscriptions are kept. A resource is any string that names what is followed. */
export interface SignalSubscriptionStore {
  /** A subscription already there is left as it is. */
  add(sessionId: string, resource: string): Promise<void>
  /** Whether there was one to remove. */
  remove(sessionId: string, resource: string): Promise<boolean>
  /** The sessions that follow `resource`, in the order of their ids. */
  sessionsOf(resource: string): Promise<string[]>
  /** What `sessionId` follows, in alphabetical order. */
  resourcesOf(sessionId: string): Promise<string[]>
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : 1)

/** Subscriptions of this process, gone when it ends. */
export function createInMemorySignalSubscriptionStore(): SignalSubscriptionStore {
  const bySession = new Map<string, Set<string>>()
  return {
    add: (sessionId, resource) => {
      const followed = bySession.get(sessionId) ?? new Set()
      bySession.set(sessionId, followed.add(resource))
      return Promise.resolve()
    },
    remove: (sessionId, resource) =>
      Promise.resolve(bySession.get(sessionId)?.delete(resource) ?? false),
    sessionsOf: (resource) =>
      Promise.resolve(
        [...bySession]
          .filter(([, followed]) => followed.has(resource))
          .map(([sessionId]) => sessionId)
          .sort(byCodeUnit),
      ),
    resourcesOf: (sessionId) =>
      Promise.resolve([...(bySession.get(sessionId) ?? [])].sort(byCodeUnit)),
  }
}
