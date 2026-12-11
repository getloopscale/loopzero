/**
 * Web Push through `startLoopClaw` (OC-153). Without a browser: a local push service, over real
 * HTTP on 127.0.0.1, receives what the instance sends to a subscription the test holds the private
 * key of; it checks the VAPID signature against the instance's public key and decrypts every
 * message, for a chat exec waiting for `/approve`, a device asking to pair, and an expired
 * subscription. With a browser: a headless Chrome enables notifications on the panel's
 * Notifications page, subscribing through the instance's service worker at the browser's real push
 * service (FCM); the instance's pushes then travel through that service to the browser, which
 * decrypts them and shows them. That case needs a Chrome, the built page and a network that
 * reaches FCM, so it runs only with LOOPCLAW_LIVE=1: how fast an outside service delivers is not
 * something a default run can hold to a deadline (getloopscale/loopzero#32).
 */
import { EventEmitter } from 'node:events'
import { createPublicKey, verify } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { AgentOptions, Plugin } from 'loopzero-sdk'
import { decryptWebPushPayload, generateVapidKeys } from 'loopzero-host/web-push'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import { startLoopClaw } from '../src/composition.js'
import { ADMIN_RPC_PATH } from '../src/control-plane/admin-rpc-route.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { WEB_PUSH_KEY_FILE, WEB_PUSH_SUBSCRIPTIONS_FILE, WEB_PUSH_WORKER_PATH } from '../src/control-plane/web-push.js'
import type { GeneralPlugin } from '../src/tools/general-plugin.js'
import { capturingStream, fakeBuilders } from './composition-fixtures.js'
import { assistant, type FakeAdapter, FakeAgent, finished, messageEvent } from './fakes.js'
import { findChrome, launchCdpPage } from './support/cdp-browser.js'
import { handlerOf } from './support/plugin-host.js'

const CONTROL_TOKEN = 'web-push-control-token-0123456789abcdef'
const WEBCHAT_TOKEN = 'web-push-webchat-token-0123456789abcdef'
const OWNER = 'owner-web-push'
/** A push service origin nobody resolves: the instance's fetch is routed to the local service. */
const PUSH_ORIGIN = 'https://push.loopclaw.test'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

interface Pushed {
  readonly path: string
  readonly headers: Record<string, string | string[] | undefined>
  readonly message: { title: string; body: string; tag?: string; url?: string }
  readonly vapidKey: string
  readonly signed: boolean
}

/**
 * A push service on 127.0.0.1 for browsers whose private keys the test holds: it answers each
 * request with the next status of `statuses` (then 201), checks the VAPID JWT with the key the
 * request names, and decrypts the body with the browser's private key.
 */
async function localPushService() {
  const browsers = new Map<string, { privateKey: Buffer; auth: Buffer }>()
  const pushed: Pushed[] = []
  const statuses: number[] = []
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const receiver = browsers.get(request.url ?? '')
      const [, jwt = '', k = ''] = /^vapid t=([^,]+), k=(.+)$/.exec(request.headers.authorization ?? '') ?? []
      const [head = '', claims = '', signature = ''] = jwt.split('.')
      const raw = Buffer.from(k, 'base64url')
      const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk' })
      const signed =
        verify('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')) &&
        (JSON.parse(Buffer.from(claims, 'base64url').toString()) as { aud: string }).aud === PUSH_ORIGIN
      if (receiver !== undefined) {
        const message = JSON.parse(decryptWebPushPayload(Buffer.concat(chunks), receiver).toString('utf8')) as Pushed['message']
        pushed.push({ path: request.url ?? '', headers: request.headers, message, vapidKey: k, signed })
      }
      response.writeHead(statuses.shift() ?? (receiver === undefined ? 404 : 201)).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const port = (server.address() as { port: number }).port
  return {
    pushed,
    statuses,
    /** A browser of this service: what it posts to `push.web.subscribe`. */
    browser(name: string) {
      const pair = generateVapidKeys()
      const auth = Buffer.alloc(16, name.length)
      browsers.set(`/${name}`, { privateKey: Buffer.from(pair.privateKey, 'base64url'), auth })
      return { endpoint: `${PUSH_ORIGIN}/${name}`, keys: { p256dh: pair.publicKey, auth: auth.toString('base64url') } }
    },
    /** The instance's fetch: the test origin goes to this service, anything else where it says. */
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      return url.origin === PUSH_ORIGIN ? fetch(`http://127.0.0.1:${String(port)}${url.pathname}`, init) : fetch(input, init)
    }) as typeof fetch,
  }
}

interface Instance {
  readonly base: string
  readonly state: string
  readonly telegram: FakeAdapter
  readonly opened: { id: string; options: AgentOptions }[]
  readonly log: () => string
}

/** The app with the admin RPC, WebChat and a fake Telegram whose owner's chat runs the exec gate. */
async function startInstance(webPushFetch?: typeof fetch): Promise<Instance> {
  const root = tempDir('loopclaw-web-push-')
  const state = join(root, 'state')
  const workspace = join(root, 'workspace')
  mkdirSync(state)
  mkdirSync(workspace)
  vi.stubEnv('HOME', state)
  const { adapters, builders } = fakeBuilders()
  const opened: Instance['opened'] = []
  const stream = capturingStream()
  let handle: ControlPlaneHandle | undefined
  const app = await startLoopClaw({
    cwd: workspace,
    env: {
      LOOPCLAW_MODEL: 'test-model',
      OPENROUTER_API_KEY: 'openrouter-key-value',
      LOOPCLAW_TELEGRAM_TOKEN: 'telegram-token-value',
      LOOPCLAW_OWNERS: `telegram:${OWNER}`,
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_PORT: '0',
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_ADMIN_RPC: 'on',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_MDNS: 'off',
    },
    agentFactory: () => new FakeAgent({ frames: [] }),
    getOrCreate: (id, options) => {
      opened.push({ id, options })
      return Promise.resolve(Object.assign(new FakeAgent({ frames: [assistant('ok'), finished()] }), { dispose: () => Promise.resolve() }))
    },
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [stream],
    ...(webPushFetch === undefined ? {} : { webPushFetch }),
    listen: async (options) => {
      handle = await listenControlPlane(options)
      return handle
    },
  })
  cleanups.push(async () => {
    await app.loop.stopAll()
    await app.close()
  })
  if (handle === undefined) throw new Error('the control plane did not listen')
  return { base: `http://127.0.0.1:${String(handle.address().port)}`, state, telegram: adapters.get('telegram')!, opened, log: () => stream.text() }
}

const answers: string[] = []
async function rpc<T>(instance: Instance, method: string, params?: unknown): Promise<{ status: number; payload: T }> {
  const response = await fetch(`${instance.base}${ADMIN_RPC_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CONTROL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(params === undefined ? { method } : { method, params }),
  })
  const text = await response.text()
  answers.push(text)
  return { status: response.status, payload: (JSON.parse(text) as { payload: T }).payload }
}

/** The owner's Telegram chat opens its session; the exec gate of that session's agent is returned. */
async function execGate(instance: Instance): Promise<{ run: (command: string) => Promise<unknown> }> {
  await instance.telegram.deliver(messageEvent('telegram', 'hello', OWNER))
  await expect.poll(() => instance.opened.length, { timeout: 5000 }).toBe(1)
  const plugins = (instance.opened[0]!.options.plugins ?? []) as readonly Plugin[]
  const gate = plugins.find((plugin) => plugin.name === 'loopclaw-exec-approval')
  if (gate === undefined) throw new Error('the owner chat has no exec gate')
  const hook = handlerOf(gate as GeneralPlugin) as (context: unknown) => Promise<unknown>
  return { run: (command) => hook({ name: 'shell_exec', args: { command }, agentId: instance.opened[0]!.id, runId: `run-${command}` }) }
}

describe('Web Push through startLoopClaw, to a local push service', () => {
  it('an exec waiting for /approve in a chat reaches the subscribed browser, and the answer replaces the alert', { timeout: 60_000 }, async () => {
    const service = await localPushService()
    const instance = await startInstance(service.fetch)
    expect((await rpc(instance, 'push.web.subscribe', { ...service.browser('laptop'), label: 'Laptop' })).status).toBe(200)
    const { vapidPublicKey } = (await rpc<{ vapidPublicKey: string }>(instance, 'push.web.vapidPublicKey')).payload

    const gate = await execGate(instance)
    const run = gate.run('rm -rf build')
    await expect.poll(() => service.pushed.length, { timeout: 10_000 }).toBe(1)
    const [request] = service.pushed
    expect(request?.message).toMatchObject({ title: 'Approval requested', url: '/webchat#approvals' })
    // Nothing of the command or the chat reaches the lock screen.
    expect(JSON.stringify(request?.message)).not.toMatch(/rm -rf|telegram|owner/)
    expect(request).toMatchObject({ signed: true, vapidKey: vapidPublicKey })
    expect(request?.headers).toMatchObject({ urgency: 'high', ttl: '120', 'content-encoding': 'aes128gcm' })

    await instance.telegram.deliver(messageEvent('telegram', '/approve', OWNER))
    expect(await run).toBeUndefined()
    await expect.poll(() => service.pushed.length, { timeout: 10_000 }).toBe(2)
    expect(service.pushed[1]?.message).toMatchObject({ title: 'Approval updated', tag: request?.message.tag })
  })

  it('a device redeeming a pairing code reaches the browser, and approving it replaces the alert', { timeout: 60_000 }, async () => {
    const service = await localPushService()
    const instance = await startInstance(service.fetch)
    await rpc(instance, 'push.web.subscribe', service.browser('phone'))
    const socket = new WebSocket(`${instance.base.replace(/^http/, 'ws')}/control`, { headers: { authorization: `Bearer ${CONTROL_TOKEN}` } })
    cleanups.push(() => socket.close())
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    const code = await new Promise<string>((resolve) => {
      socket.on('message', (data) => {
        const frame = JSON.parse(String(data)) as { type?: string; code?: string }
        if (frame.type === 'pair_code' && frame.code !== undefined) resolve(frame.code)
      })
      socket.send(JSON.stringify({ type: 'pair_code' }))
    })
    const paired = await fetch(`${instance.base}/control/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, name: 'Kitchen tablet', token: 'kitchen-tablet-credential-0123456789abcdef' }),
    })
    expect(paired.status).toBeLessThan(300)
    await expect.poll(() => service.pushed.length, { timeout: 10_000 }).toBe(1)
    expect(service.pushed[0]?.message).toMatchObject({ title: 'Pairing requested', url: '/webchat#devices' })
    expect(JSON.stringify(service.pushed[0]?.message)).not.toContain('Kitchen tablet')

    const pending = (await rpc<{ pending: { requestId: string }[] }>(instance, 'device.pair.list')).payload.pending
    expect((await rpc(instance, 'device.pair.approve', { requestId: pending[0]?.requestId })).status).toBe(200)
    await expect.poll(() => service.pushed.length, { timeout: 10_000 }).toBe(2)
    expect(service.pushed[1]?.message).toMatchObject({ title: 'Pairing request updated', tag: service.pushed[0]?.message.tag })
  })

  it('removes a subscription its push service answers 410 for, from the state directory', { timeout: 60_000 }, async () => {
    const service = await localPushService()
    const instance = await startInstance(service.fetch)
    const gone = service.browser('gone')
    await rpc(instance, 'push.web.subscribe', gone)
    service.statuses.push(410)
    const test = await rpc<{ results: { outcome: string; status: number }[] }>(instance, 'push.web.test', { endpoint: gone.endpoint })
    expect(test.payload.results).toEqual([expect.objectContaining({ outcome: 'expired', status: 410 })])
    expect((await rpc<{ count: number }>(instance, 'push.web.status')).payload.count).toBe(0)
    expect(JSON.parse(readFileSync(join(instance.state, WEB_PUSH_SUBSCRIPTIONS_FILE), 'utf8'))).toEqual({ version: 1, subscriptions: [] })
  })

  it('keeps the VAPID private key in a 0600 file of the state directory, out of every answer and log line', { timeout: 60_000 }, async () => {
    const service = await localPushService()
    const instance = await startInstance(service.fetch)
    answers.length = 0
    await rpc(instance, 'push.web.vapidPublicKey')
    await rpc(instance, 'push.web.subscribe', service.browser('desk'))
    await rpc(instance, 'push.web.status')
    await rpc(instance, 'push.web.test')
    await rpc(instance, 'config.get')
    await rpc(instance, 'secrets.list')
    const file = join(instance.state, WEB_PUSH_KEY_FILE)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const { privateKey } = JSON.parse(readFileSync(file, 'utf8')) as { privateKey: string }
    expect(privateKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    for (const answer of answers) expect(answer).not.toContain(privateKey)
    expect(instance.log()).not.toContain(privateKey)
    expect(instance.log()).toContain('web push on')
  })

  it('serves the service worker the panel registers, without the WebChat token', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const response = await fetch(`${instance.base}${WEB_PUSH_WORKER_PATH}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('service-worker-allowed')).toBe('/webchat')
    expect(await response.text()).toContain("addEventListener('notificationclick'")
  })
})

const CHROME = findChrome()
const BUNDLE = existsSync(fileURLToPath(new URL('../dist/web/assets/app.js', import.meta.url)))
/**
 * Live only since getloopscale/loopzero#32. A Chrome and a built page used to be enough to run it,
 * and in a full default run it failed now and then waiting on FCM, with nothing kept to say whether
 * the push service answered.
 */
const BROWSER = process.env.LOOPCLAW_LIVE === '1'

/** What the real push service answered for each push the instance sent: origin only, as the endpoint path names the subscription. */
interface PushAnswer {
  readonly origin: string
  readonly status: number | string
  readonly ms: number
}

function recordingFetch(answers: PushAnswer[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const origin = new URL(input instanceof Request ? input.url : String(input)).origin
    const started = Date.now()
    try {
      const response = await fetch(input, init)
      answers.push({ origin, status: response.status, ms: Date.now() - started })
      return response
    } catch (error) {
      answers.push({ origin, status: error instanceof Error ? error.message : String(error), ms: Date.now() - started })
      throw error
    }
  }) as typeof fetch
}

/** Runs `body`, and on a failure adds the push service's answers and the instance's log to the error. */
async function withPushDiagnostics(answers: readonly PushAnswer[], log: () => string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${detail}\n\npush service answers: ${JSON.stringify(answers)}\n\ninstance log:\n${log()}`, { cause: error })
  }
}

describe.skipIf(!BROWSER)('Web Push in a browser, through the real push service', () => {
  it('enables notifications on the panel, then shows an approval alert, replaces it, tests and turns off', { timeout: 300_000 }, async (ctx) => {
    if (CHROME === undefined || !BUNDLE) throw new Error('LOOPCLAW_LIVE=1 needs a Chrome (LOOPCLAW_TEST_CHROME) and the built page (pnpm run build:web)')
    const pushAnswers: PushAnswer[] = []
    const instance = await startInstance(recordingFetch(pushAnswers))
    await withPushDiagnostics(pushAnswers, instance.log, async () => {
      const page = await launchCdpPage(CHROME)
      cleanups.push(() => page.close())
      await page.send('Browser.grantPermissions', { origin: instance.base, permissions: ['notifications'] })
      await page.navigate(`${instance.base}/webchat`)
      await expect.poll(() => page.evaluate<boolean>('document.readyState === "complete"'), { timeout: 20_000 }).toBe(true)
      await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.token', ${JSON.stringify(WEBCHAT_TOKEN)}); sessionStorage.setItem('loopclaw.operator.token', ${JSON.stringify(CONTROL_TOKEN)})`)
      // The link a notification carries opens the page it names, in a fresh load as a new window does.
      await page.navigate('about:blank')
      await page.navigate(`${instance.base}/webchat#notifications`)
      const text = (): Promise<string> => page.evaluate<string>('document.querySelector("main.claw-page")?.innerText ?? ""')
      const click = (label: string): Promise<boolean> =>
        page.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('main.claw-page button')].find((e) => e.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return b !== undefined })()`)
      await expect.poll(() => text(), { timeout: 20_000 }).toContain('Notifications are off for this browser.')
      expect(await click('Enable notifications')).toBe(true)
      await expect.poll(() => text(), { timeout: 60_000 }).toContain('Notifications are on for this browser.')
      const stored = JSON.parse(readFileSync(join(instance.state, WEB_PUSH_SUBSCRIPTIONS_FILE), 'utf8')) as { subscriptions: { endpoint: string; label: string }[] }
      // The browser's own push service: this run went through it, not through a stand-in.
      expect(stored.subscriptions).toHaveLength(1)
      expect(new URL(stored.subscriptions[0]!.endpoint).protocol).toBe('https:')
      expect(stored.subscriptions[0]!.label).toBe('Chrome on Linux')

      const shown = (): Promise<string[]> =>
        page.evaluate<string[]>(`navigator.serviceWorker.getRegistration('/webchat').then((r) => r.getNotifications()).then((all) => all.map((n) => n.title + '|' + n.tag))`)
      const gate = await execGate(instance)
      /** Asks for an approval and returns the run with the push service's answer to its alert. */
      const requestApproval = async (command: string): Promise<{ run: Promise<unknown>; status: PushAnswer['status'] }> => {
        const before = pushAnswers.length
        const run = gate.run(command)
        await expect.poll(() => pushAnswers.length, { timeout: 60_000 }).toBeGreaterThan(before)
        return { run, status: pushAnswers[before]!.status }
      }
      let approval = await requestApproval('make deploy')
      if (approval.status === 410) {
        // FCM can answer 410 for a subscription it has just issued. That says nothing about the
        // instance, which removed it as it should: subscribe again once, then judge.
        await instance.telegram.deliver(messageEvent('telegram', '/approve', OWNER))
        expect(await approval.run).toBeUndefined()
        await page.evaluate(`navigator.serviceWorker.getRegistration('/webchat').then((r) => r.pushManager.getSubscription()).then((s) => s?.unsubscribe())`)
        await page.navigate('about:blank')
        await page.navigate(`${instance.base}/webchat#notifications`)
        await expect.poll(() => text(), { timeout: 20_000 }).toContain('Notifications are off for this browser.')
        expect(await click('Enable notifications')).toBe(true)
        await expect.poll(() => text(), { timeout: 60_000 }).toContain('Notifications are on for this browser.')
        approval = await requestApproval('make deploy again')
        if (approval.status === 410) {
          ctx.skip(`inconclusive: the push service answered 410 to the first delivery twice, after a fresh subscription; answers: ${JSON.stringify(pushAnswers)}`)
          return
        }
      }
      expect(approval.status, 'the push service accepted the approval alert').toBe(201)
      await expect.poll(async () => (await shown()).map((entry) => entry.split('|')[0]), { timeout: 60_000 }).toEqual(['Approval requested'])
      await instance.telegram.deliver(messageEvent('telegram', '/approve', OWNER))
      expect(await approval.run).toBeUndefined()
      // Same tag: the browser replaced the alert instead of adding a second one.
      await expect.poll(async () => (await shown()).map((entry) => entry.split('|')[0]), { timeout: 60_000 }).toEqual(['Approval updated'])

      expect(await click('Send a test')).toBe(true)
      await expect.poll(() => text(), { timeout: 60_000 }).toContain('Test sent: 1 delivered, 0 not delivered.')
      await expect.poll(async () => (await shown()).map((entry) => entry.split('|')[0]).sort(), { timeout: 60_000 }).toEqual(['Approval updated', 'LoopClaw test notification'])

      expect(await click('Turn off')).toBe(true)
      await expect.poll(() => text(), { timeout: 20_000 }).toContain('Notifications are off for this browser.')
      expect(JSON.parse(readFileSync(join(instance.state, WEB_PUSH_SUBSCRIPTIONS_FILE), 'utf8'))).toEqual({ version: 1, subscriptions: [] })
      expect(await page.evaluate<boolean>(`navigator.serviceWorker.getRegistration('/webchat').then((r) => r.pushManager.getSubscription()).then((s) => s === null)`)).toBe(true)
    })
  })
})
