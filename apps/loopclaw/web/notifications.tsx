import { useI18n } from 'loopzero-ui'
import { Button } from 'loopzero-ui/button'
import { Checkbox } from 'loopzero-ui/checkbox'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Loaded, Notice, type PageProps } from './operator-kit.js'
import { callOperator, type OperatorResult, PUSH_SCOPE, PUSH_WORKER, useOperatorRead, type OperatorCredential } from './operator-rpc.js'
import { Dot, PageHeader, Quiet, Row, Rows, Surface } from './surface.js'

/**
 * The Notifications page (OC-153): this browser's Web Push subscription to the instance, as
 * OpenClaw's Settings, Notifications page does it. The service worker comes from the instance;
 * the page asks for permission, subscribes with the instance's VAPID public key and registers the
 * subscription through the admin RPC (`push.web.*`), behind the control token.
 */

interface PushStatus {
  readonly subscribed: boolean
  readonly count: number
  readonly categories: readonly string[]
  readonly subscription?: { readonly categories: readonly string[] }
}

/** What this browser can do: Web Push, nothing, or Web Push once installed to the Home Screen (iOS). */
function pushSupport(): 'supported' | 'unsupported' | 'install' {
  const capable = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (capable) return 'supported'
  return /iPhone|iPad/.test(navigator.userAgent) ? 'install' : 'unsupported'
}

/** The registration of the instance's worker, once it is active: a subscription needs an active worker. */
async function activeRegistration(): Promise<ServiceWorkerRegistration> {
  const registration = await navigator.serviceWorker.register(PUSH_WORKER, { scope: PUSH_SCOPE })
  const worker = registration.installing ?? registration.waiting
  if (registration.active === null && worker !== null) {
    await new Promise<void>((resolve) => {
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve()
      })
    })
  }
  return registration
}

async function browserSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== 'supported') return null
  const registration = await navigator.serviceWorker.getRegistration(PUSH_SCOPE)
  return (await registration?.pushManager.getSubscription()) ?? null
}

const keyBytes = (base64url: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const sameKey = (held: ArrayBuffer | null, key: Uint8Array): boolean => {
  if (held === null) return false
  const bytes = new Uint8Array(held)
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index])
}

/** A short name for the owner's list of browsers: the browser and the system, never the full agent string. */
function browserLabel(): string {
  const agent = navigator.userAgent
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser'
  const system = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iOS' : /Mac OS X/.test(agent) ? 'macOS' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : 'a device'
  return `${browser} on ${system}`
}

/**
 * Subscribe this browser and register it with the instance. A subscription made with another
 * instance's key is replaced: one worker scope holds one subscription and one key.
 */
async function subscribe(token: OperatorCredential): Promise<OperatorResult<unknown>> {
  const key = await callOperator<{ vapidPublicKey: string }>(token, 'push.web.vapidPublicKey')
  if (!key.ok) return key
  const applicationServerKey = keyBytes(key.payload.vapidPublicKey)
  const registration = await activeRegistration()
  let subscription = await registration.pushManager.getSubscription()
  if (subscription !== null && !sameKey(subscription.options.applicationServerKey, applicationServerKey)) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
  const { endpoint, keys } = subscription.toJSON()
  return callOperator(token, 'push.web.subscribe', { endpoint, keys, label: browserLabel() })
}

export function NotificationsPage({ token, onRefused }: PageProps) {
  const { t } = useI18n()
  const support = pushSupport()
  const [endpoint, setEndpoint] = useState<string | null>()
  const [permission, setPermission] = useState(() => (support === 'supported' ? Notification.permission : 'denied'))
  const [notice, setNotice] = useState<string>()
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void browserSubscription().then((subscription) => setEndpoint(subscription?.endpoint ?? null))
  }, [])
  const status = useOperatorRead(
    useCallback(
      () => (endpoint === undefined ? new Promise<never>(() => undefined) : callOperator<PushStatus>(token, 'push.web.status', endpoint === null ? undefined : { endpoint })),
      [token, endpoint],
    ),
  )
  // A browser subscribed before the instance lost its record (a new state directory) registers again, as OpenClaw's reconnect does.
  const reconciled = useRef(false)
  const { result: read, reload } = status
  useEffect(() => {
    if (reconciled.current || !endpoint || !read?.ok || read.payload.subscribed || permission !== 'granted') return
    reconciled.current = true
    void subscribe(token).then(reload)
  }, [endpoint, read, reload, permission, token])

  const run = async (work: () => Promise<string>): Promise<void> => {
    setBusy(true)
    try {
      setNotice(await work())
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
      const subscription = await browserSubscription()
      setEndpoint(subscription?.endpoint ?? null)
      status.reload()
    }
  }
  const enable = () =>
    run(async () => {
      const answer = await Notification.requestPermission()
      setPermission(answer)
      if (answer !== 'granted') return t('operator.notifications.denied')
      const result = await subscribe(token)
      return result.ok ? t('operator.notifications.on') : result.message
    })
  const disable = () =>
    run(async () => {
      const subscription = await browserSubscription()
      if (subscription === null) return t('operator.notifications.offHere')
      const result = await callOperator(token, 'push.web.unsubscribe', { endpoint: subscription.endpoint })
      await subscription.unsubscribe()
      return result.ok ? t('operator.notifications.offHere') : result.message
    })
  const test = () =>
    run(async () => {
      const result = await callOperator<{ results: { outcome: string }[] }>(token, 'push.web.test', { endpoint })
      if (!result.ok) return result.message
      const delivered = result.payload.results.filter((entry) => entry.outcome === 'delivered').length
      return t('operator.notifications.tested', { delivered: String(delivered), failed: String(result.payload.results.length - delivered) })
    })
  const choose = (categories: readonly string[]) =>
    run(async () => {
      const result = await callOperator(token, 'push.web.preferences.set', { endpoint, categories })
      return result.ok ? t('operator.notifications.saved') : result.message
    })

  return (
    <main className="claw-page">
      <PageHeader title={t('operator.notifications.title')} lede={t('operator.notifications.lede')} />
      <Notice text={notice} />
      {support !== 'supported' ? (
        <Quiet>{t(support === 'install' ? 'operator.notifications.install' : 'operator.notifications.unsupported')}</Quiet>
      ) : (
        <Loaded result={status.result} onRefused={onRefused}>
          {(payload) => {
            const on = endpoint !== null && endpoint !== undefined && payload.subscribed
            const chosen = payload.subscription?.categories ?? []
            return (
              <>
                <Surface title={t('operator.notifications.browser')}>
                  <Rows>
                    <Row
                      lead={<Dot tone={on ? 'success' : permission === 'denied' ? 'destructive' : 'neutral'} />}
                      title={on ? t('operator.notifications.on') : permission === 'denied' ? t('operator.notifications.blocked') : t('operator.notifications.offHere')}
                      meta={t('operator.notifications.count', { count: String(payload.count) })}
                      trail={
                        <span className="claw-op-actions">
                          {on ? (
                            <>
                              <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => void test()}>
                                {t('operator.notifications.test')}
                              </Button>
                              <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => void disable()}>
                                {t('operator.notifications.disable')}
                              </Button>
                            </>
                          ) : (
                            <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => void enable()}>
                              {t('operator.notifications.enable')}
                            </Button>
                          )}
                        </span>
                      }
                    />
                  </Rows>
                </Surface>
                {on ? (
                  <Surface title={t('operator.notifications.categories')}>
                    <Rows>
                      {payload.categories.map((category) => (
                        <Row
                          key={category}
                          title={
                            <label>
                              <Checkbox
                                aria-label={t(`operator.notifications.category.${category}`)}
                                checked={chosen.includes(category)}
                                disabled={busy}
                                onCheckedChange={(checked) => void choose(checked === true ? [...chosen, category] : chosen.filter((entry) => entry !== category))}
                              />
                              {t(`operator.notifications.category.${category}`)}
                            </label>
                          }
                        />
                      ))}
                    </Rows>
                  </Surface>
                ) : null}
              </>
            )
          }}
        </Loaded>
      )}
    </main>
  )
}
