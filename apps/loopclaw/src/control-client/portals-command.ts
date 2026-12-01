import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { PORTALS_PATH } from '../portals/portal-wiring.js'
import { readControlClientSettings } from './settings.js'

interface PortalsIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: { write: (text: string) => unknown }
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

interface ListedPortal {
  readonly id: string
  readonly title: string
  readonly publicUrl: string
  readonly exposure: string
}

const ANSWER_TIMEOUT_MS = 10_000
const USAGE_TEXT = 'loopclaw portals: expected list, open <port> [--title <t>] [--path </p>], open --target <name> [...] or close <id>'

/** `open`'s arguments: the port (or `--target <name>`), then `--title` and `--path`. */
function openBody(args: readonly string[]): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  const rest = [...args]
  while (rest.length > 0) {
    const item = rest.shift() as string
    if (item === '--title' || item === '--path' || item === '--target') {
      const value = rest.shift()
      if (value === undefined || value.startsWith('--')) throw new UsageError(`loopclaw portals: ${item} expects a value`)
      body[item.slice(2)] = value
    } else if (/^\d{1,5}$/.test(item) && body.port === undefined) body.port = Number(item)
    else throw new UsageError(USAGE_TEXT)
  }
  if ((body.port === undefined) === (body.target === undefined)) throw new UsageError(USAGE_TEXT)
  return body
}

/**
 * `portals list | open <port> | open --target <name> | close <id>` (OC-147): the owner's side of
 * portals, on the running instance's `/control/portals`, with the control token. `open` prints the
 * one-time sign-in link to open in the browser.
 */
export async function portalsCommand(args: readonly string[], io: PortalsIo): Promise<number> {
  const [verb, ...rest] = args
  if (verb !== 'list' && verb !== 'open' && verb !== 'close') throw new UsageError(USAGE_TEXT)
  if (verb === 'list' && rest.length > 0) throw new UsageError(USAGE_TEXT)
  if (verb === 'close' && (rest.length !== 1 || rest[0]!.startsWith('-'))) throw new UsageError(USAGE_TEXT)
  const body = verb === 'open' ? openBody(rest) : undefined
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { url, token } = readControlClientSettings(env)
  const base = `${url.replace(/^ws:/, 'http:').replace(/\/control$/, '')}${PORTALS_PATH}`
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
    if (response.status === 401) throw new LoopClawConfigError('the instance refused the control token (HTTP 401): check LOOPCLAW_CONTROL_TOKEN')
    const answer = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown }
    // A body that is not the portals route's comes from a route that answers while portals are off.
    if (response.status === 404 && answer.error === undefined)
      throw new LoopClawConfigError('the instance has no portals: set LOOPCLAW_PORTALS to the loopback ports to allow')
    const reason = typeof answer.message === 'string' ? answer.message : typeof answer.error === 'string' ? answer.error : `HTTP ${response.status}`
    throw new LoopClawConfigError(`the instance refused to ${what}: ${reason}`)
  }
  if (verb === 'list') {
    const response = await call('')
    if (!response.ok) return refused(response, 'list portals')
    const { portals } = (await response.json()) as { portals: ListedPortal[] }
    io.stdout.write(
      portals.length === 0 ? 'no portal is open\n' : portals.map((p) => `${p.id}  ${p.title}  ${p.publicUrl}  ${p.exposure}\n`).join(''),
    )
    return 0
  }
  if (verb === 'open') {
    const response = await call('', { method: 'POST', body: JSON.stringify(body) })
    if (!response.ok) return refused(response, 'open that portal')
    const opened = (await response.json()) as { id: string; url: string; ticketExpiresAt: number; exposure: string }
    const until = new Date(opened.ticketExpiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z')
    io.stdout.write(`Opened ${opened.id} (${opened.exposure})\nOpen this link once, before ${until}:\n${opened.url}\n`)
    return 0
  }
  const id = rest[0]!
  const response = await call(`/${encodeURIComponent(id)}`, { method: 'DELETE' })
  if (!response.ok) return refused(response, `close ${id}`)
  io.stdout.write(`Closed ${id}\n`)
  return 0
}
