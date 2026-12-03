import { readFileSync } from 'node:fs'
import { hostname, platform } from 'node:os'
import type { Writable } from 'node:stream'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { readControlClientSettings } from '../control-client/settings.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { deviceRelay, REMOTE_PATH, remoteDeviceDir, remoteStateDir, WATCH_PATH } from './remote-settings.js'

export interface IdIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  readonly stderr: Writable
  readonly fetch?: typeof fetch
  /** Ends `id connect`; the process passes SIGINT and SIGTERM. */
  readonly signal?: AbortSignal
}

const USAGE_TEXT = `loopclaw id: expected one of
  init | status | pending | members
  invite --role <operator|guest|viewer> [--label <l>] [--ttl-minutes <n>] | invite --node [--label <l>] [--ttl-minutes <n>]
  approve <request id> <code> | deny <request id> | revoke <member id>
  rebind --kit-file <path> | unlink --yes
  join <invite link> [--label <l>] | connect [--browser] | retarget <notice>`

const ANSWER_TIMEOUT_MS = 15_000

function stateDirOf(env: NodeJS.ProcessEnv): string {
  const dir = env.LOOPCLAW_STATE_DIR?.trim()
  if (dir === undefined || dir === '') throw new LoopClawConfigError('loopclaw id needs LOOPCLAW_STATE_DIR', { variable: 'LOOPCLAW_STATE_DIR' })
  return dir
}

/** `--flag value` pairs and bare flags out of `args`; anything else is positional. */
function options(args: readonly string[], valued: readonly string[], bare: readonly string[]): { values: Map<string, string>; flags: Set<string>; positional: string[] } {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  const positional: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    if (valued.includes(arg)) {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('--')) throw new UsageError(`loopclaw id: ${arg} expects a value`)
      values.set(arg, value)
      index += 1
    } else if (bare.includes(arg)) flags.add(arg)
    else if (arg.startsWith('--')) throw new UsageError(`loopclaw id: unknown option ${arg}`)
    else positional.push(arg)
  }
  return { values, flags, positional }
}

/** The instance's `/control/remote`, with the control token. */
function ownerClient(io: IdIo, env: NodeJS.ProcessEnv): (path: string, init?: RequestInit) => Promise<Record<string, unknown>> {
  const { url, token } = readControlClientSettings(env)
  const base = `${url.replace(/^ws:/, 'http:').replace(/\/control$/, '')}${REMOTE_PATH}`
  const send = io.fetch ?? fetch
  return async (path, init = {}) => {
    let response: Response
    try {
      response = await send(`${base}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
      })
    } catch (error) {
      throw new LoopClawConfigError(`cannot reach the instance at ${base}: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (response.status === 204) return {}
    const text = await response.text()
    if (response.ok) {
      try {
        return JSON.parse(text) as Record<string, unknown>
      } catch (error) {
        throw new LoopClawConfigError(`the instance answered ${base}${path} with a body that is not JSON (${(error as Error).message}): ${text.slice(0, 200)}`)
      }
    }
    // A refusal may come from a proxy with no JSON body; its status still says what happened.
    let body: Record<string, unknown> = {}
    try {
      body = JSON.parse(text) as Record<string, unknown>
    } catch {
      body = {}
    }
    if (response.status === 401) throw new LoopClawConfigError('the instance refused the control token (HTTP 401): check LOOPCLAW_CONTROL_TOKEN')
    if (response.status === 404 && body.error === undefined) throw new LoopClawConfigError('the instance has no remote access: set LOOPCLAW_REMOTE=on and restart it')
    const reason = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : `HTTP ${response.status}`
    throw new LoopClawConfigError(`the instance refused: ${reason}`)
  }
}

const when = (epochMs: unknown): string => (typeof epochMs === 'number' ? new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z') : '?')

async function ownerVerb(verb: string, rest: readonly string[], io: IdIo, env: NodeJS.ProcessEnv): Promise<number> {
  const call = ownerClient(io, env)
  const out = (line: string): void => void io.stdout.write(`${line}\n`)
  const post = (path: string, body: unknown): Promise<Record<string, unknown>> => call(path, { method: 'POST', body: JSON.stringify(body) })
  if (verb === 'status' || verb === 'pending' || verb === 'members') {
    if (rest.length > 0) throw new UsageError(USAGE_TEXT)
    const listed = await call('')
    const status = listed.status as Record<string, unknown>
    if (verb === 'status')
      out(`instance ${String(status.root_fingerprint)}  relay ${String(status.relay_url ?? 'none')}  binding ${String(status.binding_seq)}  members ${String(status.members)}  pending ${String(status.pending)}`)
    if (verb === 'pending') {
      const pending = listed.pending as Record<string, unknown>[]
      if (pending.length === 0) out('no device is waiting')
      for (const p of pending) out(`${String(p.request_id)}  ${String(p.kind)}/${String(p.role)}  "${String(p.label)}"  key ${String(p.peer_fingerprint)}  since ${when(p.requested_at)}`)
    }
    if (verb === 'members') {
      const members = listed.members as Record<string, unknown>[]
      if (members.length === 0) out('no member')
      for (const m of members) out(`${String(m.member_id)}  ${String(m.kind)}/${String(m.role)}  "${String(m.label)}"  ${m.connected === true ? `connected (${String(m.path)})` : 'not connected'}`)
    }
    return 0
  }
  if (verb === 'invite') {
    const parsed = options(rest, ['--role', '--label', '--ttl-minutes'], ['--node'])
    if (parsed.positional.length > 0) throw new UsageError(USAGE_TEXT)
    const node = parsed.flags.has('--node')
    const role = node ? 'node' : parsed.values.get('--role')
    if (role === undefined || (node && parsed.values.has('--role'))) throw new UsageError('loopclaw id invite: give --role <operator|guest|viewer> or --node')
    const minutes = parsed.values.get('--ttl-minutes')
    const ttl = minutes === undefined ? undefined : Number(minutes) * 60_000
    if (ttl !== undefined && (!Number.isFinite(ttl) || ttl <= 0)) throw new UsageError('loopclaw id invite: --ttl-minutes expects a positive number')
    const made = await post('/invites', { kind: node ? 'node' : 'member', role, label: parsed.values.get('--label') ?? (node ? 'node' : role), ...(ttl === undefined ? {} : { ttl_ms: ttl }) })
    out(`${String(made.link)}`)
    io.stderr.write(`loopclaw id: single use, expires ${when(made.expires_at)}; the device shows six digits, approve them with: loopclaw id approve <request id> <code>\n`)
    return 0
  }
  if (verb === 'approve' && rest.length === 2) {
    const approved = await post('/approve', { request_id: rest[0], code: rest[1] })
    const member = approved.member as Record<string, unknown>
    out(`Admitted ${String(member.label)} as ${String(member.member_id)} (${String(member.kind)}/${String(member.role)})`)
    return 0
  }
  if (verb === 'deny' && rest.length === 1) {
    await post('/deny', { request_id: rest[0] })
    out(`Denied ${rest[0] ?? ''}`)
    return 0
  }
  if (verb === 'revoke' && rest.length === 1) {
    await call(`/members/${encodeURIComponent(rest[0] ?? '')}`, { method: 'DELETE' })
    out(`Removed ${rest[0] ?? ''}; its tunnel is closed and its device credential revoked`)
    return 0
  }
  if (verb === 'rebind') {
    const parsed = options(rest, ['--kit-file'], [])
    const file = parsed.values.get('--kit-file')
    if (file === undefined || parsed.positional.length > 0) throw new UsageError('loopclaw id rebind: expected --kit-file <path>')
    const moved = await post('/rebind', { kit: readFileSync(file, 'utf8').trim() })
    out(String(moved.notice))
    io.stderr.write(
      `loopclaw id: the instance moved to a new key. ${String(moved.notified ?? 0)} connected devices followed it now; the others follow on their own when they next connect within 30 days. Give the line above only to a device away longer: loopclaw id retarget <notice>\n`,
    )
    return 0
  }
  if (verb === 'unlink') {
    if (rest.length !== 1 || rest[0] !== '--yes') throw new UsageError('loopclaw id unlink: removes every member and deletes the identity; confirm with --yes')
    const unlinked = await post('/unlink', {})
    out(`Unlinked: ${String(unlinked.removed)} members removed, the identity deleted`)
    return 0
  }
  throw new UsageError(USAGE_TEXT)
}

async function deviceVerb(verb: string, rest: readonly string[], io: IdIo, env: NodeJS.ProcessEnv): Promise<number> {
  const dir = remoteDeviceDir(stateDirOf(env))
  const { joinRemote, openRemoteBrowserProxy, openRemoteForward, retargetRemote, readRemoteTarget } = await import('loopzero-remote/join')
  const { createIrohTransportFactory } = await import('loopzero-remote/iroh')
  const { parseInviteLink } = await import('loopzero-remote')
  if (verb === 'retarget' && rest.length === 1) {
    const target = retargetRemote(dir, rest[0] ?? '')
    io.stdout.write(`Following ${target.instance_id} to its new key (binding ${String(target.binding.body.binding_seq)})\n`)
    return 0
  }
  if (verb === 'join') {
    const parsed = options(rest, ['--label'], [])
    const [link, ...extra] = parsed.positional
    if (link === undefined || extra.length > 0) throw new UsageError('loopclaw id join: expected <invite link> [--label <l>]')
    const invite = parseInviteLink(link)
    const target = await joinRemote({
      link,
      dir,
      label: parsed.values.get('--label') ?? hostname().slice(0, 64),
      description: { platform: platform(), capabilities: invite.kind === 'node' ? ['worker'] : ['control'] },
      transport: createIrohTransportFactory({ relay: deviceRelay(env, invite.relay_url), role: 'client' }),
      onPending: (pending) =>
        void io.stdout.write(`Read these digits to the owner: ${pending.code}\n(request ${pending.request_id}, instance ${pending.root_fingerprint})\n`),
    })
    io.stdout.write(`Joined as ${target.member_id} (${target.kind}/${target.role})\n`)
    return 0
  }
  if (verb === 'connect') {
    const parsed = options(rest, [], ['--browser'])
    if (parsed.positional.length > 0) throw new UsageError(USAGE_TEXT)
    const target = readRemoteTarget(dir)
    if (target === undefined) throw new LoopClawConfigError('this device has not joined an instance: run loopclaw id join <link> first')
    const tunnel = {
      dir,
      transport: createIrohTransportFactory({ relay: deviceRelay(env, target.relay_url), role: 'client' }),
      log: (line: string) => void io.stderr.write(`loopclaw ${line}\n`),
      onMoved: (moved: { readonly binding: { readonly body: { readonly binding_seq: number } } }) =>
        void io.stderr.write(`loopclaw id: the instance moved to a new key (binding ${String(moved.binding.body.binding_seq)}); this device follows it\n`),
    }
    let forward: { readonly refused: Promise<{ readonly reason: string }>; close(): Promise<void> }
    if (parsed.flags.has('--browser')) {
      // A browser cannot speak the tunnel: this device does, on a loopback proxy only a launched browser may use.
      const proxy = await openRemoteBrowserProxy({ ...tunnel, startPath: WATCH_PATH })
      io.stdout.write(`${proxy.launchUrl}\n`)
      io.stderr.write(`loopclaw id: open the link above once, in a browser on this machine; it works until this stops\n`)
      forward = proxy
    } else {
      const local = await openRemoteForward(tunnel)
      io.stdout.write(`LOOPCLAW_CONNECT_HOST=${local.host} LOOPCLAW_PORT=${String(local.port)}\n`)
      io.stderr.write(`loopclaw id: the instance is reachable on ${local.url} until this stops; the device token is in ${dir}/target.json\n`)
      forward = local
    }
    const stopped = new Promise<'stopped'>((resolve) => io.signal?.addEventListener('abort', () => resolve('stopped'), { once: true }))
    const end = await Promise.race([forward.refused, stopped])
    await forward.close()
    if (end === 'stopped') return 0
    io.stderr.write(`loopclaw id: the instance refused this device (${end.reason})\n`)
    return 1
  }
  throw new UsageError(USAGE_TEXT)
}

/**
 * `loopclaw id ...` (OC-127): the owner's side of remote access against the running instance's
 * `/control/remote`, `init` on this machine, and the device's side (`join`, `connect`, `retarget`).
 */
export async function idCommand(args: readonly string[], io: IdIo): Promise<number> {
  const [verb, ...rest] = args
  if (verb === undefined) throw new UsageError(USAGE_TEXT)
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { RemoteAccessError } = await import('loopzero-remote')
  try {
    if (verb === 'init') {
      if (rest.length > 0) throw new UsageError(USAGE_TEXT)
      const { initRemoteState, displayFingerprint } = await import('loopzero-remote')
      const { kit, instance } = initRemoteState(remoteStateDir(stateDirOf(env)), Date.now())
      io.stdout.write(`${kit}\n`)
      io.stderr.write(
        `loopclaw id: instance ${displayFingerprint(instance.root_fp)} created. The line above is the recovery kit: it is shown once and kept nowhere; store it offline. rebind needs it.\n`,
      )
      return 0
    }
    if (verb === 'join' || verb === 'connect' || verb === 'retarget') return await deviceVerb(verb, rest, io, env)
    return await ownerVerb(verb, rest, io, env)
  } catch (error) {
    // loopzero-remote's refusals (a bad link, state that already exists, a refused enrollment) are
    // the person's to act on: the CLI prints them with their code instead of a stack trace.
    if (error instanceof RemoteAccessError) throw new LoopClawConfigError(`id ${verb}: ${error.message} (${error.code})`)
    throw error
  }
}
