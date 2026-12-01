/**
 * The worker turn protocol: the frames a paired worker device and the gateway exchange on the
 * device's own authenticated control socket, so that a whole agent turn runs on the worker with the
 * worker's model configuration.
 *
 * No frame has a field for a provider credential or a model endpoint: the gateway names a session,
 * a message, an optional model id the worker advertised, the tools the turn may call and a deadline.
 * The worker answers with the SDK messages of its run, then one terminal frame.
 */
import type { SdkMessage } from '../bridge/event-translator.js'

/** The protocol revision a worker announces in its hello; the gateway refuses any other. */
export const WORKER_PROTOCOL_VERSION = 1

/** Why a worker turn did not finish, as both sides report it. */
export type WorkerTurnFailureCode =
  /** No worker of that name is connected. */
  | 'worker_offline'
  /** The worker is running as many turns as it said it can. */
  | 'worker_busy'
  /** The worker's connection ended while the turn ran. */
  | 'worker_disconnected'
  /** The owner revoked the worker's device: before the turn, or while it ran. */
  | 'device_revoked'
  /** The worker does not serve the requested model. */
  | 'model_unavailable'
  /** The turn ran past its deadline and was cancelled. */
  | 'timeout'
  /** The caller cancelled the turn. */
  | 'cancelled'
  /** The worker's run threw or could not start. */
  | 'turn_failed'
  /** One of the turn's frames was larger than the socket accepts. */
  | 'frame_too_large'
  /** The send asked for something a worker turn cannot carry (images, steering). */
  | 'unsupported_send'

/** What the gateway asks the worker to run. */
export interface WorkerTurnRequest {
  /** The gateway's session key; the worker keeps that conversation under it. */
  readonly session: string
  /** The user's new message, as text. */
  readonly message: string
  /** A model id the worker advertised; absent means the worker's own default model. */
  readonly model?: string
  /** The only tools the turn may call; absent means the worker's whole toolset, empty means none. */
  readonly tools?: readonly string[]
  /** The deadline of the turn, in milliseconds; the worker stops the run when it passes. */
  readonly timeoutMs: number
}

/** How the worker's run ended, as its `wait()` reported it. */
export interface WorkerTurnResult {
  readonly status: 'finished' | 'cancelled' | 'error'
  readonly result?: string
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
  readonly cost?: { readonly amountUsd?: number }
  readonly error?: { readonly code?: string; readonly message?: string }
}

/** The failures a worker reports for one turn. */
export type WorkerReportedFailure = Extract<
  WorkerTurnFailureCode,
  'model_unavailable' | 'turn_failed' | 'worker_busy' | 'frame_too_large'
>

/** Frames a worker sends the gateway. */
export type WorkerUpFrame =
  | {
      readonly type: 'worker_hello'
      readonly protocol: number
      /** The model ids this worker serves; the first is its default. */
      readonly models: readonly string[]
      /** How many turns it runs at once. */
      readonly capacity: number
    }
  | { readonly type: 'worker_event'; readonly turn: string; readonly message: SdkMessage }
  | { readonly type: 'worker_done'; readonly turn: string; readonly result: WorkerTurnResult }
  | {
      readonly type: 'worker_failed'
      readonly turn: string
      readonly code: WorkerReportedFailure
      readonly reason: string
    }

/** Frames the gateway sends a worker. */
export type WorkerDownFrame =
  | { readonly type: 'worker_ready'; readonly device: string }
  | {
      readonly type: 'worker_refused'
      readonly code: 'protocol_mismatch' | 'name_in_use'
      readonly reason: string
    }
  | ({ readonly type: 'worker_turn'; readonly turn: string } & WorkerTurnRequest)
  | { readonly type: 'worker_cancel'; readonly turn: string }

const REPORTED_FAILURES: ReadonlySet<string> = new Set([
  'model_unavailable',
  'turn_failed',
  'worker_busy',
  'frame_too_large',
])
const RESULT_STATUSES: ReadonlySet<string> = new Set(['finished', 'cancelled', 'error'])

type Fields = Readonly<Record<string, unknown>>

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function isTextList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isText)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** True for a frame type of this protocol, so a socket can route it before parsing. */
export function isWorkerFrameType(type: unknown): boolean {
  return typeof type === 'string' && type.startsWith('worker_')
}

function parseResult(value: unknown): WorkerTurnResult | undefined {
  if (!isFields(value) || typeof value.status !== 'string' || !RESULT_STATUSES.has(value.status))
    return undefined
  const { result, usage, cost, error } = value
  if (result !== undefined && typeof result !== 'string') return undefined
  if (usage !== undefined && !isFields(usage)) return undefined
  if (cost !== undefined && !isFields(cost)) return undefined
  if (error !== undefined && !isFields(error)) return undefined
  return value as unknown as WorkerTurnResult
}

/** One frame a worker sent, read untrusted; `undefined` when it is not a valid worker frame. */
export function parseWorkerUpFrame(value: unknown): WorkerUpFrame | undefined {
  if (!isFields(value)) return undefined
  switch (value.type) {
    case 'worker_hello':
      return typeof value.protocol === 'number' &&
        isTextList(value.models) &&
        isCount(value.capacity)
        ? {
            type: 'worker_hello',
            protocol: value.protocol,
            models: value.models,
            capacity: value.capacity,
          }
        : undefined
    case 'worker_event':
      return isText(value.turn) && isFields(value.message) && typeof value.message.type === 'string'
        ? {
            type: 'worker_event',
            turn: value.turn,
            message: value.message as unknown as SdkMessage,
          }
        : undefined
    case 'worker_done': {
      const result = parseResult(value.result)
      return isText(value.turn) && result !== undefined
        ? { type: 'worker_done', turn: value.turn, result }
        : undefined
    }
    case 'worker_failed':
      return isText(value.turn) &&
        typeof value.code === 'string' &&
        REPORTED_FAILURES.has(value.code) &&
        typeof value.reason === 'string'
        ? {
            type: 'worker_failed',
            turn: value.turn,
            code: value.code as WorkerReportedFailure,
            reason: value.reason,
          }
        : undefined
    default:
      return undefined
  }
}

/** One frame the gateway sent, read untrusted; `undefined` when it is not a valid worker frame. */
export function parseWorkerDownFrame(value: unknown): WorkerDownFrame | undefined {
  if (!isFields(value)) return undefined
  switch (value.type) {
    case 'worker_ready':
      return isText(value.device) ? { type: 'worker_ready', device: value.device } : undefined
    case 'worker_refused':
      return (value.code === 'protocol_mismatch' || value.code === 'name_in_use') &&
        typeof value.reason === 'string'
        ? { type: 'worker_refused', code: value.code, reason: value.reason }
        : undefined
    case 'worker_cancel':
      return isText(value.turn) ? { type: 'worker_cancel', turn: value.turn } : undefined
    case 'worker_turn': {
      const { turn, session, message, model, tools, timeoutMs } = value
      if (!isText(turn) || !isText(session) || !isText(message) || !isCount(timeoutMs))
        return undefined
      if (model !== undefined && !isText(model)) return undefined
      if (tools !== undefined && !(Array.isArray(tools) && tools.every(isText))) return undefined
      return {
        type: 'worker_turn',
        turn,
        session,
        message,
        timeoutMs,
        ...(model === undefined ? {} : { model }),
        ...(tools === undefined ? {} : { tools }),
      }
    }
    default:
      return undefined
  }
}
