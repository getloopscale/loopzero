import type { BrowserAccess } from '../browser-access/routes.js'
import { readJsonBody } from '../http-body.js'
import type { SyntheticChannel, SyntheticInbound } from '../synthetic-channel/channel.js'
import { SyntheticChannelError } from '../synthetic-channel/errors.js'

import { LAB_CSS, LAB_JS, labHtml, SIGN_IN_JS, signInHtml } from './page.js'
import {
  localScenarioDriver,
  type QaRunReport,
  requireJudge,
  runScenarios,
  type ScenarioJudge,
} from './runner.js'
import { QaLabError, type ScenarioFile } from './scenario-file.js'

export interface QaLabOptions {
  /** The synthetic channel the lab shows and drives. */
  readonly channel: SyntheticChannel
  /**
   * Whether a request may use the lab (page, transcript, injection, runs). Every route but the
   * sign-in page and its stylesheet and script asks. Check a bearer token here.
   */
  readonly authorize: (request: Request) => boolean
  /**
   * Browser sessions from `loopzero-host/browser-access`, built with the same `basePath` as the lab.
   * A request carrying a live session is let in as `authorize` would; its pairing routes are served,
   * and a browser without a session gets a page that pairs it by code.
   */
  readonly access?: BrowserAccess
  /** The scenarios the lab lists and runs, read on every listing so an edited file is picked up. */
  readonly scenarios?: () => ScenarioFile | Promise<ScenarioFile>
  /** Answers the `judge` steps. Without it a run that has one is refused with a 400. */
  readonly judge?: ScenarioJudge
  /** The prefix of every route. Default: `/qa-lab`. */
  readonly basePath?: string
  /** The page title. Default: `QA Lab`. */
  readonly title?: string
  /** Told of every failed run and every error a route throws. */
  readonly onError?: (error: unknown) => void
}

/** What `GET <base>/api/run` answers. */
export type QaLabRunState =
  | { readonly state: 'idle'; readonly report?: QaRunReport; readonly error?: string }
  | { readonly state: 'running'; readonly runId: string }

export interface QaLab {
  /** Answers the lab's paths, `undefined` for any other. */
  handle(request: Request): Promise<Response | undefined>
  /** The state of the latest run started from the page. */
  runState(): QaLabRunState
}

const NO_STORE = { 'cache-control': 'no-store' }
const PAGE_HEADERS = {
  ...NO_STORE,
  'content-security-policy':
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
const MAX_BODY_BYTES = 65_536
const MAX_WAIT_MS = 25_000

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })
const asset = (body: string, type: string): Response =>
  new Response(body, { headers: { 'content-type': `${type}; charset=utf-8`, ...PAGE_HEADERS } })

/**
 * The QA Lab: a private debugging page over a synthetic channel. It shows every conversation as it
 * happens, injects a message as any sender, and runs the scenarios of a scenario file, showing each
 * step's result. Nothing in it is open: the page and its API need `authorize` or a browser session.
 *
 * Routes under `basePath`: `GET /` (the page), `GET /app.js`, `GET /app.css`, `GET /sign-in.js`,
 * `GET /api/next?after=&timeoutMs=` (transcript, long-poll), `POST /api/inbound`,
 * `GET /api/scenarios`, `POST /api/run {"scenarios": [...]}` (202; 409 while a run is going),
 * `GET /api/run` (the latest run's state and report).
 */
// eslint-disable-next-line max-lines-per-function -- one closure over the run in progress
export function createQaLab(options: QaLabOptions): QaLab {
  const base = options.basePath ?? '/qa-lab'
  if (!/^\/[A-Za-z0-9/_-]*[A-Za-z0-9_-]$/.test(base))
    throw new QaLabError('invalid_option', 'basePath must start with "/" and not end with one')
  const title = options.title ?? 'QA Lab'
  const report = (error: unknown): void => options.onError?.(error)
  let state: QaLabRunState = { state: 'idle' }
  const allowed = (request: Request): boolean =>
    options.authorize(request) || options.access?.sessionOf(request) !== undefined

  async function listScenarios(): Promise<Response> {
    if (options.scenarios === undefined) return json(200, { scenarios: [] })
    try {
      const file = await options.scenarios()
      return json(200, {
        scenarios: file.scenarios.map((scenario) => ({
          id: scenario.id,
          ...(scenario.title === undefined ? {} : { title: scenario.title }),
          steps: scenario.steps.length,
        })),
      })
    } catch (error) {
      if (!(error instanceof QaLabError)) throw error
      // A broken file is shown on the page, not hidden behind a 500.
      return json(200, { scenarios: [], error: error.message })
    }
  }

  // eslint-disable-next-line complexity -- each field of the request is checked and refused on its own
  async function startRun(request: Request): Promise<Response> {
    if (state.state === 'running')
      return json(409, { error: 'run_in_progress', runId: state.runId })
    if (options.scenarios === undefined)
      return json(404, { error: 'no_scenarios', message: 'no scenario file is configured' })
    const body = await readJsonBody(request, MAX_BODY_BYTES)
    if (!body.ok && body.reason === 'too_large') return json(413, { error: 'payload_too_large' })
    const ids = body.ok ? (body.value as { scenarios?: unknown } | null)?.scenarios : undefined
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')))
      return json(400, {
        error: 'invalid_request',
        message: 'scenarios must be a list of scenario ids',
      })
    let file: ScenarioFile
    try {
      file = await options.scenarios()
    } catch (error) {
      if (error instanceof QaLabError)
        return json(400, { error: error.code, message: error.message })
      throw error
    }
    const only = ids
    const runId = `lab${Date.now().toString(36)}`
    // Refused before the run starts, so an unknown id is the caller's 400 rather than a failed run.
    const unknown = (only ?? []).filter(
      (id) => !file.scenarios.some((scenario) => scenario.id === id),
    )
    if (unknown.length > 0)
      return json(400, {
        error: 'scenario_not_found',
        message: `no scenario with id ${unknown.join(', ')}`,
      })
    const selected = only === undefined || only.length === 0 ? undefined : new Set<string>(only)
    try {
      requireJudge(
        file.scenarios.filter((scenario) => selected?.has(scenario.id) ?? true),
        options.judge,
      )
    } catch (error) {
      return json(400, { error: 'judge_missing', message: (error as Error).message })
    }
    state = { state: 'running', runId }
    void runScenarios(file, localScenarioDriver(options.channel), {
      runId,
      ...(selected === undefined ? {} : { only: [...selected] }),
      ...(options.judge === undefined ? {} : { judge: options.judge }),
    }).then(
      (done) => (state = { state: 'idle', report: done }),
      (error: unknown) => {
        report(error)
        state = { state: 'idle', error: `the run failed: ${(error as Error).message}` }
      },
    )
    return json(202, { runId })
  }

  // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- a route table, one branch per route
  async function api(request: Request, route: string): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    if (route === '/api/next') {
      if (method !== 'GET') return json(405, { error: 'method_not_allowed' }, { allow: 'GET' })
      const after = url.searchParams.get('after') ?? '0'
      const wait = url.searchParams.get('timeoutMs') ?? '0'
      if (!/^\d{1,15}$/.test(after) || !/^\d{1,9}$/.test(wait))
        return json(400, {
          error: 'invalid_request',
          message: 'after and timeoutMs must be non-negative integers',
        })
      const entries = await options.channel.next({
        after: Number(after),
        timeoutMs: Math.min(Number(wait), MAX_WAIT_MS),
        signal: request.signal,
      })
      return json(200, { entries, last: entries.at(-1)?.seq ?? Number(after) })
    }
    if (route === '/api/inbound') {
      if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, { allow: 'POST' })
      const body = await readJsonBody(request, MAX_BODY_BYTES)
      if (!body.ok)
        return body.reason === 'too_large'
          ? json(413, { error: 'payload_too_large' })
          : json(400, { error: 'invalid_request', message: 'the body must be a JSON object' })
      try {
        const injected = options.channel.inject(body.value as SyntheticInbound)
        void injected.delivered
        return json(202, { messageId: injected.messageId, seq: injected.seq })
      } catch (error) {
        if (error instanceof SyntheticChannelError)
          return json(400, { error: 'invalid_request', message: error.message })
        throw error
      }
    }
    if (route === '/api/scenarios') {
      if (method !== 'GET') return json(405, { error: 'method_not_allowed' }, { allow: 'GET' })
      return listScenarios()
    }
    if (route === '/api/run') {
      if (method === 'GET') return json(200, state)
      if (method === 'POST') return startRun(request)
      return json(405, { error: 'method_not_allowed' }, { allow: 'GET, POST' })
    }
    return json(404, { error: 'not_found' })
  }

  // eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- the gates of a request in order, each an early response
  async function handle(request: Request): Promise<Response | undefined> {
    const { pathname } = new URL(request.url)
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return undefined
    const own = await options.access?.handle(request)
    if (own !== undefined) return own
    const route = pathname.slice(base.length)
    const method = request.method.toUpperCase()
    // The sign-in page's style and script hold no data, so a browser that is not signed in gets them.
    if (route === '/app.css' && method === 'GET') return asset(LAB_CSS, 'text/css')
    if (route === '/sign-in.js' && method === 'GET') return asset(SIGN_IN_JS, 'text/javascript')
    if (!allowed(request)) {
      if ((route === '' || route === '/') && method === 'GET')
        return new Response(
          signInHtml(
            title,
            base,
            options.access?.pairing === undefined ? undefined : options.access.paths.pair,
            options.access?.pairing === undefined ? undefined : options.access.paths.claim,
          ),
          {
            status: 401,
            headers: {
              'content-type': 'text/html; charset=utf-8',
              ...PAGE_HEADERS,
              'www-authenticate': 'Bearer',
            },
          },
        )
      return json(
        401,
        { error: 'unauthorized', message: 'a valid credential is required' },
        { 'www-authenticate': 'Bearer' },
      )
    }
    try {
      if ((route === '' || route === '/') && method === 'GET')
        return new Response(labHtml(title, base), {
          headers: { 'content-type': 'text/html; charset=utf-8', ...PAGE_HEADERS },
        })
      if (route === '/app.js' && method === 'GET') return asset(LAB_JS, 'text/javascript')
      if (route.startsWith('/api/')) return await api(request, route)
      return json(404, { error: 'not_found' })
    } catch (error) {
      report(error)
      return json(500, {
        error: 'internal_error',
        message: 'the lab could not answer; see the host log',
      })
    }
  }

  return { handle, runState: () => state }
}
