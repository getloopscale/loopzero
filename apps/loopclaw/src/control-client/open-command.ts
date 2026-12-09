import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { BROWSERS_PATH } from '../control-plane/browsers-route.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import type { Runner } from '../run-command.js'
import { WEBCHAT_ROUTE } from '../webchat/paths.js'
import { readControlClientSettings } from './settings.js'

interface OpenIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: { write: (text: string) => unknown }
  readonly stderr: { write: (text: string) => unknown }
  /** Starts the desktop's URL opener. */
  readonly runner: Runner
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
  /** Default: `process.platform`. */
  readonly platform?: NodeJS.Platform
}

const ANSWER_TIMEOUT_MS = 10_000

/** The command that hands `url` to the desktop's default browser, by platform. */
function opener(platform: NodeJS.Platform, url: string): { command: string; args: string[] } {
  if (platform === 'darwin') return { command: 'open', args: [url] }
  // `start` treats its first quoted argument as the window title, hence the empty one.
  if (platform === 'win32') return { command: 'cmd', args: ['/c', 'start', '""', url] }
  return { command: 'xdg-open', args: [url] }
}

/**
 * `loopclaw open [--no-browser]` (getloopscale/loopzero#60): mint a one-use sign-in link on the
 * running instance's `/control/browsers/link`, with the control token, print it, and open it in the
 * desktop's browser. The link carries a ticket that works once and for five minutes, never a token;
 * the page spends it, drops it from the address bar and keeps a session cookie of its own.
 */
export async function openCommand(args: readonly string[], io: OpenIo): Promise<number> {
  const launch = !args.includes('--no-browser')
  if (args.some((arg) => arg !== '--no-browser')) throw new UsageError('loopclaw open: expected no argument but --no-browser')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { url, token } = readControlClientSettings(env)
  const origin = url.replace(/^ws:/, 'http:').replace(/\/control$/, '')
  let response: Response
  try {
    response = await (io.fetch ?? fetch)(`${origin}${BROWSERS_PATH}/link`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS),
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new LoopClawConfigError(`cannot reach the instance at ${origin} (${reason}); start it with: loopclaw start`)
  }
  if (response.status === 401) throw new LoopClawConfigError('the instance refused the control token (HTTP 401): check LOOPCLAW_CONTROL_TOKEN')
  // No JSON body: a route other than the browsers route answered, so browser access is off.
  const body = (await response.json().catch(() => ({}))) as { ticket?: unknown; message?: unknown }
  if (!response.ok || typeof body.ticket !== 'string') {
    if (response.status === 404)
      throw new LoopClawConfigError('the instance has no sign-in links: they need WebChat on and LOOPCLAW_STATE_DIR, as loopclaw onboard writes them')
    throw new LoopClawConfigError(`the instance refused a sign-in link: ${typeof body.message === 'string' ? body.message : `HTTP ${response.status}`}`)
  }
  const link = `${origin}${WEBCHAT_ROUTE}#signin=${body.ticket}`
  io.stdout.write(`Open this link to sign in to LoopClaw. It works once, within five minutes:\n${link}\n`)
  if (!launch) return 0
  const { command, args: openerArgs } = opener(io.platform ?? process.platform, link)
  const ran = await io.runner(command, openerArgs)
  // No desktop (a server over SSH): the printed link is the way in.
  if (ran.code !== 0) io.stderr.write(`loopclaw: could not open a browser (${command} exited ${ran.code}); open the link above by hand\n`)
  return 0
}
