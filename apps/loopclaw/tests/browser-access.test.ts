/**
 * OC-129 and OC-153 on a started LoopClaw, over HTTP on loopback: a browser with no token is paired
 * by code, approved from a chat command or from `loopclaw browsers`; the panel opens as a Telegram
 * Mini App for an owner. No model is called; the chat agents are fakes.
 */
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { runCli } from '../src/cli.js'
import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { CONTROL_UI_REPLIES } from '../src/channels/control-ui-command.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { capturingStream, fakeBuilders, TELEGRAM_AND_LINE } from './composition-fixtures.js'
import { assistant, type FakeAdapter, FakeAgent, finished, messageEvent, waitFor } from './fakes.js'
import { harness } from './support/cli-harness.js'

const WEBCHAT_TOKEN = 'webchat-token-value-0123456789abcdef'
const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'
const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const OWNER_TELEGRAM_ID = '4242'
const MINI_APP_URL = 'https://claw.example.test/webchat/telegram'

const running: RunningLoopClaw[] = []
afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.close()
  }
})

function builtAssets(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-browser-access-assets-'))
  writeFileSync(join(dir, 'app.js'), 'console.log("the page")\n')
  writeFileSync(join(dir, 'app.css'), 'body { margin: 0 }\n')
  return dir
}

async function start(extra: Record<string, string>) {
  const stateDir = mkdtempSync(join(tmpdir(), 'loopclaw-browser-access-state-'))
  const { builders, adapters } = fakeBuilders()
  const menuCalls: unknown[] = []
  const app = await startLoopClaw({
    env: {
      ...TELEGRAM_AND_LINE,
      LOOPCLAW_OWNERS: `line:U-1,telegram:${OWNER_TELEGRAM_ID}`,
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_STATE_DIR: stateDir,
      ...extra,
    },
    agentFactory: () => new FakeAgent({ frames: [assistant('a /control agent answered')] }),
    getOrCreate: async () =>
      Object.assign(new FakeAgent({ frames: [assistant('hello from the agent'), finished()] }), { dispose: async () => undefined }) as never,
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    webchatAssetsDir: builtAssets(),
    telegramFetch: (async (_url: string, init: RequestInit) => {
      menuCalls.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true, result: true })
    }) as typeof fetch,
  })
  running.push(app)
  await app.loop.ready
  return { app, base: `http://127.0.0.1:${app.address().port}`, adapters, stateDir, menuCalls }
}

/** A browser on the panel: one cookie jar, and what a same-origin page sends. */
function browser(base: string) {
  const jar = new Map<string, string>()
  return async (path: string, init: RequestInit = {}): Promise<Response> => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        'sec-fetch-site': 'same-origin',
        ...(init.headers as Record<string, string> | undefined),
        ...(jar.size === 0 ? {} : { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }),
      },
    })
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair!.indexOf('=')
      jar.set(pair!.slice(0, at), pair!.slice(at + 1))
    }
    return response
  }
}

/** Deliver `text` from `sender` and return the one reply it gets. */
async function say(telegram: FakeAdapter, text: string, sender: string): Promise<string> {
  const before = telegram.sent.length
  await telegram.deliver(messageEvent('telegram', text, sender))
  await waitFor(() => telegram.sent.length === before + 1, 5_000, `the reply to ${text.split(' ')[0]}`)
  return telegram.sent.at(-1)!.text
}

/** The text a served turn streamed, its `text-delta` parts joined. */
function servedText(body: string): string {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)) as { type?: string; delta?: string })
    .flatMap((part) => (part.type === 'text-delta' && typeof part.delta === 'string' ? [part.delta] : []))
    .join('')
}

const chatPost = {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ message: 'hi', id: 'chat-1' }),
}

/** One `loopclaw browsers ...` run against the started instance. */
async function browsersCli(port: number, ...args: string[]) {
  const h = harness()
  const env = { ...h.io.env, LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(port) }
  const code = await runCli(['browsers', ...args], { ...h.io, env })
  return { code, out: h.stdout(), err: h.stderr() }
}

async function askForCode(page: ReturnType<typeof browser>): Promise<string> {
  const started = await page('/webchat/access/pair', { method: 'POST' })
  expect(started.status).toBe(201)
  return ((await started.json()) as { code: string }).code
}

describe('browser pairing on a started LoopClaw', () => {
  it('pairs a browser approved with loopclaw browsers approve, lets it chat, and revokes it', async () => {
    const { app, base, stateDir } = await start({ LOOPCLAW_BROWSER_PAIRING: 'on' })
    const page = browser(base)
    expect((await page('/webchat/chat', chatPost)).status).toBe(401)
    const code = await askForCode(page)
    expect((await page('/webchat/access/pair/claim', { method: 'POST' })).status).toBe(202)

    const approved = await browsersCli(app.address().port, 'approve', code)
    expect(approved).toMatchObject({ code: 0, out: 'Paired a browser on an unknown system\n' })

    expect((await page('/webchat/access/pair/claim', { method: 'POST' })).status).toBe(200)
    const answered = await page('/webchat/chat', chatPost)
    expect(answered.status).toBe(200)
    expect(servedText(await answered.text())).toBe('hello from the agent')
    expect((await page('/webchat/overview')).status).toBe(200)
    expect(statSync(join(stateDir, 'browser-sessions.json')).mode & 0o777).toBe(0o600)

    const listed = await browsersCli(app.address().port, 'list')
    const id = listed.out.split(/\s+/)[0]!
    expect(id).toMatch(/^[0-9a-f]{12}$/)
    expect(await browsersCli(app.address().port, 'revoke', id)).toMatchObject({ code: 0, out: `Revoked ${id}\n` })
    expect((await page('/webchat/chat', chatPost)).status).toBe(401)
  })

  it('pairs a browser an owner approves with /pair in a direct message, and never echoes the code', async () => {
    const { base, adapters } = await start({ LOOPCLAW_BROWSER_PAIRING: 'on' })
    const page = browser(base)
    const code = await askForCode(page)
    const telegram = adapters.get('telegram')!

    const reply = await say(telegram, `/pair ${code}`, OWNER_TELEGRAM_ID)

    expect(reply).toContain('Paired')
    expect(reply).not.toContain(code)
    expect((await page('/webchat/access/pair/claim', { method: 'POST' })).status).toBe(200)
    expect((await page('/webchat/chat', chatPost)).status).toBe(200)
  })

  it('refuses /pair from a sender who is not an owner', async () => {
    const { base, adapters } = await start({ LOOPCLAW_BROWSER_PAIRING: 'on', LOOPCLAW_DM_POLICY: 'open' })
    const page = browser(base)
    const code = await askForCode(page)
    const telegram = adapters.get('telegram')!

    expect(await say(telegram, `/pair ${code}`, '999')).toBe('Only an owner can pair a browser, in a direct message.')
    expect((await page('/webchat/access/pair/claim', { method: 'POST' })).status).toBe(202)
  })

  it('answers 404 on the pairing routes while pairing is off', async () => {
    const { base } = await start({})
    expect((await fetch(`${base}/webchat/access/pair`, { method: 'POST' })).status).toBe(404)
  })

  it('refuses to start with pairing on and WebChat off, naming LOOPCLAW_WEBCHAT_TOKEN', async () => {
    const refused = await start({ LOOPCLAW_BROWSER_PAIRING: 'on', LOOPCLAW_WEBCHAT_TOKEN: '' }).catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(LoopClawConfigError)
    expect((refused as LoopClawConfigError).variable).toBe('LOOPCLAW_WEBCHAT_TOKEN')
  })
})

/** `initData` as Telegram signs it for this bot ("Validating data received via the Mini App"). */
function telegramInitData(userId: number): string {
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'q-1', user: JSON.stringify({ id: userId, first_name: 'Ada' }) }
  const secretKey = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
  const check = Object.entries(fields).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n')
  return new URLSearchParams({ ...fields, hash: createHmac('sha256', secretKey).update(check).digest('hex') }).toString()
}

/**
 * A sign-in POST sent from `localAddress` on loopback, so two requests come from two client
 * addresses (Linux answers every 127.0.0.0/8 address). `fetch` cannot pick the local address.
 */
function signInFrom(
  port: number,
  localAddress: string,
  body: string,
): Promise<{ readonly status: number; readonly retryAfter: string | undefined; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(
      { host: '127.0.0.1', port, localAddress, method: 'POST', path: '/webchat/access/telegram', headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } },
      (response) => {
        let text = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          text += chunk
        })
        response.on('end', () => {
          const header = response.headers['retry-after']
          resolve({ status: response.statusCode ?? 0, retryAfter: Array.isArray(header) ? header[0] : header, body: text })
        })
      },
    )
    sent.on('error', reject)
    sent.end(body)
  })
}

describe('the panel as a Telegram Mini App on a started LoopClaw', () => {
  const miniApp = { LOOPCLAW_TELEGRAM_TOKEN: BOT_TOKEN, LOOPCLAW_TELEGRAM_MINI_APP_URL: MINI_APP_URL }

  it('sets the menu button in the owner\'s chat to open the Mini App URL', async () => {
    const { menuCalls } = await start(miniApp)
    await vi.waitFor(() => expect(menuCalls).toHaveLength(1))
    expect(menuCalls[0]).toEqual({
      chat_id: Number(OWNER_TELEGRAM_ID),
      menu_button: { type: 'web_app', text: 'Open LoopClaw', web_app: { url: MINI_APP_URL } },
    })
  })

  it('serves the shell with Telegram\'s script allowed there only, signs the owner in, and lets the panel chat', async () => {
    const { base } = await start(miniApp)
    const page = browser(base)
    const shell = await page('/webchat/telegram')
    expect(shell.status).toBe(200)
    expect(shell.headers.get('content-security-policy')).toContain("script-src 'self' https://telegram.org/js/telegram-web-app.js")
    expect(await shell.text()).toContain('/webchat/assets/app.js')
    expect((await page('/webchat')).headers.get('content-security-policy')).not.toContain('telegram.org')

    const signed = await page('/webchat/access/telegram', { method: 'POST', body: JSON.stringify({ initData: telegramInitData(Number(OWNER_TELEGRAM_ID)) }) })
    expect(signed.status).toBe(200)
    expect((await page('/webchat/chat', chatPost)).status).toBe(200)
  })

  it('refuses a Telegram user who is not an owner', async () => {
    const { base } = await start(miniApp)
    const page = browser(base)
    const refused = await page('/webchat/access/telegram', { method: 'POST', body: JSON.stringify({ initData: telegramInitData(777) }) })
    expect(refused.status).toBe(403)
    expect((await page('/webchat/chat', chatPost)).status).toBe(401)
  })

  it('answers /controlui from the owner in a direct message, without the model', async () => {
    const { adapters } = await start(miniApp)
    const telegram = adapters.get('telegram')!
    expect(await say(telegram, '/controlui', OWNER_TELEGRAM_ID)).toBe(CONTROL_UI_REPLIES.open)
    const button = telegram.sent.at(-1)?.buttons?.[0]?.[0]
    expect(button?.action.kind).toBe('web_app')
    expect(button?.action.kind === 'web_app' ? button.action.url : '').toMatch(/^https:\/\/.*#.*launchTicket=/)
  })

  it('never lets a Mini App session use the owner route /control/browsers', async () => {
    const { base } = await start(miniApp)
    const page = browser(base)
    const signed = await page('/webchat/access/telegram', { method: 'POST', body: JSON.stringify({ initData: telegramInitData(Number(OWNER_TELEGRAM_ID)) }) })
    expect(signed.status).toBe(200)
    expect((await page('/control/browsers')).status).toBe(401)
  })

  it('rate limits the Telegram sign-in per client address, answering 429 with Retry-After', async () => {
    const { base } = await start(miniApp)
    const { port } = new URL(base)
    const body = JSON.stringify({ initData: telegramInitData(777) })
    const from = (address: string) => signInFrom(Number(port), address, body)

    const first = []
    for (let attempt = 0; attempt < 10; attempt += 1) first.push(await from('127.0.0.2'))
    const limited = await from('127.0.0.2')
    const otherClient = await from('127.0.0.3')

    // The first is refused as no owner's, the rest as replays: none of the ten is rate limited.
    expect(first.map((response) => response.status)).toEqual([403, ...Array.from({ length: 9 }, () => 401)])
    expect(limited.status).toBe(429)
    expect(Number(limited.retryAfter)).toBeGreaterThan(0)
    expect(JSON.parse(limited.body)).toMatchObject({ error: 'rate_limited' })
    expect(otherClient.status).toBe(401)
  })

  it('refuses to start with a Mini App URL that is not HTTPS', async () => {
    const refused = await start({ ...miniApp, LOOPCLAW_TELEGRAM_MINI_APP_URL: 'http://claw.example.test/webchat/telegram' }).catch((error: unknown) => error)
    expect((refused as LoopClawConfigError).variable).toBe('LOOPCLAW_TELEGRAM_MINI_APP_URL')
  })
})

/** One `loopclaw open ...` run against the started instance; `opened` holds each desktop opener call. */
async function openCli(port: number, ...args: string[]) {
  const h = harness()
  const opened: { command: string; args: readonly string[] }[] = []
  h.useRunner((command, runArgs) => {
    opened.push({ command, args: runArgs })
    return Promise.resolve({ code: 0, stdout: '', stderr: '' })
  })
  const env = { ...h.io.env, LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(port) }
  const code = await runCli(['open', ...args], { ...h.io, env })
  return { code, out: h.stdout(), err: h.stderr(), opened }
}

const ticketIn = (out: string): string => {
  const match = /#signin=([A-Za-z0-9_-]{43})/.exec(out)
  if (match === null) throw new Error(`no sign-in link in: ${out}`)
  return match[1]!
}

/**
 * `loopclaw open` (getloopscale/loopzero#60): on 2026-12-09 opening the WebChat meant finding its
 * token in the configuration; OpenClaw printed a dashboard link. The link carries a one-use ticket,
 * never a token, and works on an instance with pairing by code off.
 */
describe('loopclaw open on a started LoopClaw', () => {
  it('prints a link whose ticket signs a browser into the chat', async () => {
    const { app, base } = await start({})
    const opened = await openCli(app.address().port, '--no-browser')
    const page = browser(base)

    const signedIn = await page('/webchat/access/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket: ticketIn(opened.out) }),
    })

    expect(opened.code).toBe(0)
    expect(opened.out).toContain(`${base}/webchat#signin=`)
    expect(signedIn.status).toBe(200)
    expect((await page('/webchat/chat', chatPost)).status).toBe(200)
  })

  it('signs in once: the same link opened again signs no one in', async () => {
    const { app, base } = await start({})
    const { out } = await openCli(app.address().port, '--no-browser')
    const redeem = (page: ReturnType<typeof browser>) =>
      page('/webchat/access/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: ticketIn(out) }) })
    await redeem(browser(base))
    const second = browser(base)

    const again = await redeem(second)

    expect(again.status).toBe(410)
    expect((await second('/webchat/chat', chatPost)).status).toBe(401)
  })

  it('opens the link in the desktop browser unless told not to', async () => {
    const { app } = await start({})

    const { code, opened, out } = await openCli(app.address().port)

    expect(code).toBe(0)
    expect(opened).toHaveLength(1)
    expect(opened[0]!.args.join(' ')).toContain(`#signin=${ticketIn(out)}`)
  })

  it('never puts a token in the link', async () => {
    const { app } = await start({})

    const { out } = await openCli(app.address().port, '--no-browser')

    expect(out).not.toContain(CONTROL_TOKEN)
    expect(out).not.toContain(WEBCHAT_TOKEN)
  })

  it('says why when the instance is not running', async () => {
    const h = harness()
    const env = { ...h.io.env, LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: '1' }

    const code = await runCli(['open', '--no-browser'], { ...h.io, env })

    expect(code).not.toBe(0)
    expect(h.stderr()).toMatch(/cannot reach the instance.*loopclaw start/s)
  })
})

/** A browser signed in through a `loopclaw open` link, as an owner who ran it. */
async function signedInBrowser(port: number, base: string): Promise<ReturnType<typeof browser>> {
  const { out } = await openCli(port, '--no-browser')
  const page = browser(base)
  const signedIn = await page('/webchat/access/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: ticketIn(out) }) })
  expect(signedIn.status).toBe(200)
  return page
}

const rpcCall = (method: string) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ method }) })

/**
 * The operator pages for an owner's browser session (getloopscale/loopzero#55): on 2026-12-09 each
 * of the 14 pages asked for the control token on top of the one the chat had used. A browser that
 * holds an owner's session reaches the admin RPC and the browsers route under `/webchat/operator/`;
 * the control token stays on the server.
 */
describe('the operator routes for an owner browser session', () => {
  it('answers an admin RPC call from a signed-in browser', async () => {
    const { app, base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })
    const page = await signedInBrowser(app.address().port, base)

    const answered = await page('/webchat/operator/rpc', rpcCall('status'))

    expect(answered.status).toBe(200)
    expect(await answered.json()).toMatchObject({ ok: true })
  })

  it('lists the browsers for a signed-in browser', async () => {
    const { app, base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })
    const page = await signedInBrowser(app.address().port, base)

    const listed = await page('/webchat/operator/browsers')

    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { sessions: unknown[] }).sessions).toHaveLength(1)
  })

  it('refuses a browser with no session', async () => {
    const { base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })

    const refused = await browser(base)('/webchat/operator/rpc', rpcCall('status'))

    expect(refused.status).toBe(401)
  })

  it('refuses the WebChat token, which opens the chat only', async () => {
    const { base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })

    const refused = await fetch(`${base}/webchat/operator/rpc`, {
      ...rpcCall('status'),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${WEBCHAT_TOKEN}` },
    })

    expect(refused.status).toBe(401)
  })

  it('refuses a call another site makes with the owner cookie', async () => {
    const { app, base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })
    const page = await signedInBrowser(app.address().port, base)

    const refused = await page('/webchat/operator/rpc', { ...rpcCall('status'), headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' } })

    expect(refused.status).toBe(401)
  })

  it('says the admin RPC is off when it is', async () => {
    const { app, base } = await start({})
    const page = await signedInBrowser(app.address().port, base)

    const off = await page('/webchat/operator/rpc', rpcCall('status'))

    expect(off.status).toBe(404)
  })
})
