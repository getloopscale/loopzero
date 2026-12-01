import { mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Writable } from 'node:stream'

import { atomicWriteJson, withFileLock } from 'loopzero-sdk/persistence'

import type { VisitorAccess } from 'loopzero-host/visitor-access'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { withCloudflareVisitors } from './cloudflare-visitors.js'

/**
 * Expiring visitor grants for WebChat (OC-143). A reverse proxy such as Cloudflare Access
 * authenticates the visitor's e-mail and passes it in the trusted-proxy identity header; with
 * `LOOPCLAW_VISITOR_ACCESS=on`, that e-mail must also hold an unexpired grant in `visitors.json`
 * under the state directory, which `loopclaw visitors grant|revoke|list` manages. The file is read
 * on every chat post, so a grant or an expiry takes effect without a restart.
 */
export type VisitorGrants = Readonly<Record<string, number>>

type Env = Readonly<Record<string, string | undefined>>

export function visitorsPath(env: Env, home: string = homedir()): string {
  const base = (env.LOOPCLAW_STATE_DIR ?? '').trim() || join(home, '.loopclaw')
  return join(base, 'visitors.json')
}

export function visitorAccessOn(env: Env): boolean {
  return (env.LOOPCLAW_VISITOR_ACCESS ?? '').trim().toLowerCase() === 'on'
}

export function readGrants(file: string): VisitorGrants {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, number] => typeof entry[1] === 'number',
      ),
    )
  } catch {
    return {}
  }
}

async function writeGrants(file: string, grants: VisitorGrants): Promise<void> {
  mkdirSync(dirname(file), { recursive: true })
  await atomicWriteJson(file, grants, { mode: 0o600 })
}

const normalize = (email: string): string => email.trim().toLowerCase()

/** True while the e-mail holds a grant that has not expired. */
export function isGranted(file: string, email: string, now: number = Date.now()): boolean {
  const until = readGrants(file)[normalize(email)]
  return until !== undefined && until > now
}

const UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 }

/** `30m`, `12h` or `7d` in milliseconds. */
export function parseDuration(text: string): number {
  const match = /^(\d{1,6})([mhd])$/.exec(text.trim())
  const unit = match?.[2]
  if (match === null || unit === undefined || Number(match[1]) === 0)
    throw new UsageError('loopclaw visitors: --for expects a duration such as 30m, 12h or 7d')
  return Number(match[1]) * (UNITS[unit] ?? 0)
}

export interface VisitorsIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  /** For the Cloudflare API calls. Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

const USAGE =
  'loopclaw visitors: expected grant <email> --for <30m|12h|7d> [--note <text>] | revoke <email> | list'
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** `--for <duration>` (required) and `--note <text>` (optional), in either order. */
function grantFlags(rest: readonly string[]): { for: string; note?: string } {
  const found: Record<string, string> = {}
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]
    const text = rest[i + 1]
    if ((flag !== '--for' && flag !== '--note') || text === undefined || flag in found)
      throw new UsageError(USAGE)
    found[flag] = text
  }
  const duration = found['--for']
  if (duration === undefined) throw new UsageError(USAGE)
  return { for: duration, ...(found['--note'] === undefined ? {} : { note: found['--note'] }) }
}

/** Run `work` on the Cloudflare visitor access when it is configured (OC-151); `undefined` otherwise. */
function withCloudflare<R>(io: VisitorsIo, work: (access: VisitorAccess) => Promise<R>): Promise<R | undefined> {
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  return withCloudflareVisitors(env, io.homeDir, io.fetch, work)
}

export async function visitorsCommand(
  args: readonly string[],
  io: VisitorsIo,
  now: number = Date.now(),
): Promise<number> {
  const [verb, email, ...rest] = args
  const file = visitorsPath(io.env, io.homeDir)
  if (verb === 'list') {
    if (email !== undefined) throw new UsageError(USAGE)
    const grants = readGrants(file)
    for (const [who, until] of Object.entries(grants).sort())
      io.stdout.write(
        `${who} ${until > now ? 'until' : 'expired'} ${new Date(until).toISOString()}\n`,
      )
    if (Object.keys(grants).length === 0) io.stdout.write('no visitor grants\n')
    return 0
  }
  if (email === undefined || !EMAIL.test(email)) throw new UsageError(USAGE)
  const who = normalize(email)
  if (verb === 'revoke') {
    if (rest.length > 0) throw new UsageError(USAGE)
    await withCloudflare(io, (access) => access.revoke(who))
    // Read, change and write as one step per file, so two commands never start from the same old grants.
    mkdirSync(dirname(file), { recursive: true })
    await withFileLock(resolve(file), async () => {
      const grants = { ...readGrants(file) }
      delete grants[who]
      await writeGrants(file, grants)
    })
    io.stdout.write(`revoked ${who}\n`)
    return 0
  }
  if (verb === 'grant') {
    const flags = grantFlags(rest)
    const ttlMs = parseDuration(flags.for)
    const until = now + ttlMs
    // OC-151: with Cloudflare configured, the email enters the Access policy first; a refusal stops here.
    const granted = await withCloudflare(io, (access) =>
      access.grant({ email: who, ttlMs, ...(flags.note === undefined ? {} : { note: flags.note }) }),
    )
    mkdirSync(dirname(file), { recursive: true })
    await withFileLock(resolve(file), async () => {
      const grants = { ...readGrants(file) }
      for (const [other, at] of Object.entries(grants)) if (at <= now) delete grants[other]
      grants[who] = until
      await writeGrants(file, grants)
    })
    io.stdout.write(`granted ${who} until ${new Date(until).toISOString()}\n`)
    if (granted !== undefined) io.stdout.write(`\nInvitation to send:\n${granted.invitation}\n`)
    return 0
  }
  throw new UsageError(USAGE)
}
