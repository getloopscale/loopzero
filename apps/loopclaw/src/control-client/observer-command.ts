import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { BROWSER_OBSERVER_PATH } from '../sandbox/browser-observer.js'
import { readControlClientSettings } from './settings.js'

interface ObserverIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: { write: (text: string) => unknown }
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

// The first request may build the observer image, which takes minutes on a cold Docker cache.
const ANSWER_TIMEOUT_MS = 900_000

/**
 * `observer`: asks the running instance's `/control/browser-observer`, with the control token, for a
 * URL that opens the sandboxed browser in noVNC, and prints it with when it stops being accepted.
 */
export async function observerCommand(args: readonly string[], io: ObserverIo): Promise<number> {
  if (args.length > 0) throw new UsageError('loopclaw observer: takes no arguments')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { url, token } = readControlClientSettings(env)
  const endpoint = `${url.replace(/^ws:/, 'http:').replace(/\/control$/, '')}${BROWSER_OBSERVER_PATH}`
  let response: Response
  try {
    response = await (io.fetch ?? fetch)(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    })
  } catch (error) {
    throw new LoopClawConfigError(`cannot reach the instance at ${endpoint}: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (response.status === 401) throw new LoopClawConfigError('the instance refused the control token (HTTP 401): check LOOPCLAW_CONTROL_TOKEN')
  const body = (await response.json().catch(() => ({}))) as { url?: unknown; expiresAt?: unknown; viewOnly?: unknown; message?: unknown }
  if (response.status === 404 && body.message === undefined)
    throw new LoopClawConfigError('the instance has no browser observer: set LOOPCLAW_BROWSER_OBSERVER=on')
  if (!response.ok || typeof body.url !== 'string' || typeof body.expiresAt !== 'number')
    throw new LoopClawConfigError(`the instance refused an observer URL: ${typeof body.message === 'string' ? body.message : `HTTP ${String(response.status)}`}`)
  const until = new Date(body.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z')
  io.stdout.write(`${body.url}\n${body.viewOnly === false ? 'control' : 'view-only'}, opens once, until ${until}, from this machine only (127.0.0.1)\n`)
  return 0
}
