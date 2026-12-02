import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Writable } from 'node:stream'

import {
  connectWorkerHost,
  createSessionTurnRunner,
  PairingRefusedError,
  redeemPairing,
  WorkerHostError,
  type RedeemedPairing,
  type WorkerHost,
  type WorkerSessionAgent,
} from 'loopzero-agents/control'
import type { RunResult } from 'loopzero-sdk'

import { UsageError } from '../cli-args.js'
import type { ControlClient } from '../control-client/control-client.js'
import type { TurnAgent } from '../agent-port.js'
import { describeError } from '../control-plane/errors.js'

/**
 * `loopclaw worker pair <control url> <setup code> [--name <n>] [--inference worker|gateway]` and
 * `loopclaw worker run <message>` (OC-124): a paired worker device. Its profile is stored as
 * `<LOOPCLAW_STATE_DIR>/worker.json`. With `inference: "worker"` the model call runs on this
 * device, on its own model key, and the provider request is recorded in the worker's own
 * `worker.log`; with `inference: "gateway"` the message is proxied to the gateway's `/control`
 * socket with the device token and the gateway makes the call.
 */

export type Inference = 'worker' | 'gateway'

export interface WorkerProfile {
  /** The gateway's `/control` URL, or `remote:<instance id>` for a device joined over the tunnel (OC-128). */
  readonly url: string
  readonly token: string
  readonly name: string
  readonly inference: Inference
}

export interface WorkerIo {
  readonly env: NodeJS.ProcessEnv
  readonly stdout: Writable
  readonly stderr: Writable
  /** Tests inject a fake agent factory; the process builds the real one. */
  readonly agentFactory?: () => Promise<TurnAgent>
  readonly fetch?: typeof fetch
  /** Ends `worker serve`; the process passes SIGINT and SIGTERM. */
  readonly signal?: AbortSignal
}

const USAGE_TEXT =
  'loopclaw worker: expected pair <control url> <setup code> [--name <n>] [--inference worker|gateway] | join <invite link> [--name <n>] | run <message> | serve | status'

const REMOTE_URL_PREFIX = 'remote:'

function stateDir(env: NodeJS.ProcessEnv): string {
  const dir = env.LOOPCLAW_STATE_DIR?.trim()
  if (dir === undefined || dir === '')
    throw new UsageError('loopclaw worker: LOOPCLAW_STATE_DIR is not set')
  return dir
}

const profilePath = (env: NodeJS.ProcessEnv): string => join(stateDir(env), 'worker.json')
export const workerLogPath = (env: NodeJS.ProcessEnv): string => join(stateDir(env), 'worker.log')

export function readWorkerProfile(env: NodeJS.ProcessEnv): WorkerProfile {
  const path = profilePath(env)
  if (!existsSync(path))
    throw new UsageError('loopclaw worker: this device is not paired; run worker pair first')
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<WorkerProfile>
  if (
    typeof parsed.url !== 'string' ||
    typeof parsed.token !== 'string' ||
    typeof parsed.name !== 'string' ||
    (parsed.inference !== 'worker' && parsed.inference !== 'gateway')
  )
    throw new UsageError(`loopclaw worker: ${path} is not a worker profile; pair again`)
  return parsed as WorkerProfile
}

function takeOption(flag: string, args: readonly string[]): { value?: string; rest: string[] } {
  const at = args.indexOf(flag)
  if (at < 0) return { rest: [...args] }
  const value = args[at + 1]
  if (value === undefined || value.startsWith('-'))
    throw new UsageError(`loopclaw worker: ${flag} expects a value`)
  return { value, rest: args.filter((_, i) => i !== at && i !== at + 1) }
}

async function pair(args: readonly string[], io: WorkerIo): Promise<number> {
  const named = takeOption('--name', args)
  const inf = takeOption('--inference', named.rest)
  const [url, code, ...extra] = inf.rest
  if (url === undefined || code === undefined || extra.length > 0) throw new UsageError(USAGE_TEXT)
  const inference = inf.value ?? 'worker'
  if (inference !== 'worker' && inference !== 'gateway')
    throw new UsageError('loopclaw worker: --inference expects worker or gateway')
  try {
    new URL(url)
  } catch {
    throw new UsageError('loopclaw worker: the control url is not a URL')
  }
  const name = named.value ?? `worker-${randomBytes(3).toString('hex')}`
  let paired: RedeemedPairing
  try {
    paired = await redeemPairing({ url, code, name, fetch: io.fetch })
  } catch (error) {
    if (!(error instanceof PairingRefusedError)) throw error
    io.stderr.write(`loopclaw worker: the gateway refused the pairing: ${error.message}\n`)
    return 1
  }
  const profile: WorkerProfile = { url: paired.url, token: paired.credential, name, inference }
  mkdirSync(stateDir(io.env), { recursive: true, mode: 0o700 })
  writeFileSync(profilePath(io.env), JSON.stringify(profile, null, 2), { mode: 0o600 })
  chmodSync(profilePath(io.env), 0o600)
  io.stdout.write(
    `loopclaw worker: ${name} is waiting for the owner's approval (inference: ${inference})\n`,
  )
  return 0
}

/**
 * `loopclaw worker join <invite link> [--name <n>]` (OC-128): enroll this headless device with a
 * node invite, over the tunnel, with no LAN, Tailscale or token to copy. It prints six digits for the
 * owner to approve; the approval carries this device's credential, and `serve` then reaches the
 * gateway through the tunnel. Its model calls run here (`inference: worker`).
 */
async function joinByInvite(args: readonly string[], io: WorkerIo): Promise<number> {
  const named = takeOption('--name', args)
  const [link, ...extra] = named.rest
  if (link === undefined || extra.length > 0) throw new UsageError(USAGE_TEXT)
  const name = named.value ?? `worker-${randomBytes(3).toString('hex')}`
  const [{ parseInviteLink, RemoteAccessError, RemoteProtocolError }, { joinRemote }, { createIrohTransportFactory }, { deviceRelay, remoteDeviceDir }] = await Promise.all([
    import('loopzero-remote'),
    import('loopzero-remote/join'),
    import('loopzero-remote/iroh'),
    import('../remote/remote-settings.js'),
  ])
  let invite
  try {
    invite = parseInviteLink(link)
  } catch (error) {
    if (error instanceof RemoteProtocolError) throw new UsageError(`loopclaw worker join: ${error.message}`)
    throw error
  }
  if (invite.kind !== 'node') throw new UsageError('loopclaw worker join: the link is a member invite; ask for a node invite (loopclaw id invite --node)')
  let target
  try {
    target = await joinRemote({
      link,
      dir: remoteDeviceDir(stateDir(io.env)),
      label: name,
      description: { platform: process.platform, capabilities: ['worker'] },
      transport: createIrohTransportFactory({ relay: deviceRelay(io.env, invite.relay_url), role: 'client' }),
      onPending: (pending) =>
        void io.stdout.write(`loopclaw worker: read these digits to the owner: ${pending.code}\n(request ${pending.request_id}, instance ${pending.root_fingerprint})\n`),
    })
  } catch (error) {
    // A refused or failed enrollment (a burned invite, a code the owner denied, no route to the relay).
    if (!(error instanceof RemoteAccessError)) throw error
    io.stderr.write(`loopclaw worker: ${error.message} (${error.code})\n`)
    return 1
  }
  if (target.credential === undefined) throw new UsageError('loopclaw worker: the instance admitted this device without a credential; it is not a LoopClaw gateway')
  const profile: WorkerProfile = { url: `${REMOTE_URL_PREFIX}${target.instance_id}`, token: target.credential, name, inference: 'worker' }
  mkdirSync(stateDir(io.env), { recursive: true, mode: 0o700 })
  writeFileSync(profilePath(io.env), JSON.stringify(profile, null, 2), { mode: 0o600 })
  chmodSync(profilePath(io.env), 0o600)
  io.stdout.write(`loopclaw worker: ${name} joined as ${target.member_id}; run loopclaw worker serve\n`)
  return 0
}

/** A local forward through the tunnel for a joined device, or `undefined` for a LAN-paired one. */
async function remoteForward(profile: WorkerProfile, io: WorkerIo): Promise<{ url: string; refused: Promise<unknown>; close(): Promise<void> } | undefined> {
  if (!profile.url.startsWith(REMOTE_URL_PREFIX)) return undefined
  const [{ openRemoteForward, readRemoteTarget }, { createIrohTransportFactory }, { deviceRelay, remoteDeviceDir }] = await Promise.all([
    import('loopzero-remote/join'),
    import('loopzero-remote/iroh'),
    import('../remote/remote-settings.js'),
  ])
  const dir = remoteDeviceDir(stateDir(io.env))
  const target = readRemoteTarget(dir)
  if (target === undefined) throw new UsageError('loopclaw worker: the joined instance is missing; join again')
  const forward = await openRemoteForward({
    dir,
    transport: createIrohTransportFactory({ relay: deviceRelay(io.env, target.relay_url), role: 'client' }),
    log: (line) => void io.stderr.write(`loopclaw ${line}\n`),
  })
  return { url: `ws://${forward.host}:${String(forward.port)}/control`, refused: forward.refused, close: () => forward.close() }
}

const SDK_STATUSES: readonly RunResult['status'][] = ['finished', 'error', 'cancelled']

/** The port widens `status` to `string`; a value the SDK cannot return is an `error`. */
function sdkStatus(status: string): RunResult['status'] {
  return SDK_STATUSES.find((s) => s === status) ?? 'error'
}

function logLine(env: NodeJS.ProcessEnv, line: string): void {
  appendFileSync(workerLogPath(env), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 })
}

/** The model call on this device; its provider request goes to the worker's own log. */
async function runLocal(message: string, profile: WorkerProfile, io: WorkerIo): Promise<number> {
  const create =
    io.agentFactory ??
    (async () => (await import('../control-plane/agent-factory.js')).createAgentFactory(io.env)())
  const agent = await create()
  try {
    logLine(
      io.env,
      `provider request: model=${io.env.LOOPCLAW_MODEL ?? 'unset'} device=${profile.name} inference=worker`,
    )
    const run = await agent.send(message)
    for await (const event of run.stream()) {
      const text = (event as { type: string; text?: unknown }).text
      const type: string = event.type
      if (type === 'text-delta' && typeof text === 'string') io.stdout.write(text)
    }
    const status = sdkStatus((await run.wait()).status)
    io.stdout.write('\n')
    logLine(io.env, `provider response: status=${status}`)
    return status === 'finished' ? 0 : 1
  } finally {
    const closable = agent as TurnAgent &
      Partial<AsyncDisposable> & { dispose?: () => Promise<void> }
    await closable.dispose?.()
    await closable[Symbol.asyncDispose]?.()
  }
}

/** The model call proxied to the gateway, which makes it; nothing is written to the worker's log. */
async function runProxied(message: string, profile: WorkerProfile, io: WorkerIo): Promise<number> {
  const { connectControlClient } = await import('../control-client/control-client.js')
  const client: ControlClient = await connectControlClient({
    url: profile.url,
    token: profile.token,
  })
  try {
    for await (const frame of client.chat(message, `worker-${profile.name}`)) {
      if (frame.type === 'error') {
        io.stderr.write(`loopclaw worker: the gateway answered ${frame.code}\n`)
        return 1
      }
      if (frame.type === 'event') {
        const event = frame.event as { type?: string; text?: unknown }
        if (typeof event.text === 'string') io.stdout.write(event.text)
      }
    }
    io.stdout.write('\n')
    return 0
  } finally {
    await client.close()
  }
}

/** The first wait before reconnecting to a gateway that dropped, doubled up to the ceiling. */
const RECONNECT_FIRST_MS = 1_000
const RECONNECT_CEILING_MS = 30_000

/** The process's stop signal: SIGINT or SIGTERM ends `worker serve`. */
function processStopSignal(): AbortSignal {
  const controller = new AbortController()
  const stop = (): void => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return controller.signal
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      resolve()
    }, { once: true })
  })
}

/** One session agent of this worker, from its own model configuration; `dispose` closes it. */
async function openSessionAgent(io: WorkerIo): Promise<WorkerSessionAgent> {
  const create =
    io.agentFactory ??
    (async () => (await import('../control-plane/agent-factory.js')).createAgentFactory(io.env)())
  const agent = (await create()) as TurnAgent & Partial<AsyncDisposable> & { dispose?: () => Promise<void> }
  return {
    send: (message, options) => agent.send(message, options as Parameters<TurnAgent['send']>[1]),
    dispose: async () => {
      await agent.dispose?.()
      await agent[Symbol.asyncDispose]?.()
    },
  }
}

/**
 * `loopclaw worker serve` (OC-134): stay connected to the gateway's `/control` socket with this
 * device's credential and run whole agent turns the gateway sends, on this device's own model
 * (`LOOPCLAW_MODEL`, `LOOPCLAW_PROVIDERS`, its own keys); each session keeps its conversation here.
 * A dropped connection is retried with a doubling wait; a revoked or unapproved device ends it with 1.
 */
async function serve(profile: WorkerProfile, io: WorkerIo): Promise<number> {
  if (profile.inference !== 'worker')
    throw new UsageError('loopclaw worker: serve runs turns on this device; pair it with --inference worker')
  const model = io.env.LOOPCLAW_MODEL?.trim()
  if (model === undefined || model === '')
    throw new UsageError('loopclaw worker: serve needs LOOPCLAW_MODEL, the model this worker runs')
  const signal = io.signal ?? processStopSignal()
  const forward = await remoteForward(profile, io)
  // The instance closing the tunnel as `revoked` or `not a member` ends `serve` like a revoked device.
  let tunnelRefused = false
  void forward?.refused.then(() => (tunnelRefused = true))
  const url = forward?.url ?? profile.url
  const runner = createSessionTurnRunner({
    open: () => openSessionAgent(io),
    report: (line) => io.stderr.write(`loopclaw ${line}\n`),
  })
  let wait = RECONNECT_FIRST_MS
  try {
    while (!signal.aborted) {
      let host: WorkerHost
      try {
        host = await connectWorkerHost({
          url,
          authorization: `Bearer ${profile.token}`,
          models: [model],
          runTurn: async (request, context) => {
            logLine(io.env, `turn: session=${request.session} model=${request.model ?? model} device=${profile.name}`)
            const result = await runner.runTurn(request, context)
            logLine(io.env, `turn ended: session=${request.session} status=${result.status}`)
            return result
          },
          log: (line) => io.stderr.write(`loopclaw ${line}\n`),
        })
      } catch (error) {
        if (!(error instanceof WorkerHostError) || error.failureCode !== 'unreachable') throw error
        if (tunnelRefused) {
          io.stderr.write(`loopclaw worker: the instance removed ${profile.name}; join again with a new invite\n`)
          return 1
        }
        io.stderr.write(`loopclaw worker: ${error.message}; retrying in ${String(wait / 1000)} s\n`)
        await pause(wait, signal)
        wait = Math.min(wait * 2, RECONNECT_CEILING_MS)
        continue
      }
      wait = RECONNECT_FIRST_MS
      io.stdout.write(`loopclaw worker: ${host.device} is serving turns on ${model}\n`)
      const stop = (): void => void host.close()
      signal.addEventListener('abort', stop, { once: true })
      const end = await host.ended
      signal.removeEventListener('abort', stop)
      if (end === 'revoked') {
        io.stderr.write(`loopclaw worker: the owner revoked ${profile.name}; pair it again to serve\n`)
        return 1
      }
      if (end === 'disconnected') io.stderr.write('loopclaw worker: the gateway connection ended; reconnecting\n')
    }
    return 0
  } finally {
    await runner.dispose()
    await forward?.close()
  }
}

export async function workerCommand(args: readonly string[], io: WorkerIo): Promise<number> {
  const [verb, ...rest] = args
  if (verb === 'pair') return pair(rest, io)
  if (verb === 'join') return joinByInvite(rest, io)
  if (verb === 'status' && rest.length === 0) {
    const p = readWorkerProfile(io.env)
    io.stdout.write(`${p.name}\t${p.url}\tinference: ${p.inference}\n`)
    return 0
  }
  if (verb === 'serve' && rest.length === 0) {
    const profile = readWorkerProfile(io.env)
    try {
      return await serve(profile, io)
    } catch (error) {
      if (error instanceof UsageError) throw error
      io.stderr.write(`loopclaw worker: ${describeError(error)}\n`)
      return 1
    }
  }
  if (verb === 'run' && rest.length > 0) {
    const profile = readWorkerProfile(io.env)
    const message = rest.join(' ')
    try {
      return profile.inference === 'worker'
        ? await runLocal(message, profile, io)
        : await runProxied(message, profile, io)
    } catch (error) {
      io.stderr.write(`loopclaw worker: ${describeError(error)}\n`)
      return 1
    }
  }
  throw new UsageError(USAGE_TEXT)
}
