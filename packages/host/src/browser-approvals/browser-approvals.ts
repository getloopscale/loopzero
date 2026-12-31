import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import {
  type BrowserGate,
  type BrowserGateOptions,
  type BrowserRequest,
  type HeldBrowserRequest,
  mayChangeSomething,
} from '../browser/request-gate.js'

/** What a person decided once and for all. */
export interface BrowserApprovalRules {
  /** Requests that go out without asking, as `POST example.com/search`. */
  readonly allow: readonly string[]
  /** Hosts that may keep a live connection, which cannot be held message by message. */
  readonly live: readonly string[]
}

/** A request that waits for a person. */
export interface BrowserApprovalRequest {
  readonly id: string
  /** `POST shop.example/orders`: the method and the address without its query. */
  readonly what: string
  readonly method: string
  readonly url: string
  /** The page that sends it. */
  readonly pageUrl: string
  /** The body as a person reads it, whatever the page packed it in. Text of a page: show it as text. */
  readonly content: string
}

/** Where a decision is kept. */
export interface BrowserApprovalRecord {
  /** Called once with the answer, before anything is sent. `false`: someone answered it already. */
  settle(send: boolean): Promise<boolean>
}

/** What pages tried to send by themselves, which was dropped without asking. */
export interface StoppedByItself {
  /** `POST shop.example/beacon`, or `LIVE shop.example` for a live connection. */
  readonly what: string
  readonly times: number
}

export interface BrowserApprovalsOptions {
  /** Where the rules live. `read` runs when the gate starts and before a change. */
  readonly rules: {
    read(): Promise<BrowserApprovalRules>
    write(rules: BrowserApprovalRules): Promise<void>
  }
  /**
   * Record a request and tell the person about it. When it fails the request is dropped. The body is
   * left out, because it can carry what a person typed. Default: nothing is recorded.
   */
  readonly record?: (
    request: Omit<BrowserApprovalRequest, 'content'>,
  ) => Promise<BrowserApprovalRecord>
  /** Whether a person has the browser now. What they do themselves is never held. */
  readonly personDrives?: () => boolean
  /** Told when `record` fails. Default: `console.error`. */
  readonly onError?: (error: unknown) => void
}

/** The approvals of one browser. */
export interface BrowserApprovals {
  /** The options for `startBrowserGate`. */
  gateOptions(): Promise<BrowserGateOptions & { liveHosts: readonly string[] }>
  /** Follow a gate that started. When it ends, nothing waits any more. */
  attach(gate: Pick<BrowserGate, 'setLiveHosts' | 'exited'>): void
  /** Call before a tool of the browser runs. Returns why it may not, for the model. */
  beforeTool(args: Readonly<Record<string, unknown>>): string | undefined
  /** Call after it ran. Waits for the person, and returns what they decided, for the model. */
  afterTool(): Promise<string[]>
  /** Call when someone asks the agent for something new: what was refused may be asked again. */
  newTurn(): void
  /** What waits now. */
  requests(): BrowserApprovalRequest[]
  /** The person's answer. `always`: the same request goes out from now on. `false`: it no longer waits. */
  answer(id: string, answer: { send: boolean; always?: boolean }): Promise<boolean>
  /** What was stopped because a page sent it by itself, the latest first. */
  stopped(): StoppedByItself[]
  /** Let `what` out from now on, as `stopped()` or `requests()` names it. */
  allow(what: string): Promise<void>
  /** Ask about `what` again. */
  askAgain(what: string): Promise<void>
}

interface Waiting {
  readonly request: HeldBrowserRequest
  readonly key: string
  /** Its record, once it is written. */
  readonly recorded: Promise<BrowserApprovalRecord>
  /** Tells the agent how it ended. */
  readonly tell: (outcome: string) => void
}

const NO_RECORD: BrowserApprovalRecord = { settle: () => Promise.resolve(true) }

/** How long after a tool ended what a page sends still counts as the doing of the agent. */
const AFTERMATH_MS = 10_000
/** A page often sends one thing after the other. */
const NEXT_REQUEST_MS = 1000
const MOST_STOPPED = 30
const LIVE = 'LIVE '
const WEB_ADDRESS = /^(?:https?:\/\/|about:blank$)/i

const whatOf = ({ method, url }: BrowserRequest): string => {
  const { host, pathname } = new URL(url)
  return `${method} ${host}${pathname}`
}

/**
 * What a page measures about itself: anything `navigator.sendBeacon` sends, whose answer no page can
 * read, and the script Cloudflare adds to the sites behind it, whose path no site can use.
 */
const isMeasurement = ({ resourceType, url }: BrowserRequest): boolean =>
  resourceType === 'Ping' || new URL(url).pathname === '/cdn-cgi/rum'

function readable({ body, hasBody, headers }: BrowserRequest): string {
  if (body === undefined) {
    return hasBody ? 'It carries something the browser does not show, such as a file.' : ''
  }
  const type = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1]
  if (type?.includes('x-www-form-urlencoded') === true) {
    return [...new URLSearchParams(body)].map(([name, value]) => `${name}: ${value}`).join('\n')
  }
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    return body
  }
}

const listOf = (what: string): 'allow' | 'live' => (what.startsWith(LIVE) ? 'live' : 'allow')
const nameOf = (what: string): string => (what.startsWith(LIVE) ? what.slice(LIVE.length) : what)

/** What pages tried by themselves, and how often. The oldest gives way. */
class StoppedList {
  readonly #times = new Map<string, number>()

  add(what: string): void {
    const before = this.#times.get(what) ?? 0
    this.#times.delete(what)
    this.#times.set(what, before + 1)
    const oldest = this.#times.keys().next().value
    if (this.#times.size > MOST_STOPPED && oldest !== undefined) this.#times.delete(oldest)
  }

  remove(what: string): void {
    this.#times.delete(what)
  }

  latestFirst(): StoppedByItself[] {
    return [...this.#times].map(([what, times]) => ({ what, times })).reverse()
  }
}

class BrowserDesk implements BrowserApprovals {
  readonly #options: BrowserApprovalsOptions
  #rules: BrowserApprovalRules = { allow: [], live: [] }
  #changing: Promise<unknown> = Promise.resolve()
  #gate: Pick<BrowserGate, 'setLiveHosts'> | undefined
  /** Until when what a page sends counts as the doing of the agent. */
  #actingUntil = 0
  readonly #waiting = new Map<string, Waiting>()
  /** What is being answered, so that a second answer changes nothing. */
  readonly #answering = new Set<string>()
  /** What the agent has not been told yet. A person can answer before the click is over. */
  readonly #untold: Promise<string>[] = []
  /** What was refused in this turn, so a second try does not ask again. */
  readonly #refused = new Set<string>()
  readonly #stopped = new StoppedList()

  constructor(options: BrowserApprovalsOptions) {
    this.#options = options
  }

  async gateOptions(): Promise<BrowserGateOptions & { liveHosts: readonly string[] }> {
    this.#rules = await this.#options.rules.read()
    return {
      holds: (request) =>
        mayChangeSomething(request) &&
        this.#options.personDrives?.() !== true &&
        !this.#rules.allow.includes(whatOf(request)),
      onRequest: (request) => {
        this.#onRequest(request)
      },
      liveHosts: this.#rules.live,
      onLiveBlocked: ({ host }) => {
        this.#stopped.add(`${LIVE}${host}`)
      },
    }
  }

  attach(gate: Pick<BrowserGate, 'setLiveHosts' | 'exited'>): void {
    this.#gate = gate
    void gate.exited.then(() => {
      if (this.#gate === gate) this.#gate = undefined
      for (const [id, { request, tell }] of this.#waiting) {
        this.#waiting.delete(id)
        tell(`${whatOf(request)}: it was not sent, because the browser closed.`)
      }
    })
  }

  beforeTool({ url }: Readonly<Record<string, unknown>>): string | undefined {
    // The other kinds of address reach the files and the settings of the browser itself.
    if (typeof url === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(url) && !WEB_ADDRESS.test(url)) {
      return 'The browser opens only http and https addresses.'
    }
    this.#actingUntil = Infinity
    return undefined
  }

  async afterTool(): Promise<string[]> {
    const outcomes: string[] = []
    try {
      while (this.#untold.length > 0) {
        outcomes.push(...(await Promise.all(this.#untold.splice(0))))
        await sleep(NEXT_REQUEST_MS)
      }
    } finally {
      this.#actingUntil = Date.now() + AFTERMATH_MS
    }
    return outcomes
  }

  newTurn(): void {
    this.#refused.clear()
  }

  requests(): BrowserApprovalRequest[] {
    return [...this.#waiting].map(([id, { request }]) => ({
      id,
      what: whatOf(request),
      method: request.method,
      url: request.url,
      pageUrl: request.pageUrl,
      content: readable(request),
    }))
  }

  async answer(
    id: string,
    { send, always = false }: { send: boolean; always?: boolean },
  ): Promise<boolean> {
    const one = this.#waiting.get(id)
    if (one === undefined || this.#answering.has(id)) return false
    this.#answering.add(id)
    try {
      const record = await one.recorded
      // The browser may have closed while the record was written.
      if (!this.#waiting.has(id) || !(await record.settle(send))) return false
      if (send && always) await this.allow(whatOf(one.request))
      await this.#finish(one, send)
      this.#waiting.delete(id)
      return true
    } catch (error) {
      this.#waiting.delete(id)
      one.tell(
        `${whatOf(one.request)}: the browser failed while it was being answered. Look before trying again.`,
      )
      throw error
    } finally {
      this.#answering.delete(id)
    }
  }

  stopped(): StoppedByItself[] {
    return this.#stopped.latestFirst()
  }

  allow(what: string): Promise<void> {
    this.#stopped.remove(what)
    const list = listOf(what)
    return this.#change((now) => ({
      ...now,
      [list]: [...new Set([...now[list], nameOf(what)])],
    }))
  }

  askAgain(what: string): Promise<void> {
    const list = listOf(what)
    return this.#change((now) => ({
      ...now,
      [list]: now[list].filter((one) => one !== nameOf(what)),
    }))
  }

  #onRequest(request: HeldBrowserRequest): void {
    const what = whatOf(request)
    const key = `${request.method} ${request.url} ${request.body ?? ''}`
    const byItself = isMeasurement(request) || Date.now() >= this.#actingUntil
    const twin = [...this.#waiting.values()].some((one) => one.key === key)
    if (!byItself && !twin && !this.#refused.has(key)) {
      this.#ask(request, what, key)
      return
    }
    if (byItself) this.#stopped.add(what)
    else if (!twin) {
      this.#untold.push(
        Promise.resolve(`${what}: the owner already said no to this, and nothing was sent.`),
      )
    }
    void request.drop()
  }

  #ask(request: HeldBrowserRequest, what: string, key: string): void {
    const { record, onError = console.error } = this.#options
    const id = randomUUID()
    const { method, url, pageUrl } = request
    const recorded = record?.({ id, what, method, url, pageUrl }) ?? Promise.resolve(NO_RECORD)
    this.#untold.push(
      new Promise<string>((resolve) => {
        this.#waiting.set(id, { request, key, recorded, tell: resolve })
      }),
    )
    recorded.catch((error: unknown) => {
      onError(error)
      const one = this.#waiting.get(id)
      this.#waiting.delete(id)
      void request.drop()
      one?.tell(`${what}: it was not sent, because the app could not ask the owner.`)
    })
  }

  async #finish({ request, key, tell }: Waiting, send: boolean): Promise<void> {
    const what = whatOf(request)
    if (!send) {
      this.#refused.add(key)
      await request.drop()
      tell(
        `${what}: the owner said no, and nothing was sent. Do not look for another way to send it now, and go on with the rest of the work. When the owner asks for it again in a new message, do it again: they decide each time.`,
      )
      return
    }
    const { sent, status } = await request.send()
    const answer =
      status === undefined ? 'The site did not answer.' : `It answered ${String(status)}.`
    tell(
      sent
        ? `${what}: the owner approved it and it was sent once. ${answer}`
        : `${what}: the owner approved it, but the page had already given it up, so nothing was sent.`,
    )
  }

  /** One change at a time, on what is stored: another process may have changed it. */
  #change(next: (now: BrowserApprovalRules) => BrowserApprovalRules): Promise<void> {
    const run = async (): Promise<void> => {
      const changed = next(await this.#options.rules.read())
      await this.#options.rules.write(changed)
      this.#rules = changed
      await this.#gate?.setLiveHosts(changed.live)
    }
    const mine = this.#changing.then(run, run)
    this.#changing = mine.catch(() => undefined)
    return mine
  }
}

/** Hold what the pages of one browser send until a person says yes, and tell the agent the outcome. */
export function createBrowserApprovals(options: BrowserApprovalsOptions): BrowserApprovals {
  return new BrowserDesk(options)
}
