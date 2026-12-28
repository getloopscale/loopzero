import { randomBytes } from 'node:crypto'

import { startSandboxBrowserObserver } from 'loopzero-agents/sandbox-backends'
import type { IssuedObserverUrl, SandboxBrowserObserver } from 'loopzero-agents/sandbox-backends'
import type { DockerRunner } from 'loopzero-agents/sandbox'
import type { BrowserLauncher } from 'loopzero-host/browser'
import { bearerCheck } from 'loopzero-http/guards'

import type { PartialHandler } from '../control-plane/http-dispatch.js'
import { describeError, LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** Where the owner asks for a browser observer URL, behind the control token. */
export const BROWSER_OBSERVER_PATH = '/control/browser-observer'

/** The label LoopClaw puts on its observer containers. */
export const OBSERVER_CONTAINER_LABEL = 'loopclaw.browser-observer'

/** `LOOPCLAW_BROWSER_OBSERVER`: off, a view-only observer (`on`), or one the watcher may type and click in (`control`). */
export type BrowserObserverMode = 'off' | 'view' | 'control'

/**
 * Reads `LOOPCLAW_BROWSER_OBSERVER`: unset or `off` is off, `on` is view-only, `control` lets the
 * watcher act. Any other value is refused, and so is an observer without `LOOPCLAW_CONTROL_TOKEN`,
 * since the URL is handed out only on the control route.
 */
export function readBrowserObserverMode(env: Env): BrowserObserverMode {
  const raw = env.LOOPCLAW_BROWSER_OBSERVER?.trim() ?? ''
  if (raw === '' || raw === 'off') return 'off'
  if (raw !== 'on' && raw !== 'control')
    throw new LoopClawConfigError('LOOPCLAW_BROWSER_OBSERVER must be on, control or off', { variable: 'LOOPCLAW_BROWSER_OBSERVER' })
  if ((env.LOOPCLAW_CONTROL_TOKEN?.trim() ?? '') === '')
    throw new LoopClawConfigError('LOOPCLAW_BROWSER_OBSERVER needs LOOPCLAW_CONTROL_TOKEN: the observer URL is issued on the control route', {
      variable: 'LOOPCLAW_BROWSER_OBSERVER',
    })
  return raw === 'on' ? 'view' : 'control'
}

/** The instance's observer: started on the first URL asked for, then reused until the instance stops. */
export interface LoopClawBrowserObserver {
  readonly mode: Exclude<BrowserObserverMode, 'off'>
  /** A fresh single-connection URL; starts the container (building its image the first time) when none runs. */
  issueUrl(): Promise<IssuedObserverUrl & { readonly viewOnly: boolean }>
  /**
   * The shared browser's launcher: the same container's Chromium, through its CDP relay and token.
   * Closing what it returns leaves the container to `close`, which the instance's stop calls.
   */
  readonly launch: BrowserLauncher
  close(): Promise<void>
}

/** The observer of `mode`, or nothing when it is off. A failed start is retried by the next request. */
export function openBrowserObserver(
  mode: BrowserObserverMode,
  options: {
    readonly runner?: DockerRunner
    /** Where the browser keeps its logins between containers. */
    readonly profileDir: string
    readonly write: (line: string) => void
  },
): LoopClawBrowserObserver | undefined {
  if (mode === 'off') return undefined
  let starting: Promise<SandboxBrowserObserver> | undefined
  let closed = false
  const start = (): Promise<SandboxBrowserObserver> => {
    if (starting !== undefined) return starting
    const attempt = startSandboxBrowserObserver({
      name: `loopclaw-observer-${randomBytes(6).toString('hex')}`,
      labels: { [OBSERVER_CONTAINER_LABEL]: '1' },
      control: mode === 'control',
      profileDir: options.profileDir,
      ...(options.runner === undefined ? {} : { runner: options.runner }),
    }).then(
      (observer) => {
        options.write(`loopclaw: browser observer started (${observer.containerName}, ${observer.viewOnly ? 'view-only' : 'control'})`)
        // A container that ended by itself must not be handed out again; the next request starts one.
        void observer.exited.then(() => {
          if (starting !== attempt) return
          starting = undefined
          options.write(`loopclaw: browser observer ended (${observer.containerName}); the next use starts it again`)
          return observer.close()
        }).catch((error: unknown) => options.write(`loopclaw: browser observer cleanup failed (${describeError(error)})`))
        return observer
      },
      (error: unknown) => {
        starting = undefined
        throw error
      },
    )
    starting = attempt
    return attempt
  }
  return {
    mode,
    async issueUrl() {
      if (closed) throw new LoopClawConfigError('the browser observer is stopped')
      const observer = await start()
      return { ...observer.issueUrl(), viewOnly: observer.viewOnly }
    },
    launch: async () => {
      if (closed) throw new LoopClawConfigError('the browser observer is stopped')
      const { cdp, exited } = await start()
      return { endpoint: cdp.endpoint, headers: cdp.headers, exited, close: () => Promise.resolve() }
    },
    async close() {
      closed = true
      const running = starting
      starting = undefined
      if (running !== undefined) await (await running.catch(() => undefined))?.close()
    },
  }
}

/**
 * `POST /control/browser-observer` ahead of `next`, when a control token and an observer exist:
 * answers `{ url, expiresAt, viewOnly }`, or 502 with the reason when the container does not start.
 */
export function browserObserverFirst(
  token: string | undefined,
  observer: LoopClawBrowserObserver | undefined,
  next: PartialHandler | undefined,
): PartialHandler | undefined {
  if (token === undefined || observer === undefined) return next
  const accepts = bearerCheck(token)
  return async (request) => {
    if (new URL(request.url).pathname !== BROWSER_OBSERVER_PATH) return next?.(request)
    if (!accepts(request.headers.get('authorization') ?? undefined)) return Response.json({ error: 'unauthorized' }, { status: 401 })
    if (request.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { allow: 'POST' } })
    try {
      return Response.json(await observer.issueUrl(), { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      return Response.json({ error: 'observer_unavailable', message: describeError(error) }, { status: 502 })
    }
  }
}
