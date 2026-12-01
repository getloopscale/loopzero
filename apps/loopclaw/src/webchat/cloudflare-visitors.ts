import { homedir } from 'node:os'
import { join } from 'node:path'

import type { VisitorAccess, VisitorExpirySweeper } from 'loopzero-host/visitor-access'

import { describeError, LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** What turns the Cloudflare Access side of `loopclaw visitors` on; all four are needed together. */
export const CLOUDFLARE_VISITOR_VARIABLES = [
  'CLOUDFLARE_API_TOKEN',
  'LOOPCLAW_CLOUDFLARE_ACCOUNT_ID',
  'LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID',
  'LOOPCLAW_VISITOR_URL',
] as const

/** Where the Cloudflare grants and their expiries are kept, in the state directory. */
export const CLOUDFLARE_VISITORS_FILE = 'cloudflare-visitors.json'

const value = (env: Env, name: string): string => (env[name] ?? '').trim()

/**
 * Whether visitor access goes through Cloudflare Access (OC-151): `true` with all of
 * `CLOUDFLARE_API_TOKEN`, `LOOPCLAW_CLOUDFLARE_ACCOUNT_ID`, `LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID` and
 * `LOOPCLAW_VISITOR_URL`, `false` with none. Some but not all of them is refused, naming the first
 * missing one.
 */
export function cloudflareVisitorsConfigured(env: Env): boolean {
  const set = CLOUDFLARE_VISITOR_VARIABLES.filter((name) => value(env, name) !== '')
  if (set.length === 0) return false
  const missing = CLOUDFLARE_VISITOR_VARIABLES.find((name) => value(env, name) === '')
  if (missing !== undefined) {
    throw new LoopClawConfigError(
      `Cloudflare visitor access needs ${CLOUDFLARE_VISITOR_VARIABLES.join(', ')}; ${missing} is not set`,
      { variable: missing },
    )
  }
  return true
}

/**
 * The Cloudflare visitor access, or `undefined` while it is not configured. The grants live in
 * `cloudflare-visitors.json` under `LOOPCLAW_STATE_DIR` (default `~/.loopclaw`);
 * `LOOPCLAW_VISITOR_INSTRUCTIONS` adds lines to the invitation. The framework module is loaded only
 * here, so an instance without Cloudflare never loads it.
 */
export async function openCloudflareVisitorAccess(
  env: Env,
  homeDir: string = homedir(),
  fetcher?: typeof fetch,
): Promise<VisitorAccess | undefined> {
  if (!cloudflareVisitorsConfigured(env)) return undefined
  const { createCloudflareAccessClient, createVisitorAccess, VisitorAccessError } = await import(
    'loopzero-host/visitor-access'
  )
  const stateDir = value(env, 'LOOPCLAW_STATE_DIR') || join(homeDir, '.loopclaw')
  const instructions = value(env, 'LOOPCLAW_VISITOR_INSTRUCTIONS')
  try {
    const client = createCloudflareAccessClient({
      apiToken: value(env, 'CLOUDFLARE_API_TOKEN'),
      accountId: value(env, 'LOOPCLAW_CLOUDFLARE_ACCOUNT_ID'),
      ...(fetcher === undefined ? {} : { fetch: fetcher }),
    })
    return createVisitorAccess({
      client,
      appId: value(env, 'LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID'),
      grantsFile: join(stateDir, CLOUDFLARE_VISITORS_FILE),
      appUrl: value(env, 'LOOPCLAW_VISITOR_URL'),
      ...(instructions === '' ? {} : { instructions }),
    })
  } catch (error) {
    if (!(error instanceof VisitorAccessError)) throw error
    throw new LoopClawConfigError(`Cloudflare visitor access: ${error.message}`)
  }
}

/**
 * Run `work` on the Cloudflare visitor access when it is configured; `undefined` otherwise. A
 * Cloudflare refusal becomes `LoopClawConfigError` carrying Cloudflare's own error codes and text.
 */
export async function withCloudflareVisitors<R>(
  env: Env,
  homeDir: string,
  fetcher: typeof fetch | undefined,
  work: (access: VisitorAccess) => Promise<R>,
): Promise<R | undefined> {
  const access = await openCloudflareVisitorAccess(env, homeDir, fetcher)
  if (access === undefined) return undefined
  const { VisitorAccessError } = await import('loopzero-host/visitor-access')
  try {
    return await work(access)
  } catch (error) {
    if (!(error instanceof VisitorAccessError)) throw error
    throw new LoopClawConfigError(`Cloudflare visitor access: ${error.message}`)
  }
}

/**
 * The instance's expiry sweep: every minute, each expired visitor's email leaves the Access policy.
 * A failed sweep is written on `write` and tried again on the next minute.
 */
export async function startCloudflareVisitorSweeper(
  access: VisitorAccess,
  write: (line: string) => void,
): Promise<VisitorExpirySweeper> {
  const { startVisitorExpirySweeper } = await import('loopzero-host/visitor-access')
  return startVisitorExpirySweeper(access, {
    onRevoked: (emails) => write(`loopclaw: visitor access expired for ${emails.join(', ')}`),
    onError: (error) =>
      write(`loopclaw: visitor expiry sweep failed, retrying in a minute: ${describeError(error)}`),
  })
}
