/**
 * A gate between a browser and the network, outside the reach of whoever drives the browser: a request
 * that may change something on a server stays in the browser until it is let go.
 */

import { HostError } from '../host-error.js'

import { CdpConnection, type CdpMessage } from './cdp-session.js'
import type { BrowserConnection } from './shared-browser.js'

/** A request a page wants to make. */
export interface BrowserRequest {
  readonly url: string
  readonly method: string
  readonly headers: Readonly<Record<string, string>>
  /** Absent when there is none, and for one the browser does not show, such as a file being uploaded. */
  readonly body?: string
  readonly hasBody: boolean
  /** As CDP names it: `Document` for a form or a link, `Fetch`, `XHR`, `Ping`... */
  readonly resourceType: string
  /** The tab it comes from. A worker answers with an id of its own. */
  readonly targetId: string
  /** The address of the page or worker it comes from. */
  readonly pageUrl: string
}

/** How a request that was let go ended. */
export interface SentRequest {
  /** `false`: the page had given it up, so nothing was sent. */
  readonly sent: boolean
  /** What the server answered. Absent when it did not. */
  readonly status?: number
}

/** A request that waits. The first of `send` and `drop` counts. */
export interface HeldBrowserRequest extends BrowserRequest {
  /** Let it go, once. Resolves when the server answers. */
  send(): Promise<SentRequest>
  /** The page is told that it failed. */
  drop(): Promise<void>
}

/** A page that wanted a WebSocket to a host that is not allowed one. */
export interface BlockedLiveConnection {
  readonly host: string
  readonly targetId: string
  readonly pageUrl: string
}

export interface BrowserGateOptions {
  /** Called for each request `holds` picks. It waits until `send` or `drop` is called. */
  readonly onRequest: (request: HeldBrowserRequest) => void
  /** Which requests wait. The others go at once. Default {@link mayChangeSomething}. */
  readonly holds?: (request: BrowserRequest) => boolean
  /**
   * What a page sends over a WebSocket cannot be held, so a connection is refused unless its host
   * (`example.com`, with the port when it is not the usual one) is here.
   */
  readonly liveHosts?: readonly string[]
  readonly onLiveBlocked?: (blocked: BlockedLiveConnection) => void
}

export interface BrowserGate {
  /** Replace `liveHosts`. A page that is open sees it when it loads again. */
  setLiveHosts(hosts: readonly string[]): Promise<void>
  /** Resolves when the gate stops, with the browser or alone. */
  readonly exited: Promise<void>
  /** Drops the requests that wait, and holds no more. */
  close(): Promise<void>
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
const ACTIONS = new Set(
  'delete remove destroy erase publish send submit buy purchase pay donate subscribe unsubscribe confirm approve accept transfer cancel deactivate revoke'.split(
    ' ',
  ),
)
const STATIC_TYPES = new Set(['Stylesheet', 'Script', 'Font', 'Media', 'Manifest', 'TextTrack'])

/** An icon is often named after what its button does. */
const PICTURE = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)$/i

/**
 * Whether a request may do more than read: any method that is not `GET`, `HEAD` or `OPTIONS`, and a
 * `GET` whose address names an action, such as `/items/3/delete`, since some sites act on those.
 */
export function mayChangeSomething({ method, url, resourceType }: BrowserRequest): boolean {
  if (!SAFE_METHODS.has(method.toUpperCase())) return true
  if (method.toUpperCase() !== 'GET' || STATIC_TYPES.has(resourceType)) return false
  const { pathname, search } = new URL(url)
  if (resourceType === 'Image' && PICTURE.test(pathname)) return false
  let address = pathname + search
  try {
    address = decodeURIComponent(address)
  } catch {
    // A `%` that is not an escape. The address is read as it is.
  }
  const words = address.replaceAll(/([a-z])([A-Z])/g, '$1-$2').split(/[^A-Za-z]+/)
  return words.some((word) => ACTIONS.has(word.toLowerCase()))
}

const REPORT = '__loopzeroLiveBlocked'

/**
 * Runs in every page, frame and worker before its own code. The constructor every script finds, on the
 * prototype too, is the one that asks first. The other ways to send without a request are taken out. A
 * window that a script opens can be used at once, before the gate has it, so `open` prepares it.
 */
const liveGuard = (hosts: readonly string[]): string => `(() => {
  const allowed = new Set(${JSON.stringify(hosts)})
  const report = globalThis.${REPORT}
  delete globalThis.${REPORT}
  const { construct, apply } = Reflect
  const { URL, String, Object, Proxy } = globalThis
  const { hasOwn, defineProperty } = Object
  const has = allowed.has.bind(allowed)
  // A page may put its own in place, as some do, and cannot get the one below back.
  const lock = (on, name, value) => defineProperty(on, name, { value, writable: true, configurable: false })
  const guard = (realm) => {
    for (const name of ['WebTransport', 'WebSocketStream', 'RTCPeerConnection', 'webkitRTCPeerConnection'])
      delete realm[name]
    const Real = realm.WebSocket
    if (Real === undefined || hasOwn(Real, '${REPORT}')) return
    const Asking = new Proxy(Real, {
      construct(target, args, newTarget) {
        let url
        try { url = new URL(String(args[0]), realm.location?.href) } catch {}
        const made = newTarget === Asking ? target : newTarget
        if (url === undefined) return construct(target, args, made)
        if (has(url.host)) return construct(target, [url.href, ...args.slice(1)], made)
        try { report?.(url.host) } catch {}
        return construct(target, ['wss://blocked.invalid/'], made)
      },
    })
    lock(Real, '${REPORT}', true)
    lock(Real.prototype, 'constructor', Asking)
    lock(realm, 'WebSocket', Asking)
    for (const owner of [realm, realm.Document?.prototype]) {
      if (typeof owner?.open !== 'function') continue
      lock(owner, 'open', new Proxy(owner.open, {
        apply(target, self, args) {
          const opened = apply(target, self, args)
          // A window of another site refuses to be read, and cannot be used from here either.
          try { if (opened?.window === opened) guard(opened) } catch {}
          return opened
        },
      }))
    }
  }
  guard(globalThis)
})()`

interface Target {
  readonly targetId: string
  readonly type: string
  url: string
  /** The injected script, to replace it. Absent for a worker. */
  script?: string
}

interface Paused {
  readonly requestId: string
  readonly request: {
    readonly url: string
    readonly method: string
    readonly headers: Readonly<Record<string, string>>
    readonly hasPostData?: boolean
    readonly postDataEntries?: readonly { readonly bytes?: string }[]
  }
  readonly resourceType: string
  readonly responseStatusCode?: number
  readonly responseErrorReason?: string
  readonly redirectedRequestId?: string
}

/** Every kind of target but the browser itself and the tab around a page, which ask for nothing. */
const EVERY_TARGET = [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}]
/** What only shows inside a page. The browser already tells of the rest, which would be held twice. */
const TARGETS_IN_A_PAGE = ['page', 'service_worker', 'shared_worker']
  .map((type): object => ({ type, exclude: true }))
  .concat(EVERY_TARGET)
const PAGES = new Set(['page', 'iframe', 'webview', 'background_page', 'prerender'])
/** How long a server may take to answer a request that was let go before its end counts as unknown. */
const ANSWER_MS = 60_000

function bodyOf({ postDataEntries }: Paused['request']): string | undefined {
  if (postDataEntries?.some(({ bytes }) => bytes === undefined) !== false) return undefined
  return Buffer.concat(
    postDataEntries.map(({ bytes = '' }) => Buffer.from(bytes, 'base64')),
  ).toString('utf8')
}

class RequestGate {
  private readonly targets = new Map<string, Target>()
  /** What waits for the server's answer, by session and request. */
  private readonly answers = new Map<string, (answer: SentRequest) => void>()
  /** What nobody decided about yet. */
  private readonly undecided = new Set<HeldBrowserRequest>()
  /** What was let go, by session and request, with its host: a redirect inside it goes along. */
  private readonly released = new Map<string, string>()
  private guard: string

  constructor(
    private readonly browser: CdpConnection,
    private readonly options: BrowserGateOptions,
  ) {
    this.guard = liveGuard(options.liveHosts ?? [])
    browser.listen((message) => {
      this.receive(message)
    })
  }

  async start(): Promise<void> {
    // Without it, the address of a page stays the one it had when it opened.
    await this.browser.send('Target.setDiscoverTargets', { discover: true })
    await this.watchTargetsOf(undefined)
  }

  async setLiveHosts(hosts: readonly string[]): Promise<void> {
    this.guard = liveGuard(hosts)
    await Promise.all(
      [...this.targets].map(async ([sessionId, target]) => {
        const { script } = target
        if (script === undefined) return
        await this.guardPage(sessionId, target).catch(ignoreGone)
        await this.browser
          .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: script }, sessionId)
          .catch(ignoreGone)
      }),
    )
  }

  async close(): Promise<void> {
    await Promise.all([...this.undecided].map((held) => held.drop()))
    this.browser.close()
    await this.browser.closed
  }

  private async watchTargetsOf(sessionId: string | undefined): Promise<void> {
    await this.browser.send(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: sessionId === undefined ? EVERY_TARGET : TARGETS_IN_A_PAGE,
      },
      sessionId,
    )
  }

  private receive({ method, params, sessionId }: CdpMessage): void {
    if (method === 'Target.attachedToTarget') {
      const attached = params as { sessionId: string; targetInfo: Target }
      const { targetId, type, url } = attached.targetInfo
      const target = { targetId, type, url }
      this.targets.set(attached.sessionId, target)
      this.hold(attached.sessionId, target).catch((error: unknown) => {
        this.failed(attached.sessionId, target, error)
      })
    } else if (method === 'Target.detachedFromTarget') {
      this.targets.delete((params as { sessionId: string }).sessionId)
    } else if (method === 'Target.targetInfoChanged') {
      const { targetInfo } = params as { targetInfo: Target }
      for (const target of this.targets.values()) {
        if (target.targetId === targetInfo.targetId) target.url = targetInfo.url
      }
    }
    if (sessionId === undefined) return
    if (method === 'Fetch.requestPaused') this.paused(sessionId, params as Paused)
    else if (method === 'Runtime.bindingCalled') {
      const { name, payload } = params as { name: string; payload: string }
      const target = this.targets.get(sessionId)
      if (name === REPORT && target !== undefined) {
        const { targetId, url } = target
        this.options.onLiveBlocked?.({ host: payload, targetId, pageUrl: url })
      }
    }
  }

  /** A new target runs nothing, and asks the network for nothing, until the last of these. */
  private async hold(sessionId: string, target: Target): Promise<void> {
    const send = (method: string, params?: Record<string, unknown>): Promise<unknown> =>
      this.browser.send(method, params, sessionId)
    const isPage = PAGES.has(target.type)
    const ready: Promise<unknown>[] = [
      // Without it, a page that loads again has no binding.
      send('Runtime.enable'),
      send('Runtime.addBinding', { name: REPORT }),
      this.watchTargetsOf(sessionId),
    ]
    // What a dedicated worker asks for is held in the page it belongs to.
    if (target.type !== 'worker') {
      ready.push(send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }))
    }
    if (isPage) ready.push(this.guardPage(sessionId, target))
    else ready.push(send('Runtime.evaluate', { expression: this.guard }))
    // Chromium takes these in order, and answers some only once the target runs.
    ready.push(send('Runtime.runIfWaitingForDebugger'))
    await Promise.all(ready)
  }

  private async guardPage(sessionId: string, target: Target): Promise<void> {
    const [added] = await Promise.all([
      this.browser.send(
        'Page.addScriptToEvaluateOnNewDocument',
        { source: this.guard, runImmediately: true },
        sessionId,
      ),
      this.browser.send('Page.enable', {}, sessionId),
    ])
    target.script = (added as { identifier: string }).identifier
  }

  /** A target the gate cannot hold may not run. */
  private failed(sessionId: string, { targetId }: Target, error: unknown): void {
    if (!this.targets.has(sessionId) || isGone(error)) return
    this.browser.send('Target.closeTarget', { targetId }).catch(ignoreGone)
  }

  private paused(sessionId: string, paused: Paused): void {
    const { requestId, request, resourceType, redirectedRequestId } = paused
    const key = `${sessionId} ${requestId}`
    const go = (params?: Record<string, unknown>): Promise<unknown> =>
      this.browser.send('Fetch.continueRequest', { requestId, ...params }, sessionId)

    if (paused.responseStatusCode !== undefined || paused.responseErrorReason !== undefined) {
      const { responseStatusCode: status } = paused
      this.answers.get(key)?.({ sent: true, ...(status === undefined ? {} : { status }) })
      go().catch(ignoreGone)
      return
    }
    const target = this.targets.get(sessionId)
    const body = bodyOf(request)
    const asked: BrowserRequest = {
      url: request.url,
      method: request.method,
      headers: request.headers,
      ...(body === undefined ? {} : { body }),
      hasBody: request.hasPostData === true,
      resourceType,
      targetId: target?.targetId ?? '',
      pageUrl: target?.url ?? '',
    }
    const before = this.released.get(`${sessionId} ${redirectedRequestId ?? ''}`)
    const { host } = new URL(request.url)
    if (before === host || !(this.options.holds ?? mayChangeSomething)(asked)) {
      if (before === host) this.released.set(key, host)
      go().catch(ignoreGone)
      return
    }
    let decided: Promise<SentRequest> | undefined
    const release = async (): Promise<SentRequest> => {
      const answered = new Promise<SentRequest>((resolve) => {
        const timer = setTimeout(resolve, ANSWER_MS, { sent: true })
        timer.unref()
        this.answers.set(key, (answer) => {
          clearTimeout(timer)
          resolve(answer)
        })
      })
      this.released.set(key, host)
      try {
        await go({ interceptResponse: true })
        return await Promise.race([
          answered,
          this.browser.closed.then((): SentRequest => ({ sent: true })),
        ])
      } catch (error) {
        ignoreGone(error)
        return { sent: false }
      } finally {
        this.answers.delete(key)
      }
    }
    const refuse = async (): Promise<SentRequest> => {
      // A page whose form is refused stays as it is; `BlockedByClient` would replace it with an error.
      const errorReason = resourceType === 'Document' ? 'Aborted' : 'BlockedByClient'
      await this.browser
        .send('Fetch.failRequest', { requestId, errorReason }, sessionId)
        .catch(ignoreGone)
      return { sent: false }
    }
    const held: HeldBrowserRequest = {
      ...asked,
      send: () => {
        this.undecided.delete(held)
        decided ??= release()
        return decided
      },
      drop: async () => {
        this.undecided.delete(held)
        decided ??= refuse()
        await decided
      },
    }
    this.undecided.add(held)
    this.options.onRequest(held)
  }
}

/** The page, the worker or the browser went away meanwhile, and what it asked with it. */
const isGone = (error: unknown): boolean =>
  error instanceof HostError &&
  (error.code === 'browser_cdp_closed' ||
    /Invalid InterceptionId|Session with given id not found|No target with given id|Target closed|Inspected target navigated/i.test(
      error.message,
    ))

function ignoreGone(error: unknown): void {
  if (!isGone(error)) throw error
}

/**
 * Hold what the pages of a browser ask of the network. The gate attaches to every page, frame and worker
 * before it runs, beside whoever drives the browser, who can neither see nor remove it.
 *
 * Start it before an agent has the browser. An agent that can run programs next to the browser goes
 * around it. When this process dies, Chromium sends what was waiting: use a browser that ends with it.
 */
export async function startBrowserGate(
  connection: BrowserConnection,
  options: BrowserGateOptions,
): Promise<BrowserGate> {
  const browser = await CdpConnection.open(connection)
  const gate = new RequestGate(browser, options)
  try {
    await gate.start()
  } catch (error) {
    browser.close()
    throw error
  }
  return {
    setLiveHosts: (hosts) => gate.setLiveHosts(hosts),
    exited: browser.closed,
    close: () => gate.close(),
  }
}
