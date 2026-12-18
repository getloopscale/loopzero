/** What a gate is about, for example `{ kind: 'video', id: 'v1' }`. Kept as JSON. */
export interface GateSubject {
  readonly kind: string
  readonly id: string
  readonly [field: string]: unknown
}

/** Who decided: the gate's automatic outcome, a bot of the cast, or the owner with this id. */
export type DecidedBy<Handle extends string = string> = 'auto' | `bot:${Handle}` | `owner:${string}`

/** A gate request that went to the owner. `id` is what `answer` takes. */
export interface OwnerRequest {
  readonly id: string
  readonly gate: string
  readonly scope: string
  readonly subject: GateSubject
  readonly context?: unknown
  readonly question: string
  /** The `via` of the owner policy, as declared. */
  readonly via?: readonly string[]
  /** Milliseconds since the epoch. */
  readonly requestedAt: number
}

export interface RecordedDecision {
  readonly outcome: unknown
  readonly by: DecidedBy
  readonly reason?: string
  /** Milliseconds since the epoch. */
  readonly decidedAt: number
}

/** One gate request and, once there is one, its decision. Pending while `decision` is absent. */
export interface GateRecord extends OwnerRequest {
  readonly decision?: RecordedDecision
}

/** Where gate requests and the decisions on them are kept. Each method takes effect whole or not at all. */
export interface TeamStore {
  insert(record: GateRecord): Promise<void>
  /**
   * Insert the record unless one with its id exists, and return the stored one: this record, or the
   * one already there. Concurrent callers with the same id all get the same record.
   */
  insertIfAbsent(record: GateRecord): Promise<GateRecord>
  get(id: string): Promise<GateRecord | undefined>
  /** Record the decision of a pending request. `false` when it is not pending, or not there. */
  settle(id: string, decision: RecordedDecision): Promise<boolean>
  /** Every request of the scope, pending or decided, the oldest first: who decided what, when and why. */
  list(scope: string): Promise<GateRecord[]>
}

/** Gate records in this process's memory: lost on a restart, and unknown to another instance. */
export function createInMemoryTeamStore(): TeamStore {
  const records = new Map<string, GateRecord>()
  return {
    insert: (record) => {
      records.set(record.id, structuredClone(record))
      return Promise.resolve()
    },
    insertIfAbsent: (record) => {
      const existing = records.get(record.id)
      if (existing !== undefined) return Promise.resolve(structuredClone(existing))
      records.set(record.id, structuredClone(record))
      return Promise.resolve(structuredClone(record))
    },
    get: (id) => Promise.resolve(structuredClone(records.get(id))),
    settle: (id, decision) => {
      const record = records.get(id)
      const pending = record !== undefined && record.decision === undefined
      if (pending) records.set(id, { ...record, decision: structuredClone(decision) })
      return Promise.resolve(pending)
    },
    list: (scope) =>
      Promise.resolve(
        [...records.values()]
          .filter((record) => record.scope === scope)
          .map((record) => structuredClone(record)),
      ),
  }
}
