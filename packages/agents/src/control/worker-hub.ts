/**
 * The gateway's side of worker turn dispatch (OC-134, OC-83): the paired worker devices connected
 * on their control sockets, and a turn sent to one of them by name. The worker runs the whole agent
 * turn with its own model configuration and streams the SDK messages of its run back.
 *
 * The hub holds no socket. `attachControlSocket` hands it each approved device's socket through
 * `link`, so a worker is reachable only over the connection its device credential opened, and a
 * revoked device's socket, closed by the control socket, fails the turns it was running.
 */

import type { SdkMessage } from '../bridge/event-translator.js'

import { WorkerTurnError } from './worker-errors.js'
import {
  WORKER_PROTOCOL_VERSION,
  type WorkerDownFrame,
  type WorkerTurnRequest,
  type WorkerTurnResult,
  type WorkerUpFrame,
} from './worker-frames.js'

/** The approved device a control socket belongs to. */
export interface WorkerDevice {
  readonly id: string
  /** The name the device paired with; a turn names its worker by it. */
  readonly name: string
}

/** What the control socket keeps of one device socket that speaks the worker protocol. */
export interface WorkerLink {
  /** A worker frame that arrived on the socket. */
  receive(frame: WorkerUpFrame): void
  /** The socket closed: `revoked` when the device's credential was revoked, else `disconnected`. */
  closed(reason: 'revoked' | 'disconnected'): void
}

/** A connected worker, as `workers()` lists it. */
export interface ConnectedWorker {
  readonly name: string
  readonly deviceId: string
  readonly models: readonly string[]
  readonly capacity: number
  readonly running: number
}

/** A dispatched turn: its result, and how to stop it. */
export interface WorkerTurnHandle {
  /** The worker's final result; rejects with `WorkerTurnError` when the turn did not finish. */
  readonly result: Promise<WorkerTurnResult>
  /** Cancel the turn: the worker is told to stop it and `result` rejects with `cancelled`. */
  cancel(): void
}

export interface WorkerDispatchOptions {
  /** Each SDK message of the worker's run, in order, as it arrives. */
  readonly onMessage?: (message: SdkMessage) => void
  /** Aborting it cancels the turn, as `cancel()` does. */
  readonly signal?: AbortSignal
}

export interface WorkerHub {
  /** Called by the control socket for a device socket that sent its first worker frame. */
  link(device: WorkerDevice, send: (frame: WorkerDownFrame) => void): WorkerLink
  /** The workers that said hello and are still connected. */
  workers(): readonly ConnectedWorker[]
  /**
   * Send a turn to the worker named `worker`. Throws `WorkerTurnError` at once when the worker is
   * offline, revoked, busy or does not serve the requested model, or when `signal` already aborted.
   */
  dispatch(
    worker: string,
    request: WorkerTurnRequest,
    options?: WorkerDispatchOptions,
  ): WorkerTurnHandle
}

export interface WorkerHubOptions {
  /** One line per worker that connects, leaves or is refused. */
  readonly log?: (line: string) => void
}

interface PendingTurn {
  readonly request: WorkerTurnRequest
  readonly onMessage?: (message: SdkMessage) => void
  settle(
    outcome: { ok: true; result: WorkerTurnResult } | { ok: false; error: WorkerTurnError },
  ): void
}

interface Connection {
  readonly device: WorkerDevice
  readonly send: (frame: WorkerDownFrame) => void
  models: readonly string[]
  capacity: number
  ready: boolean
  readonly turns: Map<string, PendingTurn>
}

export function createWorkerHub(options: WorkerHubOptions = {}): WorkerHub {
  const log = options.log ?? ((): void => undefined)
  const connected = new Map<string, Connection>()
  // A device revoked while connected stays refused by name until a device of that name says hello again.
  const revoked = new Set<string>()

  function failAll(connection: Connection, error: (turn: string) => WorkerTurnError): void {
    for (const [turn, pending] of [...connection.turns])
      pending.settle({ ok: false, error: error(turn) })
  }

  function hello(
    connection: Connection,
    frame: Extract<WorkerUpFrame, { type: 'worker_hello' }>,
  ): void {
    const { name } = connection.device
    if (frame.protocol !== WORKER_PROTOCOL_VERSION) {
      connection.send({
        type: 'worker_refused',
        code: 'protocol_mismatch',
        reason: `the gateway speaks worker protocol ${String(WORKER_PROTOCOL_VERSION)}, the worker ${String(frame.protocol)}`,
      })
      log(`worker ${name}: refused, protocol ${String(frame.protocol)}`)
      return
    }
    const holder = connected.get(name)
    if (
      holder !== undefined &&
      holder !== connection &&
      holder.device.id !== connection.device.id
    ) {
      connection.send({
        type: 'worker_refused',
        code: 'name_in_use',
        reason: `another device named ${name} is connected as a worker`,
      })
      log(`worker ${name}: refused, the name is in use by device ${holder.device.id}`)
      return
    }
    // The same device reconnecting replaces its older socket, whose turns were lost with it.
    if (holder !== undefined && holder !== connection) {
      failAll(
        holder,
        () =>
          new WorkerTurnError(
            'worker_disconnected',
            `worker ${name} reconnected while the turn ran`,
          ),
      )
    }
    connection.models = frame.models
    connection.capacity = frame.capacity
    connection.ready = true
    connected.set(name, connection)
    revoked.delete(name)
    connection.send({ type: 'worker_ready', device: name })
    log(
      `worker ${name}: connected (models ${frame.models.join(', ') || 'none'}, capacity ${String(frame.capacity)})`,
    )
  }

  function receive(connection: Connection, frame: WorkerUpFrame): void {
    if (frame.type === 'worker_hello') {
      hello(connection, frame)
      return
    }
    // A frame for a turn this socket does not run (finished, cancelled, never sent) is dropped.
    const pending = connection.turns.get(frame.turn)
    if (pending === undefined) return
    if (frame.type === 'worker_event') {
      pending.onMessage?.(frame.message)
    } else if (frame.type === 'worker_done') {
      pending.settle({ ok: true, result: frame.result })
    } else {
      pending.settle({
        ok: false,
        error: new WorkerTurnError(
          frame.code,
          `worker ${connection.device.name} failed the turn of session ${pending.request.session}: ${frame.reason}`,
        ),
      })
    }
  }

  function admit(
    worker: string,
    request: WorkerTurnRequest,
    signal: AbortSignal | undefined,
  ): Connection {
    const refuse = (code: WorkerTurnError['failureCode'], why: string): never => {
      throw new WorkerTurnError(
        code,
        `worker ${worker} cannot run the turn of session ${request.session}: ${why}`,
      )
    }
    if (signal?.aborted === true) refuse('cancelled', 'it was cancelled before it started')
    const connection = connected.get(worker)
    if (connection === undefined) {
      return revoked.has(worker)
        ? refuse('device_revoked', 'its device was revoked')
        : refuse('worker_offline', 'no worker of that name is connected')
    }
    if (request.model !== undefined && !connection.models.includes(request.model)) {
      refuse(
        'model_unavailable',
        `it serves ${connection.models.join(', ') || 'no model'}, not ${request.model}`,
      )
    }
    if (connection.turns.size >= connection.capacity) {
      refuse(
        'worker_busy',
        `it already runs ${String(connection.turns.size)} of ${String(connection.capacity)} turns`,
      )
    }
    return connection
  }

  return {
    link(device, send) {
      const connection: Connection = {
        device,
        send,
        models: [],
        capacity: 0,
        ready: false,
        turns: new Map(),
      }
      return {
        receive: (frame) => {
          receive(connection, frame)
        },
        closed: (reason) => {
          const { name } = device
          if (connected.get(name) === connection) connected.delete(name)
          if (reason === 'revoked') revoked.add(name)
          const code = reason === 'revoked' ? 'device_revoked' : 'worker_disconnected'
          failAll(
            connection,
            () =>
              new WorkerTurnError(
                code,
                reason === 'revoked'
                  ? `worker ${name}'s device was revoked while the turn ran`
                  : `worker ${name} disconnected while the turn ran`,
              ),
          )
          if (connection.ready) log(`worker ${name}: ${reason}`)
        },
      }
    },
    workers() {
      return [...connected.values()].map((connection) => ({
        name: connection.device.name,
        deviceId: connection.device.id,
        models: connection.models,
        capacity: connection.capacity,
        running: connection.turns.size,
      }))
    },
    dispatch(worker, request, dispatchOptions = {}) {
      const { signal } = dispatchOptions
      const connection = admit(worker, request, signal)
      const turn = crypto.randomUUID()
      let settled = false
      let resolveResult!: (result: WorkerTurnResult) => void
      let rejectResult!: (error: WorkerTurnError) => void
      const result = new Promise<WorkerTurnResult>((resolve, reject) => {
        resolveResult = resolve
        rejectResult = reject
      })
      const stop = (code: 'cancelled' | 'timeout', why: string): void => {
        if (settled) return
        connection.send({ type: 'worker_cancel', turn })
        pending.settle({
          ok: false,
          error: new WorkerTurnError(
            code,
            `worker ${worker}: the turn of session ${request.session} ${why}`,
          ),
        })
      }
      const timer = setTimeout(() => {
        stop('timeout', `passed its ${String(request.timeoutMs)} ms deadline`)
      }, request.timeoutMs)
      const onAbort = (): void => {
        stop('cancelled', 'was cancelled')
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const pending: PendingTurn = {
        request,
        ...(dispatchOptions.onMessage === undefined
          ? {}
          : { onMessage: dispatchOptions.onMessage }),
        settle(outcome) {
          if (settled) return
          settled = true
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
          connection.turns.delete(turn)
          if (outcome.ok) resolveResult(outcome.result)
          else rejectResult(outcome.error)
        },
      }
      connection.turns.set(turn, pending)
      connection.send({ type: 'worker_turn', turn, ...request })
      return {
        result,
        cancel: () => {
          stop('cancelled', 'was cancelled')
        },
      }
    },
  }
}
