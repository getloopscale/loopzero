/**
 * Settling a durable approval without the HTTP route (#38): a chat button calls
 * {@link settleApproval}, and a cron calls {@link settleExpiredApprovals} so that an approval
 * nobody answered is settled by its `onTimeout` instead of waiting for someone to call the route.
 *
 * Both take the record from the store before they resume, so two callers never resume the same
 * approval, and both put it back when the resume fails, so the approval is still pending.
 */
import type { ApprovalDecision, ApprovalStore, StoredApproval } from './approval-types.js'

/** What the resumed turn is told about the deferred tool call. */
export interface ToolDecision {
  readonly toolUseId: string
  readonly behavior: 'allow' | 'deny'
  readonly message?: string
  /** The approval's `payload`, for a call its tool paused (#172): the tool's `ctx.resumeData`. */
  readonly resumeData?: unknown
}

/**
 * Runs the turn that answers the deferred calls, on the record's session. `turn` holds one decision
 * per call the turn deferred, `decision` among them: the SDK resumes a turn only with all of them.
 */
export type ResumeDeferredCall<T> = (
  record: StoredApproval,
  decision: ToolDecision,
  turn: readonly ToolDecision[],
) => Promise<T> | T

export type SettleOutcome<T> =
  | { readonly status: 'not_pending' }
  | {
      /** The decision is kept; other calls of the same turn still wait for theirs. */
      readonly status: 'waiting'
      readonly record: StoredApproval
      readonly decision: ApprovalDecision
      /** The approvals of the turn that have no decision yet. */
      readonly pending: readonly string[]
    }
  | {
      readonly status: 'settled'
      readonly record: StoredApproval
      readonly decision: ApprovalDecision
      readonly result: T
    }

/** The decision an expired record gets: its `onTimeout`, whatever a late caller said. */
export function decisionOnTimeout(record: StoredApproval): ApprovalDecision {
  return {
    approved: record.onTimeout === 'proceed',
    settledBy: 'timeout',
    reason: `no decision before ${new Date(record.expiresAt).toISOString()}; onTimeout: '${record.onTimeout}' was applied`,
  }
}

function toolDecision(record: StoredApproval, decision: ApprovalDecision): ToolDecision {
  return {
    toolUseId: record.toolUseId,
    behavior: decision.approved ? 'allow' : 'deny',
    ...(decision.reason !== undefined ? { message: decision.reason } : {}),
    // Only a paused call reads it: for a gated call the payload stays the approver's note.
    ...(record.suspension !== undefined && decision.approved && decision.payload !== undefined
      ? { resumeData: decision.payload }
      : {}),
  }
}

async function claim(
  store: ApprovalStore,
  approvalId: string,
): Promise<StoredApproval | undefined> {
  if (store.claim !== undefined) return store.claim(approvalId)
  const found = await store.get(approvalId)
  if (found !== undefined) await store.delete(approvalId)
  return found
}

/** A Response that is not a 2xx is a refusal; any other result is a turn. */
function acceptedByDefault(result: unknown): boolean {
  return !(result instanceof Response) || result.ok
}

/** Two records of one deferred turn: a session has one deferred turn at a time. */
function sameTurn(a: StoredApproval, b: StoredApproval): boolean {
  return a.agentName === b.agentName && a.sessionId === b.sessionId
}

/** What a record of the turn is answered with: its decision, else its `onTimeout` once expired. */
function answerOf(record: StoredApproval, now: number): ApprovalDecision | undefined {
  if (record.answer !== undefined) return record.answer
  return record.expiresAt <= now ? decisionOnTimeout(record) : undefined
}

/**
 * Takes every record of the turn, in approval id order so two callers that both saw the turn
 * complete cannot each take half of it. `undefined` when another caller holds part of it: that
 * caller resumes the turn, and what was taken here goes back.
 */
async function claimTurn(
  store: ApprovalStore,
  records: readonly StoredApproval[],
): Promise<StoredApproval[] | undefined> {
  const taken: StoredApproval[] = []
  for (const record of [...records].sort((a, b) => a.approvalId.localeCompare(b.approvalId))) {
    const claimed = await claim(store, record.approvalId)
    if (claimed === undefined) {
      for (const back of taken) await store.put(back)
      return undefined
    }
    taken.push(claimed)
  }
  return taken
}

/**
 * Answers the claimed `record` with `decision`. A turn that deferred one call resumes now. A turn
 * that deferred several keeps the decision on the record and resumes once every call of it has one,
 * with all of them, as the SDK requires. When the resume throws, every record goes back as it was
 * and this one without its new decision. When `accepted` says the result is a refusal, every record
 * of the turn goes back with no answer: the SDK refused the decisions together, any of them may be
 * the bad one, and a call that kept its answer could never be answered again (#177).
 */
async function settleClaimed<T>(
  store: ApprovalStore,
  record: StoredApproval,
  decision: ApprovalDecision,
  resume: ResumeDeferredCall<T>,
  accepted: (result: T) => boolean,
): Promise<SettleOutcome<T>> {
  const now = Date.now()
  const answered: StoredApproval = { ...record, answer: decision }
  const siblingsOf = async (): Promise<StoredApproval[]> =>
    (await store.list()).filter((r) => sameTurn(r, record) && r.approvalId !== record.approvalId)
  let turn: StoredApproval[] = [answered]
  const lone =
    record.turnToolUseIds === undefined || record.turnToolUseIds.length <= 1
      ? (await siblingsOf()).length === 0
      : false
  if (!lone) {
    // The answer is stored before the turn is read, so of two last answers at least one sees both.
    await store.put(answered)
    const siblings = await siblingsOf()
    const expected = new Set([record, ...siblings].flatMap((r) => r.turnToolUseIds ?? []))
    const found = new Set([record, ...siblings].map((r) => r.toolUseId))
    // A call of the turn whose record is missing is held by another request right now.
    const held = [...expected].some((id) => !found.has(id))
    const pending = siblings.filter((r) => answerOf(r, now) === undefined)
    if (pending.length > 0 || held) {
      return { status: 'waiting', record, decision, pending: pending.map((r) => r.approvalId) }
    }
    const taken = await claimTurn(store, [answered, ...siblings])
    if (taken === undefined) return { status: 'waiting', record, decision, pending: [] }
    turn = taken
  }
  const decisions = turn.map((r) => toolDecision(r, answerOf(r, now) ?? decisionOnTimeout(r)))
  const own = toolDecision(record, decision)
  const restore = async (): Promise<void> => {
    for (const r of turn) {
      await store.put(r.approvalId === record.approvalId ? record : r)
    }
  }
  let result: T
  try {
    result = await resume(record, own, decisions)
  } catch (err) {
    await restore()
    throw err
  }
  if (!accepted(result)) {
    for (const r of turn) await store.put(unanswered(r))
  }
  return { status: 'settled', record, decision, result }
}

function unanswered(record: StoredApproval): StoredApproval {
  const { answer: _answer, ...rest } = record
  return rest
}

/**
 * Deletes the pending approvals of `sessionId`, whose calls a new message to the session abandons:
 * the SDK leaves unanswered calls out of the history, so an answer to one could not resume
 * anything, and it would be grouped with the approvals of the next turn (#177). Resolves with the
 * ids it deleted.
 */
export async function discardSessionApprovals(
  store: ApprovalStore,
  agentName: string,
  sessionId: string,
): Promise<string[]> {
  const stale = (await store.list()).filter(
    (r) => r.agentName === agentName && r.sessionId === sessionId,
  )
  for (const r of stale) await store.delete(r.approvalId)
  return stale.map((r) => r.approvalId)
}

/**
 * Settles the pending approval `approvalId` with `decision` and resumes its session through
 * `resume`. An approval past its `expiresAt` is settled by its `onTimeout` instead. Resolves
 * `not_pending` when the id is unknown, already settled, or belongs to another agent than
 * `opts.agentName`, and `waiting` when other calls of the same turn have no decision yet.
 *
 * `accepted` tells a turn from a refusal; by default any result but a non-2xx `Response` is a turn.
 */
export async function settleApproval<T>(
  store: ApprovalStore,
  approvalId: string,
  decision: ApprovalDecision,
  resume: ResumeDeferredCall<T>,
  opts: { readonly agentName?: string; readonly accepted?: (result: T) => boolean } = {},
): Promise<SettleOutcome<T>> {
  if (opts.agentName !== undefined) {
    const found = await store.get(approvalId)
    if (found?.agentName !== opts.agentName) return { status: 'not_pending' }
  }
  const record = await claim(store, approvalId)
  if (record === undefined) return { status: 'not_pending' }
  if (record.answer !== undefined) {
    // Already answered, waiting for the rest of its turn: a second answer does not replace it.
    await store.put(record)
    return { status: 'not_pending' }
  }
  const applied = record.expiresAt <= Date.now() ? decisionOnTimeout(record) : decision
  return settleClaimed(store, record, applied, resume, opts.accepted ?? acceptedByDefault)
}

/**
 * Settles every approval whose `expiresAt` has passed by its `onTimeout`, resuming each session
 * through `resume`. Call it from a cron. Resolves with the number settled; a resume that fails puts
 * its record back for the next sweep and rejects after the others were tried. A record already
 * answered keeps its answer.
 */
export async function settleExpiredApprovals(
  store: ApprovalStore,
  resume: ResumeDeferredCall<unknown>,
  opts: { readonly now?: number; readonly limit?: number } = {},
): Promise<number> {
  const now = opts.now ?? Date.now()
  const limit = opts.limit ?? 100
  const claimed =
    store.claimExpired !== undefined
      ? await store.claimExpired(now, limit)
      : await claimExpiredOneByOne(store, now, limit)
  const results = await Promise.allSettled(
    claimed.map((record) =>
      settleClaimed(
        store,
        record,
        record.answer ?? decisionOnTimeout(record),
        resume,
        acceptedByDefault,
      ),
    ),
  )
  const reasons: unknown[] = []
  for (const r of results) if (r.status === 'rejected') reasons.push(r.reason)
  if (reasons.length === 1) throw reasons[0]
  if (reasons.length > 1) {
    throw new AggregateError(
      reasons,
      `${String(reasons.length)} of ${String(claimed.length)} expired approvals could not be resumed; they stay pending`,
    )
  }
  return claimed.length
}

async function claimExpiredOneByOne(
  store: ApprovalStore,
  now: number,
  limit: number,
): Promise<StoredApproval[]> {
  const expired = (await store.list()).filter((r) => r.expiresAt <= now).slice(0, limit)
  const claimed = await Promise.all(expired.map((r) => claim(store, r.approvalId)))
  return claimed.filter((r): r is StoredApproval => r !== undefined)
}
