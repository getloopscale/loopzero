import {
  AdminRpcError,
  type AdminRpcMethod,
  adminRpcParams,
  adminRpcString,
} from '../admin-rpc/index.js'
import { WebPushError } from './errors.js'
import type { StoredWebPushSubscription } from './subscriptions.js'
import type { WebPush, WebPushMessage } from './web-push.js'

export interface WebPushMethodsOptions {
  /** What `push.web.test` sends. */
  readonly test: WebPushMessage
  /** How long a test waits at the push service for an offline browser. Default 60 s. */
  readonly testTtlSeconds?: number
}

/** A subscription as a page sees it: no endpoint and no key, which are the browser's to hold. */
const view = (entry: StoredWebPushSubscription) => ({
  id: entry.id,
  ...(entry.label === undefined ? {} : { label: entry.label }),
  categories: entry.categories,
  createdAt: entry.createdAt,
})

/** A refusal of the browser's input is the caller's mistake; anything else goes up as it is. */
async function asRequest<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof WebPushError && error.code === 'invalid_subscription')
      throw new AdminRpcError('INVALID_REQUEST', error.message, { cause: error })
    if (error instanceof WebPushError && error.code === 'too_many_subscriptions')
      throw new AdminRpcError('INVALID_REQUEST', error.message, { cause: error })
    throw error
  }
}

function categoriesOf(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string'))
    throw new AdminRpcError('INVALID_REQUEST', 'params.categories must be a list of names')
  return value as string[]
}

/**
 * The admin RPC methods a console page needs for Web Push, named as OpenClaw's Gateway names them:
 * `push.web.vapidPublicKey`, `push.web.subscribe`, `push.web.unsubscribe`, `push.web.test`, plus
 * `push.web.status` and `push.web.preferences.get`/`.set` for one browser's categories. Serve them
 * through `createAdminRpc`, behind the app's control token. No answer carries an endpoint or a key
 * other than the VAPID public key.
 */
export function webPushMethods(
  push: WebPush,
  options: WebPushMethodsOptions,
): Readonly<Record<string, AdminRpcMethod>> {
  const endpointOf = (
    params: unknown,
    keys: string[],
  ): { endpoint: string; given: Readonly<Record<string, unknown>> } => {
    const given = adminRpcParams(params, ['endpoint', ...keys])
    return { endpoint: adminRpcString(given, 'endpoint'), given }
  }
  const subscribed = (endpoint: string): StoredWebPushSubscription => {
    const entry = push.subscriptions.find(endpoint)
    if (entry === undefined) throw new AdminRpcError('NOT_FOUND', 'this browser is not subscribed')
    return entry
  }
  return {
    'push.web.vapidPublicKey': (params) => {
      adminRpcParams(params, [])
      return { vapidPublicKey: push.publicKey() }
    },
    'push.web.subscribe': (params) => {
      const { endpoint, given } = endpointOf(params, ['keys', 'label', 'categories'])
      const keys = given.keys
      if (typeof keys !== 'object' || keys === null || Array.isArray(keys))
        throw new AdminRpcError('INVALID_REQUEST', 'params.keys must hold p256dh and auth')
      const { p256dh, auth } = adminRpcParams(keys, ['p256dh', 'auth'])
      const categories = categoriesOf(given.categories)
      return asRequest(async () => {
        const saved = await push.subscriptions.save({
          endpoint,
          keys: { p256dh: p256dh as string, auth: auth as string },
          ...(typeof given.label === 'string' ? { label: given.label } : {}),
          ...(categories === undefined ? {} : { categories }),
        })
        return { subscriptionId: saved.id, categories: saved.categories }
      })
    },
    'push.web.unsubscribe': async (params) => {
      const { endpoint } = endpointOf(params, [])
      return { removed: await push.subscriptions.remove(endpoint) }
    },
    'push.web.status': (params) => {
      const given = adminRpcParams(params, ['endpoint'])
      const entry =
        given.endpoint === undefined
          ? undefined
          : push.subscriptions.find(adminRpcString(given, 'endpoint'))
      return {
        subscribed: entry !== undefined,
        count: push.subscriptions.list().length,
        categories: push.categories,
        ...(entry === undefined ? {} : { subscription: view(entry) }),
      }
    },
    'push.web.preferences.get': (params) => {
      const { endpoint } = endpointOf(params, [])
      return { categories: subscribed(endpoint).categories, available: push.categories }
    },
    'push.web.preferences.set': (params) => {
      const { endpoint, given } = endpointOf(params, ['categories'])
      const categories = categoriesOf(given.categories)
      if (categories === undefined)
        throw new AdminRpcError('INVALID_REQUEST', 'params.categories is required')
      return asRequest(async () => {
        const updated = await push.subscriptions.setCategories(endpoint, categories)
        if (updated === undefined)
          throw new AdminRpcError('NOT_FOUND', 'this browser is not subscribed')
        return { categories: updated.categories }
      })
    },
    'push.web.test': async (params) => {
      const given = adminRpcParams(params, ['endpoint'])
      const endpoint =
        given.endpoint === undefined
          ? undefined
          : subscribed(adminRpcString(given, 'endpoint')).endpoint
      // A test checks the transport, so it reaches every browser named, whatever its categories.
      const endpoints =
        endpoint === undefined
          ? push.subscriptions.list().map((entry) => entry.endpoint)
          : [endpoint]
      const sent = await Promise.all(
        endpoints.map((target) =>
          push.send(options.test, {
            category: push.categories[0] ?? '',
            ttlSeconds: options.testTtlSeconds ?? 60,
            endpoint: target,
          }),
        ),
      )
      return { results: sent.flat() }
    },
  }
}
