import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { BROWSERS_PATH } from '../control-plane/browsers-route.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { readControlClientSettings } from './settings.js'

interface BrowsersIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: { write: (text: string) => unknown }
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

const ANSWER_TIMEOUT_MS = 10_000

interface ListedSession {
  readonly id: string
  readonly kind: string
  readonly label: string
  readonly expiresAt: number
}

interface ListedPending {
  readonly label: string
  readonly expiresAt: number
  readonly approved: boolean
}

const when = (epochMs: number): string => new Date(epochMs).toISOString().replace(/\.\d{3}Z$/, 'Z')

/**
 * `browsers list | approve <code> | revoke <id>` (OC-129): the owner's side of browser pairing, on
 * the running instance's `/control/browsers`, with the control token. `approve` lets in the browser
 * that shows the code; `revoke` ends a paired browser's or a Telegram Mini App's session.
 */
export async function browsersCommand(args: readonly string[], io: BrowsersIo): Promise<number> {
  const [verb, value, ...extra] = args
  const needsValue = verb === 'approve' || verb === 'revoke'
  if (
    (verb !== 'list' && !needsValue) ||
    extra.length > 0 ||
    (needsValue ? value === undefined || value.startsWith('-') : value !== undefined)
  )
    throw new UsageError('loopclaw browsers: expected list, approve <code> or revoke <id>')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { url, token } = readControlClientSettings(env)
  const base = `${url.replace(/^ws:/, 'http:').replace(/\/control$/, '')}${BROWSERS_PATH}`
  const send = io.fetch ?? fetch
  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    try {
      return await send(`${base}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
      })
    } catch (error) {
      throw new LoopClawConfigError(`cannot reach the instance at ${base}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const refused = async (response: Response, what: string): Promise<never> => {
    if (response.status === 401) throw new LoopClawConfigError(`the instance refused the control token (HTTP 401): check LOOPCLAW_CONTROL_TOKEN`)
    // A body that is not JSON comes from a route other than the browsers route.
    const body = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown }
    if (response.status === 404 && body.error === undefined)
      throw new LoopClawConfigError('the instance has no browser access: set LOOPCLAW_BROWSER_PAIRING=on or LOOPCLAW_TELEGRAM_MINI_APP_URL')
    const reason = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : `HTTP ${response.status}`
    throw new LoopClawConfigError(`the instance refused to ${what}: ${reason}`)
  }
  if (verb === 'list') {
    const response = await call('')
    if (!response.ok) return refused(response, 'list browsers')
    const { sessions, pending } = (await response.json()) as { sessions: ListedSession[]; pending: ListedPending[] }
    const lines = [
      ...sessions.map((s) => `${s.id}  ${s.kind}  ${s.label}  until ${when(s.expiresAt)}\n`),
      ...pending.map((p) => `waiting  ${p.label}  ${p.approved ? 'approved, not yet claimed' : `code expires ${when(p.expiresAt)}`}\n`),
    ]
    io.stdout.write(lines.length === 0 ? 'no browser is paired or waiting\n' : lines.join(''))
    return 0
  }
  if (verb === 'approve') {
    const response = await call('/approve', { method: 'POST', body: JSON.stringify({ code: value }) })
    if (!response.ok) return refused(response, 'approve that code')
    const { label } = (await response.json()) as { label: string }
    io.stdout.write(`Paired ${label}\n`)
    return 0
  }
  const response = await call(`/${encodeURIComponent(value ?? '')}`, { method: 'DELETE' })
  if (!response.ok) return refused(response, `revoke ${value ?? ''}`)
  io.stdout.write(`Revoked ${value ?? ''}\n`)
  return 0
}
