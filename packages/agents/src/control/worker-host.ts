/**
 * The worker's side of worker turn dispatch (OC-134, OC-83): a paired device connects to the
 * gateway's control socket with its own credential, says which models it serves, and runs each turn
 * the gateway sends with its own model configuration, streaming the SDK messages of the run back.
 *
 * The model, its endpoint and its key are the worker's: the gateway's frames carry none of them.
 * When the connection ends mid-turn, the turn is stopped, as is one past its deadline or one the
 * gateway cancels. `ws` is an optional peer, loaded when this is called.
 */
import { createRequire } from 'node:module'

import type { WebSocket as WsSocket } from 'ws'

import type { SdkMessage } from '../bridge/event-translator.js'
import type { AgentTurnMessage } from '../bridge/run-agent-turn.js'
import type { SdkSendOptions } from '../bridge/sdk-adapter.js'

import { WorkerHostError } from './worker-errors.js'
import {
  parseWorkerDownFrame,
  WORKER_PROTOCOL_VERSION,
  type WorkerReportedFailure,
  type WorkerTurnRequest,
  type WorkerTurnResult,
  type WorkerUpFrame,
} from './worker-frames.js'

/** Runs one turn the gateway sent; `emit` streams each SDK message, `signal` stops the run. */
export type WorkerTurnRunner = (
  request: WorkerTurnRequest,
  context: { readonly emit: (message: SdkMessage) => void; readonly signal: AbortSignal },
) => Promise<WorkerTurnResult>

export interface WorkerHostOptions {
  /** The gateway's control socket, `ws(s)://host/control`. */
  readonly url: string
  /** The `Authorization` header value: `Bearer <device credential>`. */
  readonly authorization: string
  /** The models this worker serves; the first is its default. At least one. */
  readonly models: readonly string[]
  /** How many turns it runs at once. Default 1. */
  readonly capacity?: number
  readonly runTurn: WorkerTurnRunner
  /** The largest frame the gateway accepts; a larger event fails the turn. Default 65_536. */
  readonly maxFrameBytes?: number
  /** How long to wait for the gateway's answer to the hello. Default 10_000 ms. */
  readonly helloTimeoutMs?: number
  readonly log?: (line: string) => void
}

/** How a worker's connection ended: closed here, revoked by the owner, or dropped. */
export type WorkerHostEnd = 'closed' | 'revoked' | 'disconnected'

export interface WorkerHost {
  /** The device name the gateway knows this worker by. */
  readonly device: string
  /** Settles once the connection ends, with why. */
  readonly ended: Promise<WorkerHostEnd>
  /** The turns running now. */
  running(): number
  /** Stop the running turns and close the connection. */
  close(): Promise<void>
}

const DEFAULT_MAX_FRAME = 65_536
const POLICY_VIOLATION = 1008

function loadWs(): typeof WsSocket {
  try {
    return createRequire(import.meta.url)('ws') as typeof WsSocket
  } catch {
    throw new WorkerHostError(
      'bad_options',
      'connectWorkerHost needs the optional peer dependency "ws": install it with your package manager',
    )
  }
}

function textOfRaw(data: Buffer | ArrayBuffer | Buffer[]): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8')
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function open(url: URL, authorization: string): Promise<WsSocket> {
  const Ws = loadWs()
  const address = `${url.protocol}//${url.host}${url.pathname}`
  return new Promise<WsSocket>((resolve, reject) => {
    const socket = new Ws(url.href, { headers: { authorization } })
    socket.once('open', () => {
      resolve(socket)
    })
    socket.once('unexpected-response', (_request, response) => {
      response.resume()
      socket.terminate()
      const status = response.statusCode ?? 0
      reject(
        status === 401
          ? new WorkerHostError(
              'unauthorized',
              `the gateway at ${address} refused this device (HTTP 401): it is not approved yet, or it was revoked`,
            )
          : new WorkerHostError(
              'unreachable',
              `the gateway at ${address} refused the connection: HTTP ${String(status)}`,
            ),
      )
    })
    socket.once('error', () => {
      // The raw error can echo request details: report the address only.
      reject(new WorkerHostError('unreachable', `could not connect to the gateway at ${address}`))
    })
  })
}

export async function connectWorkerHost(options: WorkerHostOptions): Promise<WorkerHost> {
  let url: URL
  try {
    url = new URL(options.url)
  } catch {
    throw new WorkerHostError('bad_options', 'the gateway address must start with ws:// or wss://')
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:')
    throw new WorkerHostError('bad_options', 'the gateway address must start with ws:// or wss://')
  if (options.models.length === 0 || options.models.some((model) => model.trim() === ''))
    throw new WorkerHostError(
      'bad_options',
      'a worker serves at least one model, named by a non-empty id',
    )
  const capacity = options.capacity ?? 1
  if (!Number.isInteger(capacity) || capacity < 1)
    throw new WorkerHostError(
      'bad_options',
      `capacity must be a positive integer, not ${String(capacity)}`,
    )
  const maxFrame = options.maxFrameBytes ?? DEFAULT_MAX_FRAME
  const log = options.log ?? ((): void => undefined)

  const ws = await open(url, options.authorization)
  const turns = new Map<string, AbortController>()
  let closing = false
  let revoked = false

  const send = (frame: WorkerUpFrame): boolean => {
    const text = JSON.stringify(frame)
    if (Buffer.byteLength(text) > maxFrame) return false
    if (ws.readyState === ws.OPEN) ws.send(text)
    return true
  }
  const fail = (turn: string, code: WorkerReportedFailure, reason: string): void => {
    send({ type: 'worker_failed', turn, code, reason })
  }

  async function run(frame: WorkerTurnRequest & { readonly turn: string }): Promise<void> {
    const { turn } = frame
    if (frame.model !== undefined && !options.models.includes(frame.model)) {
      fail(
        turn,
        'model_unavailable',
        `this worker serves ${options.models.join(', ')}, not ${frame.model}`,
      )
      return
    }
    if (turns.size >= capacity) {
      fail(
        turn,
        'worker_busy',
        `this worker already runs ${String(turns.size)} of ${String(capacity)} turns`,
      )
      return
    }
    const controller = new AbortController()
    turns.set(turn, controller)
    const deadline = setTimeout(() => {
      controller.abort(new Error(`the turn passed its ${String(frame.timeoutMs)} ms deadline`))
    }, frame.timeoutMs)
    const frames = { oversized: false }
    const emit = (message: SdkMessage): void => {
      if (controller.signal.aborted) return
      if (!send({ type: 'worker_event', turn, message })) {
        frames.oversized = true
        controller.abort(
          new Error(
            `a ${message.type} message is larger than the gateway's ${String(maxFrame)}-byte frame limit`,
          ),
        )
      }
    }
    try {
      const { turn: _turn, type: _type, ...request } = frame as typeof frame & { type?: string }
      const result = await options.runTurn(request, { emit, signal: controller.signal })
      if (frames.oversized) {
        fail(turn, 'frame_too_large', describeError(controller.signal.reason))
      } else if (!send({ type: 'worker_done', turn, result })) {
        fail(
          turn,
          'frame_too_large',
          `the final result is larger than the gateway's ${String(maxFrame)}-byte frame limit`,
        )
      }
    } catch (error) {
      if (frames.oversized) fail(turn, 'frame_too_large', describeError(controller.signal.reason))
      else fail(turn, 'turn_failed', describeError(error))
      log(`worker turn ${turn} of session ${frame.session} failed: ${describeError(error)}`)
    } finally {
      clearTimeout(deadline)
      turns.delete(turn)
    }
  }

  const ended = new Promise<WorkerHostEnd>((resolve) => {
    ws.on('close', (code, reason) => {
      revoked = code === POLICY_VIOLATION && reason.toString() === 'revoked'
      // The gateway is gone: a turn it can no longer receive is stopped.
      for (const controller of turns.values())
        controller.abort(new Error('the gateway connection ended'))
      if (closing) resolve('closed')
      else resolve(revoked ? 'revoked' : 'disconnected')
    })
  })
  ws.on('error', (error) => {
    log(`worker connection error: ${error.message}`)
  })

  const device = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate()
      reject(
        new WorkerHostError(
          'refused',
          `the gateway did not answer the worker hello in ${String(options.helloTimeoutMs ?? 10_000)} ms`,
        ),
      )
    }, options.helloTimeoutMs ?? 10_000)
    const onClose = (): void => {
      clearTimeout(timer)
      reject(
        new WorkerHostError(
          revoked ? 'unauthorized' : 'refused',
          'the gateway closed the connection before accepting the worker',
        ),
      )
    }
    ws.once('close', onClose)
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      let parsed: unknown
      try {
        parsed = JSON.parse(textOfRaw(data))
      } catch {
        log('worker: the gateway sent a frame that is not JSON')
        return
      }
      const frame = parseWorkerDownFrame(parsed)
      if (frame === undefined) {
        const type = (parsed as { type?: unknown } | null)?.type
        // The control socket's own error frames (`forbidden`, `bad_frame`) answer a frame it refused.
        log(
          `worker: the gateway sent an unexpected frame (${typeof type === 'string' ? type : 'no type'})`,
        )
        return
      }
      if (frame.type === 'worker_ready') {
        clearTimeout(timer)
        ws.off('close', onClose)
        resolve(frame.device)
      } else if (frame.type === 'worker_refused') {
        clearTimeout(timer)
        ws.off('close', onClose)
        ws.close()
        reject(
          new WorkerHostError(
            'refused',
            `the gateway refused the worker (${frame.code}): ${frame.reason}`,
          ),
        )
      } else if (frame.type === 'worker_cancel') {
        turns.get(frame.turn)?.abort(new Error('the gateway cancelled the turn'))
      } else {
        void run(frame)
      }
    })
    send({
      type: 'worker_hello',
      protocol: WORKER_PROTOCOL_VERSION,
      models: options.models,
      capacity,
    })
  })

  return {
    device,
    ended,
    running: () => turns.size,
    close: async () => {
      closing = true
      for (const controller of turns.values()) controller.abort(new Error('the worker is closing'))
      if (ws.readyState !== ws.CLOSED) {
        ws.close()
      }
      await ended
    },
  }
}

/** What a session runner needs of an agent: an SDK agent satisfies it. */
export interface WorkerSessionAgent {
  send(
    message: AgentTurnMessage,
    options?: SdkSendOptions,
  ): Promise<{
    stream(): AsyncIterable<{ readonly type: string }>
    wait(): Promise<{
      readonly status?: string
      readonly result?: string
      readonly error?: { readonly message?: string; readonly code?: string }
      readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
      // eslint-disable-next-line sonarjs/no-redundant-optional
      readonly cost?: { readonly amountUsd?: number | undefined }
    }>
    cancel?(): unknown
  }>
  dispose?(): Promise<void>
}

export interface SessionTurnRunnerOptions {
  /** Opens the agent of a session the first time a turn names it; it keeps that conversation. */
  readonly open: (session: string) => Promise<WorkerSessionAgent>
  /** At most this many session agents stay open; the least recently used is disposed. Default 16. */
  readonly maxSessions?: number
  /** Where a session agent that failed to dispose on eviction is reported. Default: stderr. */
  readonly report?: (line: string) => void
}

export interface SessionTurnRunner {
  readonly runTurn: WorkerTurnRunner
  /** Dispose every open session agent. */
  dispose(): Promise<void>
}

const STATUSES: ReadonlySet<string> = new Set(['finished', 'cancelled', 'error'])

/**
 * A {@link WorkerTurnRunner} over one agent per gateway session, so a conversation continues on the
 * worker across turns. `tools` becomes the send's `activeTools` and `model` its model.
 */
export function createSessionTurnRunner(options: SessionTurnRunnerOptions): SessionTurnRunner {
  const max = options.maxSessions ?? 16
  const report =
    options.report ??
    ((line: string): void => {
      process.stderr.write(`${line}\n`)
    })
  const agents = new Map<string, Promise<WorkerSessionAgent>>()
  const dispose = async (agent: Promise<WorkerSessionAgent>): Promise<void> => {
    await (await agent).dispose?.()
  }
  const agentOf = (session: string): Promise<WorkerSessionAgent> => {
    let agent = agents.get(session)
    if (agent === undefined) {
      agent = options.open(session)
      // A failed opening is not kept: the next turn of the session tries again.
      agent.catch(() => agents.delete(session))
    } else {
      agents.delete(session)
    }
    agents.set(session, agent)
    while (agents.size > max) {
      const [oldest, opened] = agents.entries().next().value!
      agents.delete(oldest)
      dispose(opened).catch((error: unknown) => {
        report(`worker: the agent of session ${oldest} failed to close: ${describeError(error)}`)
      })
    }
    return agent
  }
  return {
    async runTurn(request, { emit, signal }) {
      const agent = await agentOf(request.session)
      const run = await agent.send(request.message, {
        signal,
        ...(request.model === undefined ? {} : { model: request.model }),
        ...(request.tools === undefined ? {} : { activeTools: [...request.tools] }),
      })
      const onAbort = (): void => {
        Promise.resolve(run.cancel?.()).catch((error: unknown) => {
          report(
            `worker: cancelling the run of session ${request.session} failed: ${describeError(error)}`,
          )
        })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        for await (const message of run.stream()) emit(message as SdkMessage)
        const waited = await run.wait()
        const status = signal.aborted ? 'cancelled' : (waited.status ?? 'error')
        const amountUsd = waited.cost?.amountUsd
        return {
          status: (STATUSES.has(status) ? status : 'error') as WorkerTurnResult['status'],
          ...(waited.result === undefined ? {} : { result: waited.result }),
          ...(waited.usage === undefined ? {} : { usage: waited.usage }),
          ...(amountUsd === undefined ? {} : { cost: { amountUsd } }),
          ...(waited.error === undefined ? {} : { error: waited.error }),
        }
      } finally {
        signal.removeEventListener('abort', onAbort)
      }
    },
    async dispose() {
      const open = [...agents.values()]
      agents.clear()
      const results = await Promise.allSettled(open.map(dispose))
      const failed = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      )
      if (failed !== undefined) throw failed.reason
    },
  }
}
