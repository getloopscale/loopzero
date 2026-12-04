/* eslint-disable security/detect-non-literal-fs-filename --
 * The one file read and written here is the path the owner passed to `openWebPushSubscriptions`,
 * never a value from a request.
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import { readSubscriptionKeys, type WebPushSubscriptionKeys } from './crypto.js'
import { WebPushError } from './errors.js'

/** What a browser sends to subscribe: its `PushSubscription.toJSON()`, a label and its categories. */
export interface WebPushSubscriptionInput {
  readonly endpoint: string
  readonly keys: WebPushSubscriptionKeys
  /** What the owner sees in a list: the browser's own description. At most 80 characters are kept. */
  readonly label?: string
  /** The categories this browser receives; default every category the store knows. */
  readonly categories?: readonly string[]
}

/** One subscription as it is kept. The endpoint is a capability URL: it never leaves the server. */
export interface StoredWebPushSubscription {
  /** Stable for one endpoint: the first 16 hex digits of its SHA-256. */
  readonly id: string
  readonly endpoint: string
  readonly keys: WebPushSubscriptionKeys
  readonly label?: string
  readonly categories: readonly string[]
  /** Epoch milliseconds of the first subscription of this endpoint. */
  readonly createdAt: number
}

export interface WebPushSubscriptions {
  list(): readonly StoredWebPushSubscription[]
  find(endpoint: string): StoredWebPushSubscription | undefined
  /** Add a browser, or renew the keys of one already kept (same endpoint, same id). */
  save(input: WebPushSubscriptionInput): Promise<StoredWebPushSubscription>
  /** Change which categories one browser receives; `undefined` when it is not subscribed. */
  setCategories(
    endpoint: string,
    categories: readonly string[],
  ): Promise<StoredWebPushSubscription | undefined>
  remove(endpoint: string): Promise<boolean>
  /** Remove `subscription` only if the record kept is still that one: a renewal in between wins. */
  removeIfCurrent(subscription: StoredWebPushSubscription): Promise<boolean>
}

export interface WebPushSubscriptionsOptions {
  /** The JSON file, written atomically with mode 0600. */
  readonly file: string
  /** Every category a browser may choose. */
  readonly categories: readonly string[]
  /** At most this many browsers; one more is refused. Default 64. */
  readonly maxSubscriptions?: number
  readonly now?: () => number
}

interface StoreFile {
  readonly version: 1
  readonly subscriptions: readonly StoredWebPushSubscription[]
}

const MAX_ENDPOINT_LENGTH = 2048
const MAX_LABEL_LENGTH = 80

const idOf = (endpoint: string): string =>
  createHash('sha256').update(endpoint, 'utf8').digest('hex').slice(0, 16)

/** An endpoint a push service gave a browser: an absolute HTTPS URL without credentials. */
function checkEndpoint(endpoint: unknown): string {
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT_LENGTH)
    throw new WebPushError(
      'invalid_subscription',
      `endpoint must be a URL of at most ${MAX_ENDPOINT_LENGTH} characters`,
    )
  let url: URL
  try {
    url = new URL(endpoint)
  } catch (error) {
    throw new WebPushError('invalid_subscription', 'endpoint must be an absolute URL', {
      cause: error,
    })
  }
  if (url.protocol !== 'https:')
    throw new WebPushError('invalid_subscription', 'endpoint must be an https: URL')
  if (url.username !== '' || url.password !== '')
    throw new WebPushError('invalid_subscription', 'endpoint must not carry credentials')
  return endpoint
}

function checkCategories(
  given: readonly string[] | undefined,
  known: readonly string[],
): readonly string[] {
  if (given === undefined) return [...known]
  if (
    !Array.isArray(given) ||
    given.some((category) => typeof category !== 'string' || !known.includes(category))
  )
    throw new WebPushError(
      'invalid_subscription',
      `categories must be a list of: ${known.join(', ')}`,
    )
  return known.filter((category) => given.includes(category))
}

const cleanLabel = (label: unknown): string | undefined => {
  if (label === undefined) return undefined
  if (typeof label !== 'string')
    throw new WebPushError('invalid_subscription', 'label must be a string')
  const flat = label.replace(/\s+/g, ' ').trim().slice(0, MAX_LABEL_LENGTH)
  return flat === '' ? undefined : flat
}

function load(file: string): StoredWebPushSubscription[] {
  if (!existsSync(file)) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new WebPushError('store_file', `${file} is not a Web Push subscriptions file`, {
      cause: error,
    })
  }
  const body = (typeof parsed === 'object' ? parsed : null) as Partial<StoreFile> | null
  if (body?.version !== 1 || !Array.isArray(body.subscriptions))
    throw new WebPushError('store_file', `${file} is not a Web Push subscriptions file`)
  return [...(body.subscriptions as readonly StoredWebPushSubscription[])]
}

/**
 * The browsers that subscribed, kept in one JSON file. Writes are atomic (temporary file and
 * rename) with mode 0600, one at a time in the order asked. Every endpoint and key is checked before
 * it is kept: `WebPushError` `invalid_subscription` otherwise. A file that is not a subscriptions file
 * is refused with `store_file` and left as it is.
 */
export function openWebPushSubscriptions(
  options: WebPushSubscriptionsOptions,
): WebPushSubscriptions {
  const { file, categories: known } = options
  const now = options.now ?? Date.now
  const max = options.maxSubscriptions ?? 64
  const dir = dirname(file)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dir, 0o700)
  }
  let subscriptions = load(file)
  let changes: Promise<unknown> = Promise.resolve()

  /** One change at a time, each from the list the previous one saved. A failed save changes nothing. */
  const change = <R>(
    next: (current: StoredWebPushSubscription[]) => {
      list?: StoredWebPushSubscription[]
      result: R
    },
  ): Promise<R> => {
    const run = changes.then(async () => {
      const { list, result } = next([...subscriptions])
      if (list !== undefined) {
        const body: StoreFile = { version: 1, subscriptions: list }
        await replaceFileAtomic(file, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 })
        subscriptions = list
      }
      return result
    })
    changes = run.catch(() => undefined)
    return run
  }

  return {
    list: () => [...subscriptions],
    find: (endpoint) => subscriptions.find((entry) => entry.endpoint === endpoint),
    async save(input) {
      const endpoint = checkEndpoint(input.endpoint)
      // The input comes from a browser through a method: its shape is checked here, not trusted.
      const keys: unknown = input.keys
      if (typeof keys !== 'object' || keys === null)
        throw new WebPushError('invalid_subscription', 'keys must hold p256dh and auth')
      readSubscriptionKeys(input.keys)
      const label = cleanLabel(input.label)
      const record: StoredWebPushSubscription = {
        id: idOf(endpoint),
        endpoint,
        keys: { p256dh: input.keys.p256dh, auth: input.keys.auth },
        ...(label === undefined ? {} : { label }),
        categories: checkCategories(input.categories, known),
        createdAt: now(),
      }
      return change((current) => {
        const held = current.find((entry) => entry.id === record.id)
        if (held === undefined && current.length >= max)
          throw new WebPushError(
            'too_many_subscriptions',
            `at most ${max} browsers may subscribe; unsubscribe one first`,
          )
        const kept: StoredWebPushSubscription =
          held === undefined ? record : { ...record, createdAt: held.createdAt }
        return { list: [...current.filter((entry) => entry.id !== record.id), kept], result: kept }
      })
    },
    async setCategories(endpoint, categories) {
      const chosen = checkCategories(categories, known)
      return change((current) => {
        const held = current.find((entry) => entry.endpoint === endpoint)
        if (held === undefined) return { result: undefined }
        const updated = { ...held, categories: chosen }
        return { list: current.map((entry) => (entry === held ? updated : entry)), result: updated }
      })
    },
    remove(endpoint) {
      return change((current) => {
        const kept = current.filter((entry) => entry.endpoint !== endpoint)
        return kept.length === current.length ? { result: false } : { list: kept, result: true }
      })
    },
    removeIfCurrent(subscription) {
      return change((current) => {
        const kept = current.filter(
          (entry) =>
            !(
              entry.id === subscription.id &&
              entry.keys.p256dh === subscription.keys.p256dh &&
              entry.keys.auth === subscription.keys.auth
            ),
        )
        return kept.length === current.length ? { result: false } : { list: kept, result: true }
      })
    },
  }
}
