/**
 * An agent whose turns run on a paired worker (OC-134): `send` dispatches the turn through a
 * {@link WorkerHub} and returns a run whose `stream()` yields the worker's SDK messages as they
 * arrive and whose `wait()` reports how the worker's run ended. It has the shape a turn runner
 * (`runAgentTurn`, a chat reply handler) already reads, so a gateway routes an agent's turns to a
 * worker by handing out this agent in place of a local one.
 *
 * A turn the hub refuses (worker offline, revoked, busy, model not served) rejects `send` with
 * `WorkerTurnError`. A turn that fails once started ends its stream and `wait()` resolves
 * `status: 'error'` (or `cancelled`) with `error.code` set to the failure code; `failure()` returns
 * the typed error itself.
 */
import type { SDKUserMessage } from 'loopzero-sdk'

import type { SdkMessage } from '../bridge/event-translator.js'

import { WorkerTurnError } from './worker-errors.js'
import type { WorkerHub } from './worker-hub.js'

/** Ten minutes: a worker turn may run a local model on modest hardware. */
export const DEFAULT_WORKER_TURN_TIMEOUT_MS = 600_000

export interface WorkerTurnAgentOptions {
  readonly hub: Pick<WorkerHub, 'dispatch'>
  /** The worker's device name. */
  readonly worker: string
  /** The gateway's session key, under which the worker keeps the conversation. */
  readonly session: string
  /** A model id the worker serves; absent means the worker's default. */
  readonly model?: string
  /** The only tools the worker's turn may call; absent means its whole toolset. */
  readonly tools?: readonly string[]
  readonly timeoutMs?: number
}

/** How a worker run ended, in the shape an SDK run's `wait()` has. */
export interface WorkerRunOutcome {
  readonly status: 'finished' | 'cancelled' | 'error'
  readonly result?: string
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
  readonly cost?: { readonly amountUsd?: number }
  readonly error?: { readonly code?: string; readonly message?: string }
}

export interface WorkerTurnRun {
  stream(): AsyncIterable<SdkMessage>
  wait(): Promise<WorkerRunOutcome>
  cancel(): Promise<void>
  /** The typed failure of a turn that did not finish, once `wait()` settled; otherwise undefined. */
  failure(): WorkerTurnError | undefined
}

export interface WorkerTurnSendOptions {
  readonly signal?: AbortSignal
  /** Only a new turn (`followup`, or absent) can go to a worker; steering a running one cannot. */
  readonly queueMode?: string
}

export interface WorkerTurnAgent {
  send(message: string | SDKUserMessage, options?: WorkerTurnSendOptions): Promise<WorkerTurnRun>
  /** Cancels the turns still running; the worker keeps its own session. */
  dispose(): Promise<void>
}

/** The text of a user message, or a refusal for images, which a worker turn does not carry. */
function textOf(message: string | SDKUserMessage, worker: string): string {
  if (typeof message === 'string') return message
  if (message.images !== undefined && message.images.length > 0) {
    throw new WorkerTurnError(
      'unsupported_send',
      `worker ${worker}: a worker turn carries text only, and the message has ${String(message.images.length)} image(s)`,
    )
  }
  return message.text
}

export function createWorkerTurnAgent(options: WorkerTurnAgentOptions): WorkerTurnAgent {
  const running = new Set<WorkerTurnRun>()
  const timeoutMs = options.timeoutMs ?? DEFAULT_WORKER_TURN_TIMEOUT_MS
  /** Starts one turn; a refusal throws, and `send` turns that into its rejection. */
  const start = (
    message: string | SDKUserMessage,
    sendOptions: WorkerTurnSendOptions,
  ): WorkerTurnRun => {
    if (sendOptions.queueMode !== undefined && sendOptions.queueMode !== 'followup') {
      throw new WorkerTurnError(
        'unsupported_send',
        `worker ${options.worker}: queue mode ${sendOptions.queueMode} cannot reach a turn running on a worker`,
      )
    }
    const text = textOf(message, options.worker)
    const queue: SdkMessage[] = []
    let ended = false
    let wake: (() => void) | undefined
    const notify = (): void => {
      const resume = wake
      wake = undefined
      resume?.()
    }
    // A refused turn (offline, revoked, busy, model not served) throws here, rejecting `send`.
    const handle = options.hub.dispatch(
      options.worker,
      {
        session: options.session,
        message: text,
        timeoutMs,
        ...(options.model === undefined ? {} : { model: options.model }),
        ...(options.tools === undefined ? {} : { tools: options.tools }),
      },
      {
        onMessage: (sdkMessage) => {
          queue.push(sdkMessage)
          notify()
        },
        ...(sendOptions.signal === undefined ? {} : { signal: sendOptions.signal }),
      },
    )
    let failure: WorkerTurnError | undefined
    const outcome: Promise<WorkerRunOutcome> = handle.result.then(
      (result): WorkerRunOutcome => result,
      (error: unknown) => {
        if (!(error instanceof WorkerTurnError)) throw error
        failure = error
        return {
          status: error.failureCode === 'cancelled' ? 'cancelled' : 'error',
          error: { code: error.failureCode, message: error.message },
        } satisfies WorkerRunOutcome
      },
    )
    const run: WorkerTurnRun = {
      async *stream() {
        for (;;) {
          const next = queue.shift()
          if (next !== undefined) {
            yield next
            continue
          }
          if (ended) return
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
      },
      wait: () => outcome,
      cancel: async () => {
        handle.cancel()
        await outcome
      },
      failure: () => failure,
    }
    running.add(run)
    const end = (): void => {
      ended = true
      running.delete(run)
      notify()
    }
    // `wait()` hands a failure that is not a worker's to its caller; here the stream only ends.
    void outcome.then(end, end)
    return run
  }
  return {
    send(message, sendOptions = {}) {
      try {
        return Promise.resolve(start(message, sendOptions))
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
    },
    async dispose() {
      await Promise.all([...running].map((run) => run.cancel()))
    },
  }
}
