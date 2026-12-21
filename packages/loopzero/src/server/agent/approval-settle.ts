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

/** Runs the turn that answers the deferred call, on the record's session. */
export type ResumeDeferredCall<T> = (
  record: StoredApproval,
  decision: ToolDecision,
) => Promise<T> | T

export type SettleOutcome<T> =
  | { readonly status: 'not_pending' }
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

/**
 * Resumes `record` with `decision`, putting the record back when the resume throws or when
 * `accepted` says its result is a refusal rather than a turn.
 */
async function resumeClaimed<T>(
  store: ApprovalStore,
  record: StoredApproval,
  decision: ApprovalDecision,
  resume: ResumeDeferredCall<T>,
  accepted: (result: T) => boolean,
): Promise<T> {
  let result: T
  try {
    result = await resume(record, toolDecision(record, decision))
  } catch (err) {
    await store.put(record)
    throw err
  }
  if (!accepted(result)) await store.put(record)
  return result
}

/**
 * Settles the pending approval `approvalId` with `decision` and resumes its session through
 * `resume`. An approval past its `expiresAt` is settled by its `onTimeout` instead. Resolves
 * `not_pending` when the id is unknown, already settled, or belongs to another agent than
 * `opts.agentName`.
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
  const applied = record.expiresAt <= Date.now() ? decisionOnTimeout(record) : decision
  const result = await resumeClaimed(store, record, applied, resume, opts.accepted ?? (() => true))
  return { status: 'settled', record, decision: applied, result }
}

/**
 * Settles every approval whose `expiresAt` has passed by its `onTimeout`, resuming each session
 * through `resume`. Call it from a cron. Resolves with the number settled; a resume that fails puts
 * its record back for the next sweep and rejects after the others were tried.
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
      resumeClaimed(store, record, decisionOnTimeout(record), resume, () => true),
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
