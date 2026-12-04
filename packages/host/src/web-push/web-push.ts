import { createHash } from 'node:crypto'

import { encryptWebPushPayload, MAX_WEB_PUSH_PLAINTEXT_BYTES } from './crypto.js'
import { WebPushError } from './errors.js'
import { openVapidIdentity, type VapidIdentity } from './identity.js'
import {
  openWebPushSubscriptions,
  type StoredWebPushSubscription,
  type WebPushSubscriptions,
} from './subscriptions.js'

/** What a notification shows, as the service worker of `webPushServiceWorker` reads it. */
export interface WebPushMessage {
  readonly title: string
  readonly body?: string
  /** A notification with the same tag replaces the one shown before. */
  readonly tag?: string
  /** Alert again when this replaces a notification with the same tag. Needs `tag`. */
  readonly renotify?: boolean
  /** Where a click leads, resolved against the worker's scope and kept inside it. */
  readonly url?: string
}

/** RFC 8030 section 5.3. */
export type WebPushUrgency = 'very-low' | 'low' | 'normal' | 'high'

export interface WebPushSendOptions {
  /** One of the categories the push was created with: only browsers that chose it receive it. */
  readonly category: string
  /** How long the push service keeps the message for a browser that is offline, in seconds. */
  readonly ttlSeconds: number
  readonly urgency?: WebPushUrgency
  /** Replaces an undelivered message with the same topic. Default: derived from the message's tag. */
  readonly topic?: string
  /** Send to this endpoint only, whatever its categories (a test of one browser). */
  readonly endpoint?: string
}

/** What one browser's push service answered. */
export interface WebPushDelivery {
  readonly subscriptionId: string
  /** `expired`: the service answered 404 or 410 and the subscription was removed. */
  readonly outcome: 'delivered' | 'expired' | 'failed'
  /** The last HTTP status, absent when the request never got an answer. */
  readonly status?: number
  readonly attempts: number
}

export interface WebPushRetry {
  /** Tries per browser, the first one included. Default 3. */
  readonly maxAttempts?: number
  /** The first wait after a 429 or 5xx without `Retry-After`, doubled after each. Default 1000. */
  readonly baseDelayMs?: number
  /** A longer wait (a `Retry-After` of minutes) gives up instead. Default 30000. */
  readonly maxDelayMs?: number
}

export interface WebPushOptions {
  /** The VAPID key file (see `openVapidIdentity`). Read on first use, created then when missing. */
  readonly keyFile: string
  /** The subscriptions file (see `openWebPushSubscriptions`). */
  readonly subscriptionsFile: string
  /** A `mailto:` or `https:` contact the push services can reach the operator at. */
  readonly subject: string
  /** The kinds of notification a browser can choose among, e.g. `approvals`. */
  readonly categories: readonly string[]
  readonly maxSubscriptions?: number
  readonly retry?: WebPushRetry
  /** One request's limit. Default 10000 ms. */
  readonly timeoutMs?: number
  /** Default: the global fetch. Tests and proxies pass their own. */
  readonly fetch?: typeof fetch
  readonly now?: () => number
  readonly sleep?: (ms: number) => Promise<void>
  /** Told of each failed delivery, one line: the push service's origin, the status, never the endpoint path. */
  readonly report?: (line: string) => void
}

export interface WebPush {
  /** The VAPID public key a browser subscribes with (`applicationServerKey`). Creates the key file on first call. */
  publicKey(): string
  readonly subscriptions: WebPushSubscriptions
  readonly categories: readonly string[]
  /** Encrypt `message` for each browser that chose `options.category` and post it to its push service. */
  send(message: WebPushMessage, options: WebPushSendOptions): Promise<WebPushDelivery[]>
}

const URGENCIES: readonly string[] = ['very-low', 'low', 'normal', 'high']
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/

/** Seconds or an HTTP date, as milliseconds from `now`; undefined when absent or unreadable. */
function retryAfterMs(value: string | null, now: number): number | undefined {
  if (value === null || value.trim() === '') return undefined
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? undefined : Math.max(0, at - now)
}

const retryable = (status: number): boolean => status === 429 || status >= 500

/**
 * Web Push from the application server (RFC 8030, 8291 and 8292) with no dependency beyond
 * `node:crypto`: the VAPID identity in a 0600 file, the subscriptions in another, and a sender that
 * removes a subscription its push service answers 404 or 410 for and retries 429, 5xx and network
 * failures with backoff (honouring `Retry-After`) for as long as the message's TTL allows.
 */
export function createWebPush(options: WebPushOptions): WebPush {
  const categories = [...options.categories]
  if (
    categories.length === 0 ||
    new Set(categories).size !== categories.length ||
    categories.some((c) => !/^[a-z][a-z0-9-]*$/.test(c))
  )
    throw new WebPushError(
      'invalid_option',
      'categories must be distinct lowercase names, at least one',
    )
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const fetchImpl = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxAttempts = options.retry?.maxAttempts ?? 3
  const baseDelayMs = options.retry?.baseDelayMs ?? 1000
  const maxDelayMs = options.retry?.maxDelayMs ?? 30_000
  const subscriptions = openWebPushSubscriptions({
    file: options.subscriptionsFile,
    categories,
    ...(options.maxSubscriptions === undefined
      ? {}
      : { maxSubscriptions: options.maxSubscriptions }),
    now,
  })
  let identity: VapidIdentity | undefined
  const vapid = (): VapidIdentity =>
    (identity ??= openVapidIdentity({ file: options.keyFile, subject: options.subject }))

  async function deliver(
    subscription: StoredWebPushSubscription,
    body: Buffer,
    headers: Record<string, string>,
    ttlMs: number,
  ): Promise<WebPushDelivery> {
    const origin = new URL(subscription.endpoint).origin
    let waited = 0
    let status: number | undefined
    for (let attempt = 1; ; attempt += 1) {
      let retryAfter: number | undefined
      let failure = ''
      try {
        const response = await fetchImpl(subscription.endpoint, {
          method: 'POST',
          headers: { ...headers, authorization: vapid().authorization(origin, now()) },
          body: new Uint8Array(body),
          signal: AbortSignal.timeout(timeoutMs),
        })
        status = response.status
        // The body is never read: a push service's error text can echo the endpoint.
        await response.body?.cancel()
        if (status >= 200 && status < 300)
          return {
            subscriptionId: subscription.id,
            outcome: 'delivered',
            status,
            attempts: attempt,
          }
        if (status === 404 || status === 410) {
          await subscriptions.removeIfCurrent(subscription)
          options.report?.(
            `web push: ${origin} answered ${status}; subscription ${subscription.id} removed`,
          )
          return { subscriptionId: subscription.id, outcome: 'expired', status, attempts: attempt }
        }
        failure = `answered ${status}`
        if (!retryable(status)) {
          options.report?.(
            `web push: ${origin} ${failure} for subscription ${subscription.id}; not retried`,
          )
          return { subscriptionId: subscription.id, outcome: 'failed', status, attempts: attempt }
        }
        retryAfter = retryAfterMs(response.headers.get('retry-after'), now())
      } catch (error) {
        status = undefined
        failure = `could not be reached (${error instanceof Error ? error.name : 'error'})`
      }
      const delay = retryAfter ?? baseDelayMs * 2 ** (attempt - 1)
      if (attempt >= maxAttempts || delay > maxDelayMs || waited + delay > ttlMs) {
        options.report?.(
          `web push: ${origin} ${failure} for subscription ${subscription.id} after ${attempt} attempt(s)`,
        )
        return {
          subscriptionId: subscription.id,
          outcome: 'failed',
          ...(status === undefined ? {} : { status }),
          attempts: attempt,
        }
      }
      waited += delay
      await sleep(delay)
    }
  }

  return {
    publicKey: () => vapid().publicKey,
    subscriptions,
    categories,
    async send(message, sendOptions) {
      if (!categories.includes(sendOptions.category))
        throw new WebPushError(
          'invalid_option',
          `category must be one of: ${categories.join(', ')}`,
        )
      if (!Number.isSafeInteger(sendOptions.ttlSeconds) || sendOptions.ttlSeconds < 0)
        throw new WebPushError('invalid_option', 'ttlSeconds must be a whole number of seconds')
      const urgency = sendOptions.urgency ?? 'normal'
      if (!URGENCIES.includes(urgency))
        throw new WebPushError('invalid_option', `urgency must be one of: ${URGENCIES.join(', ')}`)
      const topic =
        sendOptions.topic ??
        (message.tag === undefined
          ? undefined
          : createHash('sha256').update(message.tag).digest('base64url').slice(0, 32))
      if (topic !== undefined && !TOPIC.test(topic))
        throw new WebPushError('invalid_option', 'topic must be 1 to 32 base64url characters')
      const plaintext = Buffer.from(JSON.stringify(message), 'utf8')
      if (plaintext.length > MAX_WEB_PUSH_PLAINTEXT_BYTES)
        throw new WebPushError(
          'payload_too_large',
          `the message is ${plaintext.length} bytes as JSON; one push record holds ${MAX_WEB_PUSH_PLAINTEXT_BYTES}`,
        )
      const targets = subscriptions
        .list()
        .filter((entry) =>
          sendOptions.endpoint === undefined
            ? entry.categories.includes(sendOptions.category)
            : entry.endpoint === sendOptions.endpoint,
        )
      const bodies = targets.map((entry) => encryptWebPushPayload(plaintext, entry.keys))
      if (targets.length > 0) vapid()
      const headers: Record<string, string> = {
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(sendOptions.ttlSeconds),
        urgency,
        ...(topic === undefined ? {} : { topic }),
      }
      return Promise.all(
        targets.map((entry, index) =>
          deliver(entry, bodies[index] ?? Buffer.alloc(0), headers, sendOptions.ttlSeconds * 1000),
        ),
      )
    },
  }
}
