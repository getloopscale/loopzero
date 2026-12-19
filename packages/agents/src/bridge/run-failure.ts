/**
 * getloopscale/loopzero#102: the one place a failed RUN becomes an error event or a typed error.
 *
 * A run reports its failure in two places. The stream ends with a `status: "ERROR"` (or `"EXPIRED"`)
 * message whose public type carries text alone, and often not even that. `wait()` resolves the SDK's
 * `RunErrorDetail`: `{ message, code?, cause? }`, where `cause` is the typed `LoopZeroAgentError` the
 * loop threw (loopzero#474). Every layer used to read only the first and fill the gap with a fixed
 * text ("Agent error", "run error") and `retryable: false`, so a rate limit and a bad prompt reached
 * the app as the same sentence. Building the event here, from both, keeps the message, the code, the
 * retry verdict and the original error together.
 *
 * @internal
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import { classifyTurnFailure } from '../errors/turn-failure.js'

import type { AgentStreamEvent, ErrorEvent } from './agent-stream-events.js'

/** The code of a run failure that named no code of its own. */
const RUN_FAILURE_CODE = 'AGENT_ERROR'

/** What a run reports about its failure: the SDK's `RunErrorDetail`, read untrusted. */
export interface RunFailureDetail {
  readonly message?: unknown
  readonly code?: unknown
  readonly cause?: unknown
}

/** The run status of each event this module built, so a later outcome can fill what it lacked. */
const statusOf = new WeakMap<object, { readonly status: string; readonly bare: boolean }>()

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/** An HTTP status: the provider metadata's, or a `status`/`statusCode` on the value itself. */
function httpStatusOf(value: unknown): number | undefined {
  for (const candidate of [
    field(field(value, 'metadata'), 'statusCode'),
    field(value, 'statusCode'),
    field(value, 'status'),
  ]) {
    if (typeof candidate === 'number' && Number.isInteger(candidate)) return candidate
  }
  return undefined
}

/** The text used only when nothing anywhere says why the run failed; it names the status. */
export function runStatusFallback(status: string): string {
  return `the run ended with status ${status} and reported no message`
}

/**
 * The error event for a run that ended with `status`, from what it reported.
 *
 * The message is the first non-blank one of `detail.message` and the cause's own message; only when
 * both are blank does it fall back to {@link runStatusFallback}. The code is `detail.code`, else the
 * cause's code, else {@link RUN_FAILURE_CODE}. `retryable` is the verdict `classifyTurnFailure`
 * reaches over the detail and its cause chain: a `LoopZeroAgentError` whose `isRetryable` is true, or
 * a 408, 429 or 5xx status. Nothing else makes a failure retryable, so a bare failure is not.
 *
 * `cause` is defined NON-enumerable, the way `Error` defines its own: the event is spread into UI
 * chunks, written to sockets and printed as JSON in places this module does not control, and a typed
 * provider error carries its raw response body. A reader that asks for `event.cause` gets it; a
 * serializer does not.
 */
export function runFailureEvent(status: string, detail: RunFailureDetail): ErrorEvent {
  const { cause } = detail
  const message = text(detail.message) ?? text(field(cause, 'message'))
  const statusCode = httpStatusOf(cause) ?? httpStatusOf(detail)
  const event: ErrorEvent = {
    type: 'error',
    code: text(detail.code) ?? text(field(cause, 'code')) ?? RUN_FAILURE_CODE,
    message: message ?? runStatusFallback(status),
    retryable: classifyTurnFailure(detail).transient,
    ...(statusCode === undefined ? {} : { statusCode }),
  }
  if (cause !== undefined)
    Object.defineProperty(event, 'cause', { value: cause, enumerable: false })
  statusOf.set(event, { status, bare: message === undefined })
  return event
}

/**
 * `event` completed with the run's outcome detail, or `event` itself when it was not built by
 * {@link runFailureEvent} or the outcome adds nothing.
 *
 * The event's own message wins when it had one: the stream and `wait()` report the same diagnostic.
 * A code the event already named wins too. The cause, the status code and a `true` retry verdict are
 * taken from whichever side has them.
 */
function withRunOutcome(event: ErrorEvent, detail: RunFailureDetail | undefined): ErrorEvent {
  const origin = statusOf.get(event)
  if (origin === undefined || detail === undefined) return event
  const completed = runFailureEvent(origin.status, {
    message: origin.bare ? detail.message : event.message,
    code: event.code === RUN_FAILURE_CODE ? detail.code : event.code,
    cause: detail.cause ?? event.cause,
  })
  const statusCode = completed.statusCode ?? event.statusCode
  return Object.defineProperties(
    {
      ...completed,
      retryable: completed.retryable || event.retryable,
      ...(statusCode === undefined ? {} : { statusCode }),
    },
    completed.cause === undefined ? {} : { cause: { value: completed.cause, enumerable: false } },
  )
}

/** Whether `event` is a run failure {@link withRunOutcome} can still complete. */
function isRunFailure(event: AgentStreamEvent): event is ErrorEvent {
  return event.type === 'error' && statusOf.has(event)
}

/**
 * The run's failure detail once it settled. A `wait()` that rejects instead of resolving is the
 * failure itself (an agent built with `throwOnError`), so it becomes the cause rather than a second
 * error that would replace the first.
 */
async function settledDetail(
  settle: () => Promise<{ readonly error?: RunFailureDetail }>,
): Promise<RunFailureDetail | undefined> {
  return settle().then(
    (outcome) => outcome.error,
    (rejection: unknown) => ({ cause: rejection }),
  )
}

/**
 * `events` with a run failure held until the stream ends, then completed from `settle()`.
 *
 * The SDK ends a failed run's stream with its `ERROR` status, so the failure is normally the last
 * event and `wait()` has settled by the time the stream ends. A failure followed by more events is not
 * held past the next one: it goes out as it came, because waiting for a run that is still producing
 * could wait forever.
 */
export async function* withRunFailureDetail(
  events: AsyncIterable<AgentStreamEvent>,
  settle: () => Promise<{ readonly error?: RunFailureDetail }>,
): AsyncGenerator<AgentStreamEvent> {
  let held: ErrorEvent | undefined
  for await (const event of events) {
    if (held !== undefined) {
      yield held
      held = undefined
    }
    if (isRunFailure(event)) held = event
    else yield event
  }
  if (held !== undefined) yield withRunOutcome(held, await settledDetail(settle))
}

/**
 * The terminal `RUN_FAILED` frame that closes a stream whose failure was not its last event. It
 * repeats the first failure's message, retry verdict, status code and cause, so a reader that keeps
 * only the last error still learns why the turn failed.
 */
export function closingRunFailure(first: ErrorEvent | undefined): ErrorEvent {
  const closing: ErrorEvent = {
    type: 'error',
    code: 'RUN_FAILED',
    message: `The turn ended with an error: ${first?.message ?? 'see the earlier error event'}`,
    retryable: first?.retryable ?? false,
    ...(first?.statusCode === undefined ? {} : { statusCode: first.statusCode }),
  }
  if (first?.cause !== undefined) {
    Object.defineProperty(closing, 'cause', { value: first.cause, enumerable: false })
  }
  return closing
}

/**
 * The typed error a failed run becomes where a caller throws instead of streaming: a
 * `LoopZeroAgentError` with the event's message, code and retry verdict, whose `cause` is the
 * original error when the event carried one. `classifyTurnFailure` and `isTransientError` read it
 * like any SDK error.
 */
export function runFailureError(event: ErrorEvent): LoopZeroAgentError {
  return new LoopZeroAgentError(event.message, {
    code: event.code,
    isRetryable: event.retryable,
    ...(event.cause === undefined ? {} : { cause: event.cause }),
  })
}
