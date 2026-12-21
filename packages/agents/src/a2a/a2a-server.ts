/**
 * An A2A server: the official SDK's request handler, wired to an agent executor, a task store and
 * push notifications, and answered over Web `Request`/`Response`.
 */
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

import type { AgentCard, AgentCardSignatureGenerator } from '@a2a-js/sdk'
import { RequestMalformedError } from '@a2a-js/sdk/errors'
import {
  DefaultPushNotificationSender,
  DefaultRequestHandler,
  InMemoryPushNotificationStore,
  InMemoryTaskStore,
  type AgentExecutor,
  type PushNotificationStore,
  type ServerCallContext,
  type StoredPushNotificationConfig,
  type TaskStore,
  type User,
} from '@a2a-js/sdk/server'

import { createA2AWebHandler, type A2ARequestScope } from './a2a-web-handler.js'

export interface A2APushOptions {
  /** Where push configurations are kept. Default: in memory. */
  readonly store?: PushNotificationStore
  /**
   * Deliver to webhooks on loopback, private, link-local and other non-public addresses, and over
   * plain http. Off by default: a client could otherwise make this server POST to its own
   * neighbours. Turn it on for local development and tests only.
   */
  readonly allowPrivateNetworks?: boolean
  /** Per-delivery timeout in milliseconds. Default 5000. */
  readonly timeoutMs?: number
}

export interface A2AServerOptions {
  readonly agentCard: AgentCard
  readonly executor: AgentExecutor
  /** Where tasks are kept. Default: in memory, gone on restart. */
  readonly taskStore?: TaskStore
  /** Used only when the card declares `capabilities.pushNotifications`. */
  readonly push?: A2APushOptions
  readonly user?: (request: Request) => User | undefined | Promise<User | undefined>
  readonly legacyCompat?: boolean
  readonly maxBodyBytes?: number
  /** Signs the card the request handler hands out; pass the same signer to `a2aCardResponse`. */
  readonly signCard?: AgentCardSignatureGenerator
}

export interface A2AServer {
  /** Answer one A2A JSON-RPC request; `scope` names its caller and what its turn reads. */
  handle(request: Request, scope?: A2ARequestScope): Promise<Response>
  readonly requestHandler: DefaultRequestHandler
}

/* eslint-disable sonarjs/no-hardcoded-ip -- these reserved ranges are what the check refuses */
const NON_PUBLIC = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv4')
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv6')
}
/* eslint-enable sonarjs/no-hardcoded-ip */

function isNonPublic(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return NON_PUBLIC.check(address, 'ipv4')
  if (family !== 6) return true
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1]
  return mapped === undefined ? NON_PUBLIC.check(address, 'ipv6') : NON_PUBLIC.check(mapped, 'ipv4')
}

/** Why a webhook URL may not be delivered to, or `null` when it may. */
export async function webhookRefusal(
  url: string,
  allowPrivateNetworks: boolean,
): Promise<string | null> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return `"${url}" is not a URL`
  }
  if (allowPrivateNetworks) {
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? null
      : `webhook scheme ${parsed.protocol} is not http or https`
  }
  if (parsed.protocol !== 'https:') return 'a webhook must use https'
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  let addresses: string[]
  try {
    addresses =
      isIP(host) === 0 ? (await lookup(host, { all: true })).map((a) => a.address) : [host]
  } catch {
    return `the webhook host ${host} does not resolve`
  }
  const blocked = addresses.find(isNonPublic)
  return blocked === undefined
    ? null
    : `the webhook host ${host} resolves to ${blocked}, which is not a public address`
}

/**
 * Checks a webhook when a client registers it, and again on every delivery, so a host that later
 * resolves to a private address is skipped. The second check narrows DNS rebinding but cannot close
 * it: the SDK's sender resolves the host again when it connects.
 */
function guardWebhooks(
  store: PushNotificationStore,
  allowPrivateNetworks: boolean,
): PushNotificationStore {
  async function deliverable<T>(
    taskId: string,
    entries: T[],
    urlOf: (entry: T) => string,
  ): Promise<T[]> {
    const kept: T[] = []
    for (const entry of entries) {
      const refusal = await webhookRefusal(urlOf(entry), allowPrivateNetworks)
      if (refusal === null) kept.push(entry)
      else console.warn(`[loopzero] A2A push for task ${taskId} skipped: ${refusal}`)
    }
    return kept
  }
  return {
    async save(taskId, context, config) {
      const refusal = await webhookRefusal(config.url, allowPrivateNetworks)
      if (refusal !== null)
        throw new RequestMalformedError(`Push notification URL refused: ${refusal}`)
      await store.save(taskId, context, config)
    },
    async load(taskId, context) {
      return deliverable(taskId, await store.load(taskId, context), (c) => c.url)
    },
    async loadWithMetadata(
      taskId: string,
      context: ServerCallContext,
    ): Promise<StoredPushNotificationConfig[]> {
      const entries =
        (await store.loadWithMetadata?.(taskId, context)) ??
        (await store.load(taskId, context)).map((config) => ({
          config,
          wireVersion: context.requestedVersion,
        }))
      return deliverable(taskId, entries, (e) => e.config.url)
    },
    delete: (taskId, context, configId) => store.delete(taskId, context, configId),
  }
}

export function createA2AServer(options: A2AServerOptions): A2AServer {
  const taskStore = options.taskStore ?? new InMemoryTaskStore()
  const pushEnabled = options.agentCard.capabilities?.pushNotifications === true
  const pushStore = pushEnabled
    ? guardWebhooks(
        options.push?.store ?? new InMemoryPushNotificationStore(),
        options.push?.allowPrivateNetworks === true,
      )
    : undefined
  const pushSender =
    pushStore === undefined
      ? undefined
      : new DefaultPushNotificationSender(pushStore, { timeout: options.push?.timeoutMs ?? 5000 })
  const requestHandler = new DefaultRequestHandler(
    options.agentCard,
    taskStore,
    options.executor,
    undefined,
    pushStore,
    pushSender,
    undefined,
    options.signCard,
  )
  const handle = createA2AWebHandler({
    requestHandler,
    ...(options.user === undefined ? {} : { user: options.user }),
    ...(options.legacyCompat === undefined ? {} : { legacyCompat: options.legacyCompat }),
    ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
  })
  return { handle, requestHandler }
}
