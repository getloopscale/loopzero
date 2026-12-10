import { type StreamEvent, turnEventStream } from 'loopzero-agents/bridge'

import type { TurnRunner } from '../control-plane/turn.js'
import { formatUsageLine } from '../usage/turn-usage.js'

/**
 * The codes a failed WebChat turn reaches the browser with, from the model provider's error. The
 * browser gets only the code: the framework masks the text, which can name a host or a path, and the
 * page turns the code into what the owner can fix (getloopscale/loopzero#48).
 */
export const PROVIDER_ERROR_CODES = {
  auth_failed: 'provider_auth_failed',
  quota_exceeded: 'provider_quota_exceeded',
  rate_limit: 'provider_rate_limited',
  model_unavailable: 'provider_model_unavailable',
  context_too_long: 'provider_context_too_long',
} as const

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[keyof typeof PROVIDER_ERROR_CODES]

/**
 * The SDK words a provider failure `<provider> API error: <code> (HTTP <status>)`, with `<code>` one
 * of its `ErrorCode` values; a failed turn that streamed nothing carries the same text after
 * `the turn failed: `.
 */
const PROVIDER_FAILURE = /\bAPI error: ([a-z_]+) \(HTTP \d{3}\)/

/**
 * With `LOOPCLAW_MODEL_FALLBACK` set, a turn whose every model failed carries the SDK's
 * `ModelFallbackExhaustedError` text instead: `Every model failed before producing output:
 * <model> (<code>), ...`, primary model first. The primary model's failure is the one the owner fixes.
 */
const FALLBACK_EXHAUSTED = /\bEvery model failed before producing output: \S+ \(([a-z_]+)\)/

/** The code a turn's error event leaves with: a known provider failure is named, anything else kept. */
export function classifyTurnError(event: StreamEvent): StreamEvent {
  if (event.type !== 'error' || typeof event.message !== 'string') return event
  const sdkCode = (PROVIDER_FAILURE.exec(event.message) ?? FALLBACK_EXHAUSTED.exec(event.message))?.[1]
  if (sdkCode === undefined || !(sdkCode in PROVIDER_ERROR_CODES)) return event
  return { ...event, code: PROVIDER_ERROR_CODES[sdkCode as keyof typeof PROVIDER_ERROR_CODES] }
}

/**
 * `events` with each error classified. A plain iterator rather than an async generator: a generator
 * queues `return()` behind a pending `next()`, and the stream's `return()` must stop a silent turn at
 * once (`turnEventStream`).
 */
function classified(events: AsyncIterable<StreamEvent>): AsyncIterable<StreamEvent> {
  return {
    [Symbol.asyncIterator]() {
      const inner = events[Symbol.asyncIterator]()
      return {
        next: async () => {
          const step = await inner.next()
          return step.done === true ? step : { done: false, value: classifyTurnError(step.value) }
        },
        return: async (value?: unknown) =>
          inner.return === undefined ? { done: true, value } : inner.return(value),
        throw: async (error?: unknown) => {
          if (inner.throw === undefined) throw error
          return inner.throw(error)
        },
      } as AsyncIterator<StreamEvent>
    },
  }
}

/**
 * The `createRun` `generateAgentRoutes` calls: the chat's turn runner (`turnFor`, one session agent
 * per chat id) as the framework's `turnEventStream`, whose `done` carries the turn's usage and whose
 * failed turn ends with one error (FR-006), coded when the provider named the failure. Each run's turn
 * is cancelled when `signal` aborts; a finished turn's usage line goes to `write`.
 */
export function createWebchatRun(
  turnFor: (chatId: string) => TurnRunner,
  signal: AbortSignal,
  write: (line: string) => void = () => undefined,
): (message: string, sessionId: string) => AsyncIterable<StreamEvent> {
  return (message, chatId) =>
    classified(
      turnEventStream(turnFor(chatId), message, {
        signal,
        onUsage: (usage) => write(formatUsageLine('webchat', usage)),
      }),
    )
}
