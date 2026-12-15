/** One user's account at one provider. */
export interface StoredConnection {
  readonly userId: string
  readonly provider: string
  /** The credentials, encrypted. */
  readonly sealed: string
  /** Milliseconds since the epoch. */
  readonly connectedAt: number
}

/** A user on their way through a provider's consent page. */
export interface ConnectionAttempt {
  readonly state: string
  readonly userId: string
  readonly provider: string
  readonly sealed: string
  readonly returnTo: string
  readonly expiresAt: number
}

/** Where connections are kept. Each method takes effect whole or not at all. */
export interface ConnectionStore {
  saveAttempt(attempt: ConnectionAttempt): Promise<void>
  /** Return an attempt and forget it, so that a second call with the same `state` finds nothing. */
  takeAttempt(state: string): Promise<ConnectionAttempt | undefined>
  /** Save a connection in place of the one the user has with the provider. */
  saveConnection(connection: StoredConnection): Promise<void>
  getConnection(userId: string, provider: string): Promise<StoredConnection | undefined>
  /** By provider. */
  listConnections(userId: string): Promise<StoredConnection[]>
  /** Forget a connection; with `sealed`, only while that is what it holds. */
  deleteConnection(userId: string, provider: string, sealed?: string): Promise<void>
  /**
   * Hold a connection until `until`, so that one instance at a time refreshes it. `undefined` when it is
   * held at `now`, or does not exist.
   */
  holdConnection(
    userId: string,
    provider: string,
    now: number,
    until: number,
  ): Promise<StoredConnection | undefined>
  releaseConnection(userId: string, provider: string): Promise<void>
  /** Put `next` in place of `previous` and let go. Nothing happens when it holds something else. */
  replaceSealed(userId: string, provider: string, previous: string, next: string): Promise<void>
}

interface Entry {
  connection: StoredConnection
  heldUntil: number
}

/** Connections in this process's memory: lost on a restart, and unknown to another instance. */
export function createInMemoryConnectionStore(): ConnectionStore {
  const attempts = new Map<string, ConnectionAttempt>()
  const entries = new Map<string, Entry>()
  const keyOf = (userId: string, provider: string): string => JSON.stringify([userId, provider])

  return {
    saveAttempt: (attempt) => {
      const now = Date.now()
      for (const { state, expiresAt } of attempts.values()) {
        if (expiresAt < now) attempts.delete(state)
      }
      attempts.set(attempt.state, attempt)
      return Promise.resolve()
    },
    takeAttempt: (state) => {
      const attempt = attempts.get(state)
      attempts.delete(state)
      return Promise.resolve(attempt)
    },
    saveConnection: (connection) => {
      entries.set(keyOf(connection.userId, connection.provider), { connection, heldUntil: 0 })
      return Promise.resolve()
    },
    getConnection: (userId, provider) =>
      Promise.resolve(entries.get(keyOf(userId, provider))?.connection),
    listConnections: (userId) =>
      Promise.resolve(
        [...entries.values()]
          .map(({ connection }) => connection)
          .filter((connection) => connection.userId === userId)
          .sort((a, b) => (a.provider < b.provider ? -1 : 1)),
      ),
    deleteConnection: (userId, provider, sealed) => {
      const key = keyOf(userId, provider)
      const held = entries.get(key)?.connection.sealed
      if (sealed === undefined || sealed === held) entries.delete(key)
      return Promise.resolve()
    },
    holdConnection: (userId, provider, now, until) => {
      const entry = entries.get(keyOf(userId, provider))
      if (entry === undefined || entry.heldUntil > now) return Promise.resolve(undefined)
      entry.heldUntil = until
      return Promise.resolve(entry.connection)
    },
    releaseConnection: (userId, provider) => {
      const entry = entries.get(keyOf(userId, provider))
      if (entry) entry.heldUntil = 0
      return Promise.resolve()
    },
    replaceSealed: (userId, provider, previous, next) => {
      const entry = entries.get(keyOf(userId, provider))
      if (entry?.connection.sealed === previous) {
        entry.connection = { ...entry.connection, sealed: next }
        entry.heldUntil = 0
      }
      return Promise.resolve()
    },
  }
}
