import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import type { DevicePairing } from 'loopzero-agents/control'
import type { AdminRpcMethod } from 'loopzero-host/admin-rpc'
import {
  createWebPush,
  type WebPush,
  type WebPushMessage,
  type WebPushSendOptions,
  webPushMethods,
  webPushServiceWorker,
} from 'loopzero-host/web-push'

import { EXEC_APPROVAL_TIMEOUT_MS } from '../channels/exec-approval-chat.js'
import { WEBCHAT_ROUTE } from '../webchat/paths.js'
import { LoopClawConfigError } from './errors.js'
import type { HttpHandler } from './http-dispatch.js'

type Env = Readonly<Record<string, string | undefined>>

/** The service worker the operator panel registers; `web/notifications.ts` spells it for the browser. */
export const WEB_PUSH_WORKER_PATH = `${WEBCHAT_ROUTE}/push-worker.js`
/** What a browser can choose to be told about: an exec waiting for an answer, a device asking to pair. */
export const WEB_PUSH_CATEGORIES = ['approvals', 'pairing'] as const
/** The VAPID key pair, 0600 in the state directory; its private half never leaves that file. */
export const WEB_PUSH_KEY_FILE = 'web-push-vapid.json'
export const WEB_PUSH_SUBSCRIPTIONS_FILE = 'web-push-subscriptions.json'
const DEFAULT_SUBJECT = 'https://github.com/getloopscale/loopzero'
/** How long a pending device request lives in the framework's pairing store. */
const PAIRING_TTL_SECONDS = 600
/** An "updated" notice is worth delivering a little while: it clears a stale alert. */
const SETTLED_TTL_SECONDS = 300

export interface WebPushSettings {
  readonly subject: string
  readonly stateDir: string
}

/**
 * `LOOPCLAW_WEB_PUSH` (OC-153): on by default wherever the operator panel can subscribe, that is
 * with `LOOPCLAW_ADMIN_RPC=on` and a `LOOPCLAW_STATE_DIR`; `off` turns it off; `on` without either
 * refuses the start. `LOOPCLAW_WEB_PUSH_SUBJECT` is the contact the push services see (RFC 8292).
 */
export function readWebPushSettings(env: Env, context: { readonly adminRpc: boolean; readonly stateDir: string | undefined }): WebPushSettings | undefined {
  const variable = 'LOOPCLAW_WEB_PUSH'
  const value = env[variable]?.trim().toLowerCase() ?? ''
  if (value !== '' && value !== 'on' && value !== 'off') throw new LoopClawConfigError(`${variable} must be "on" or "off"`, { variable })
  if (value === 'off') return undefined
  if (!context.adminRpc || context.stateDir === undefined) {
    if (value === '') return undefined
    const missing = context.adminRpc ? 'LOOPCLAW_STATE_DIR' : 'LOOPCLAW_ADMIN_RPC'
    throw new LoopClawConfigError(`${variable}=on needs ${missing}: the panel subscribes through the admin RPC and the keys live in the state directory`, { variable: missing })
  }
  const subject = env.LOOPCLAW_WEB_PUSH_SUBJECT?.trim() || DEFAULT_SUBJECT
  if (!/^mailto:\S+@\S+$/.test(subject) && !/^https:\/\/\S+$/.test(subject))
    throw new LoopClawConfigError('LOOPCLAW_WEB_PUSH_SUBJECT must be a mailto: address or an https: URL', { variable: 'LOOPCLAW_WEB_PUSH_SUBJECT' })
  return { subject, stateDir: context.stateDir }
}

/** What happened that an owner should hear about while no LoopClaw page is open. */
export interface AttentionNotices {
  /** An exec waits for an owner's `/approve`; call the returned function once it does not. */
  approvalWaiting(): () => void
  pairingRequested(requestId: string): void
  pairingSettled(requestId: string): void
}

/**
 * The notices as Web Push messages. The text is generic on purpose, as OpenClaw's approval pushes
 * are: no command, chat, person or device name reaches a lock screen. Each event's end is sent
 * under its start's tag, so it replaces the alert, and only after the start went out.
 */
export function createAttentionNotices(push: WebPush, write: (line: string) => void): AttentionNotices {
  const pending = new Map<string, Promise<unknown>>()
  const send = (what: string, tag: string, message: WebPushMessage, options: WebPushSendOptions): Promise<unknown> =>
    push.send({ ...message, tag }, options).catch((error: unknown) => {
      write(`loopclaw: web push: the ${what} notification failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  const start = (what: string, tag: string, message: WebPushMessage, options: WebPushSendOptions): void => {
    const sent = send(what, tag, message, options)
    pending.set(tag, sent)
    void sent.finally(() => {
      if (pending.get(tag) === sent) pending.delete(tag)
    })
  }
  const settle = (what: string, tag: string, message: WebPushMessage, category: string): void => {
    const before = pending.get(tag)
    // A tag never started here (a request from before a restart) still gets its end.
    void (before ?? Promise.resolve()).then(() => send(what, tag, message, { category, ttlSeconds: SETTLED_TTL_SECONDS, urgency: 'normal' }))
  }
  return {
    approvalWaiting() {
      const tag = `loopclaw-approval-${randomUUID()}`
      start(
        'approval',
        tag,
        { title: 'Approval requested', body: 'A command is waiting for your approval. Answer it in its chat with /approve or /deny.', url: `${WEBCHAT_ROUTE}#approvals` },
        { category: 'approvals', ttlSeconds: EXEC_APPROVAL_TIMEOUT_MS / 1000, urgency: 'high' },
      )
      let done = false
      return () => {
        if (done) return
        done = true
        settle('approval', tag, { title: 'Approval updated', body: 'This approval is no longer pending.', url: `${WEBCHAT_ROUTE}#approvals` }, 'approvals')
      }
    },
    pairingRequested(requestId) {
      start(
        'pairing',
        `loopclaw-pairing-${requestId}`,
        { title: 'Pairing requested', body: 'A device asks to pair with LoopClaw. Open Devices to approve or reject it.', url: `${WEBCHAT_ROUTE}#devices` },
        { category: 'pairing', ttlSeconds: PAIRING_TTL_SECONDS, urgency: 'high' },
      )
    },
    pairingSettled(requestId) {
      settle('pairing', `loopclaw-pairing-${requestId}`, { title: 'Pairing request updated', body: 'This pairing request is no longer pending.', url: `${WEBCHAT_ROUTE}#devices` }, 'pairing')
    },
  }
}

/** The device store, telling `notices` of each request a code was redeemed for and each answer to one. */
export function withPairingNotices(devices: DevicePairing, notices: Pick<AttentionNotices, 'pairingRequested' | 'pairingSettled'>): DevicePairing {
  return {
    ...devices,
    request(code, name, credential, city) {
      const result = devices.request(code, name, credential, city)
      if (result.ok) notices.pairingRequested(result.id)
      return result
    },
    async approve(id) {
      const approval = await devices.approve(id)
      if (approval.ok) notices.pairingSettled(id)
      return approval
    },
    deny(id) {
      const denied = devices.deny(id)
      if (denied) notices.pairingSettled(id)
      return denied
    },
  }
}

/** Web Push as LoopClaw runs it: the framework's sender over two files in the state directory. */
export interface LoopClawWebPush {
  readonly push: WebPush
  readonly notices: AttentionNotices
  /** `push.web.*`, served by the admin RPC behind the control token. */
  readonly methods: Readonly<Record<string, AdminRpcMethod>>
}

export function openLoopClawWebPush(settings: WebPushSettings, write: (line: string) => void, fetchImpl?: typeof fetch): LoopClawWebPush {
  const push = createWebPush({
    keyFile: join(settings.stateDir, WEB_PUSH_KEY_FILE),
    subscriptionsFile: join(settings.stateDir, WEB_PUSH_SUBSCRIPTIONS_FILE),
    subject: settings.subject,
    categories: WEB_PUSH_CATEGORIES,
    report: (line) => write(`loopclaw: ${line}`),
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  })
  return {
    push,
    notices: createAttentionNotices(push, write),
    methods: webPushMethods(push, { test: { title: 'LoopClaw test notification', body: 'Notifications reach this browser.', tag: 'loopclaw-test', url: `${WEBCHAT_ROUTE}#notifications` } }),
  }
}

const WORKER_SOURCE = webPushServiceWorker({ defaultTitle: 'LoopClaw' })

/**
 * `GET /webchat/push-worker.js` ahead of `next`. Public, as the page's own assets are: it holds no
 * value of this instance. `Service-Worker-Allowed` lets it cover `/webchat` itself, so a click on
 * a notification can bring an open panel forward and lead it to the page named.
 */
export function webPushWorkerFirst(next: HttpHandler): HttpHandler {
  return (request) => {
    if (new URL(request.url).pathname !== WEB_PUSH_WORKER_PATH) return next(request)
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return Promise.resolve(new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } }))
    return Promise.resolve(
      new Response(request.method === 'HEAD' ? null : WORKER_SOURCE, {
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'cache-control': 'no-cache',
          'service-worker-allowed': WEBCHAT_ROUTE,
          'x-content-type-options': 'nosniff',
        },
      }),
    )
  }
}

/** The WebChat routes with the worker ahead of them, when both are on. */
export function webPushWorkerFor(webPush: LoopClawWebPush | undefined, webchat: HttpHandler | undefined): HttpHandler | undefined {
  return webPush === undefined || webchat === undefined ? webchat : webPushWorkerFirst(webchat)
}
