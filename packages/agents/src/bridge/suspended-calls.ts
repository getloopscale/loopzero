/**
 * A tool that pauses its own call (`ctx.suspend(payload)` in `loopzero-sdk`) ends the run `deferred`,
 * with the call in `deferredToolCalls` carrying `suspended.payload`. For the person to answer it, the
 * call needs what a gated call already gets: a record the approve route can settle, and an
 * `approval_required` event so the client knows what is being asked (getloopscale/loopzero#172).
 *
 * The record belongs to whoever serves the agent, so this module only reports the call to the hook
 * the server wired and emits the event once the hook has stored it.
 */
import type { DeferredToolCall } from 'loopzero-sdk'

import type { AgentStreamEvent } from './agent-stream-events.js'

/** A call the run left paused by its own tool, reported to {@link OnToolSuspended}. */
export interface SuspendedToolCall {
  /** The id the approve route settles; the client receives it in the `tool-approval-request`. */
  readonly approvalId: string
  /** The SDK's id for the call, which the resume answers with `toolDecisions`. */
  readonly toolUseId: string
  readonly toolName: string
  readonly input: Record<string, unknown>
  /** What the tool passed to `ctx.suspend`. */
  readonly payload: unknown
  /** The question the client shows for the call; store it so a listing shows the same text. */
  readonly question: string
  /** Every call the turn deferred, this one included: the turn resumes with a decision for each. */
  readonly turnToolUseIds: readonly string[]
}

/** How long the recorded call waits for an answer, as the server decided when it stored it. */
export interface RecordedSuspension {
  readonly timeoutMs: number
}

/**
 * Stores a suspended call so the approve route can resume it. A rejection fails the turn: the
 * session keeps a call nobody could answer, and the client has to learn that.
 */
export type OnToolSuspended = (call: SuspendedToolCall) => Promise<RecordedSuspension>

/** The run result fields this module reads; every other field is ignored. */
export interface SuspendableRunResult {
  readonly deferredToolCalls?: readonly DeferredToolCall[]
}

/**
 * Records each suspended call of `result` through `onSuspended` and yields its `approval_required`
 * event. Returns `false` after yielding one `error` event when a call could not be recorded, which
 * ends the turn. Without a hook the run ends as before: the caller that runs the SDK itself answers
 * the call with `toolDecisions`.
 */
export async function* recordSuspendedCalls(
  result: SuspendableRunResult,
  onSuspended: OnToolSuspended | undefined,
): AsyncGenerator<AgentStreamEvent, boolean> {
  if (onSuspended === undefined) return true
  const turnToolUseIds = (result.deferredToolCalls ?? []).map((c) => c.toolUseId)
  for (const call of result.deferredToolCalls ?? []) {
    if (call.suspended === undefined) continue
    const approvalId = crypto.randomUUID()
    const question = `The tool '${call.toolName}' paused and is waiting for an answer.`
    let recorded: RecordedSuspension
    try {
      recorded = await onSuspended({
        approvalId,
        toolUseId: call.toolUseId,
        toolName: call.toolName,
        input: call.input,
        payload: call.suspended.payload,
        question,
        turnToolUseIds,
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      yield {
        type: 'error',
        code: 'SUSPENSION_NOT_RECORDED',
        message: `The tool '${call.toolName}' paused its call, but the pause could not be recorded: ${reason}`,
        retryable: false,
      }
      return false
    }
    yield {
      type: 'approval_required',
      callId: approvalId,
      toolName: call.toolName,
      question,
      input: call.input,
      callbackUrl: `approve/${approvalId}`,
      timeoutMs: recorded.timeoutMs,
      suspendedPayload: call.suspended.payload,
    }
  }
  return true
}
