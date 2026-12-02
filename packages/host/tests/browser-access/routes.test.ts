import { createHmac } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  BrowserAccessError,
  browserAccessAdminRoute,
  createBrowserAccess,
  createBrowserPairing,
  createTelegramMiniAppSignIn,
  openBrowserSessionStore,
  setTelegramMenuButton,
} from '../../src/browser-access/index.js'

const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const ORIGIN = 'https://panel.test'
const MASTER = 'master-token-value-0123456789abcdef'

function signLikeTelegram(fields: Record<string, string>): string {
  // eslint-disable-next-line sonarjs/hardcoded-secret-signatures -- Telegram's published constant, not a secret
  const secretKey = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
  const check = Object.keys(fields)
    .sort((a, b) => (a < b ? -1 : 1))
    .map((key) => `${key}=${fields[key]}`)
    .join('\n')
  return new URLSearchParams({
    ...fields,
    hash: createHmac('sha256', secretKey).update(check).digest('hex'),
  }).toString()
}
const initDataFor = (id: number): string =>
  signLikeTelegram({
    auth_date: String(Math.floor(Date.now() / 1000)),
    user: JSON.stringify({ id, first_name: 'A' }),
  })

function setup() {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'access-')), 's.json'),
  })
  const pairing = createBrowserPairing({ sessions })
  const telegram = createTelegramMiniAppSignIn({
    botToken: BOT_TOKEN,
    sessions,
    isOwner: (id) => id === '42',
  })
  const access = createBrowserAccess({
    basePath: '/app',
    sessions,
    pairing,
    telegram,
    miniAppPage: {
      title: 'Panel',
      appScript: '/app/main.js',
      bodyHtml: '<div id="root"></div>',
      theme: { '--bg': 'bg_color' },
    },
  })
  const admin = browserAccessAdminRoute(access, {
    path: '/admin/browsers',
    authorize: (request) => request.headers.get('authorization') === `Bearer ${MASTER}`,
  })
  return { sessions, pairing, access, admin }
}

const send = async (
  handler: (r: Request) => Promise<Response | undefined>,
  path: string,
  init: RequestInit = {},
) => {
  const response = await handler(new Request(`${ORIGIN}${path}`, init))
  if (response === undefined) throw new Error(`${path} was not answered`)
  return response
}
/** The `name=value` of a Set-Cookie header, for the next request's Cookie header. */
const cookieOf = (response: Response): string =>
  (response.headers.get('set-cookie') ?? '').split(';')[0]!

describe('createBrowserAccess routes', () => {
  it('answers only its own paths', async () => {
    const { access } = setup()
    expect(await access.handle(new Request(`${ORIGIN}/app/chat`))).toBeUndefined()
  })

  it('sets the pairing request cookie HttpOnly, SameSite=Strict and scoped to the pairing path', async () => {
    const { access } = setup()
    const started = await send(access.handle, '/app/access/pair', { method: 'POST' })
    expect(started.status).toBe(201)
    expect(await started.json()).toMatchObject({
      code: expect.stringMatching(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/),
    })
    const cookie = started.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Path=/app/access/pair')
    expect(cookie).toContain('Secure')
  })

  it('pairs a browser: pending, then after approval a session cookie that lets it in', async () => {
    const { access, admin } = setup()
    const started = await send(access.handle, '/app/access/pair', { method: 'POST' })
    const { code } = (await started.json()) as { code: string }
    const pairingCookie = cookieOf(started)

    expect(
      (
        await send(access.handle, '/app/access/pair/claim', {
          method: 'POST',
          headers: { cookie: pairingCookie },
        })
      ).status,
    ).toBe(202)
    const approved = await send(admin, '/admin/browsers/approve', {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}` },
      body: JSON.stringify({ code }),
    })
    expect(approved.status).toBe(200)
    const claimed = await send(access.handle, '/app/access/pair/claim', {
      method: 'POST',
      headers: { cookie: pairingCookie },
    })
    expect(claimed.status).toBe(200)
    const session = claimed.headers.get('set-cookie') ?? ''
    expect(session).toMatch(/^loopzero_browser_session=lzb1\./)
    expect(session).toContain('Path=/app;')
    expect(session).toContain('HttpOnly')
    expect(session).not.toContain(MASTER)

    const check = new Request(`${ORIGIN}/app/chat`, {
      method: 'POST',
      headers: { cookie: cookieOf(claimed), 'sec-fetch-site': 'same-origin' },
    })
    expect(access.sessionOf(check)?.kind).toBe('paired')
    expect(
      (await send(access.handle, '/app/access/session', { headers: { cookie: cookieOf(claimed) } }))
        .status,
    ).toBe(200)
  })

  it('never lets a cross-site state-changing request in by its cookie', async () => {
    const { access, sessions } = setup()
    const { credential } = await sessions.issue({ kind: 'paired', label: 'x', ttlMs: 60_000 })
    const crossSite = new Request(`${ORIGIN}/app/chat`, {
      method: 'POST',
      headers: { cookie: `loopzero_browser_session=${credential}`, 'sec-fetch-site': 'cross-site' },
    })
    expect(access.sessionOf(crossSite)).toBeUndefined()
    expect(
      (
        await send(access.handle, '/app/access/pair', {
          method: 'POST',
          headers: { 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(403)
  })

  it('refuses a revoked session, by the owner route or by the browser ending its own', async () => {
    const { access, admin, sessions } = setup()
    const first = await sessions.issue({ kind: 'paired', label: 'one', ttlMs: 60_000 })
    const second = await sessions.issue({ kind: 'paired', label: 'two', ttlMs: 60_000 })
    const get = (credential: string) =>
      new Request(`${ORIGIN}/app/x`, {
        headers: { cookie: `loopzero_browser_session=${credential}` },
      })

    const revoked = await send(admin, `/admin/browsers/${first.session.id}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${MASTER}` },
    })
    expect(revoked.status).toBe(204)
    expect(access.sessionOf(get(first.credential))).toBeUndefined()

    const ended = await send(access.handle, '/app/access/session', {
      method: 'DELETE',
      headers: { cookie: `loopzero_browser_session=${second.credential}` },
    })
    expect(ended.status).toBe(204)
    expect(ended.headers.get('set-cookie')).toContain('Max-Age=0')
    expect(access.sessionOf(get(second.credential))).toBeUndefined()
  })

  it('lets only the master token use the owner route, never a browser session', async () => {
    const { admin, sessions } = setup()
    const { credential } = await sessions.issue({ kind: 'paired', label: 'x', ttlMs: 60_000 })
    expect((await send(admin, '/admin/browsers')).status).toBe(401)
    expect(
      (
        await send(admin, '/admin/browsers', {
          headers: { cookie: `loopzero_browser_session=${credential}` },
        })
      ).status,
    ).toBe(401)
    const listed = await send(admin, '/admin/browsers', {
      headers: { authorization: `Bearer ${MASTER}` },
    })
    expect(await listed.json()).toMatchObject({
      sessions: [{ label: 'x', kind: 'paired' }],
      pending: [],
    })
  })

  it('answers a wrong code 404 and, past the limit, 429 with Retry-After', async () => {
    const { admin } = setup()
    const approve = () =>
      send(admin, '/admin/browsers/approve', {
        method: 'POST',
        headers: { authorization: `Bearer ${MASTER}` },
        body: '{"code":"AAAA-AAAA"}',
      })
    for (let i = 0; i < 5; i += 1) expect((await approve()).status).toBe(404)
    const limited = await approve()
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
  })

  it('signs an owner in from the Mini App with a Secure session cookie', async () => {
    const { access } = setup()
    const signed = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData: initDataFor(42) }),
    })
    expect(signed.status).toBe(200)
    const cookie = signed.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).not.toContain(BOT_TOKEN)
  })

  it('refuses a Mini App user who is not an owner 403, and tampered initData 401', async () => {
    const { access } = setup()
    const stranger = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData: initDataFor(7) }),
    })
    expect(stranger.status).toBe(403)
    expect(stranger.headers.get('set-cookie')).toBeNull()
    expect(((await stranger.json()) as { message: string }).message).toContain('telegram:7')
    const tampered = initDataFor(42).replace('auth_date=', 'auth_date=1')
    expect(
      (
        await send(access.handle, '/app/access/telegram', {
          method: 'POST',
          body: JSON.stringify({ initData: tampered }),
        })
      ).status,
    ).toBe(401)
  })

  it("serves the Mini App page with Telegram's script allowed on that route only", async () => {
    const { access } = setup()
    const page = await send(access.handle, '/app/telegram')
    const policy = page.headers.get('content-security-policy') ?? ''
    expect(policy).toContain("script-src 'self' https://telegram.org/js/telegram-web-app.js;")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).not.toContain('unsafe-inline')
    const html = await page.text()
    expect(html.indexOf('telegram-web-app.js')).toBeLessThan(
      html.indexOf('/app/access/mini-app.js'),
    )
    expect(html).toContain('"theme":{"--bg":"bg_color"}')
    // The boot script is the page's own, served from the page's origin.
    const boot = await send(access.handle, '/app/access/mini-app.js')
    expect(boot.headers.get('content-type')).toContain('text/javascript')
    expect(await boot.text()).toContain('webApp.initData')
  })

  it('refuses initData signed more than five minutes ago 401 stale, with no cookie', async () => {
    const { access } = setup()
    const expired = signLikeTelegram({
      auth_date: String(Math.floor(Date.now() / 1000) - 301),
      user: JSON.stringify({ id: 42, first_name: 'A' }),
    })
    const response = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData: expired }),
    })
    expect(response.status).toBe(401)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(((await response.json()) as { error: string }).error).toBe('stale')
  })

  it('refuses the same signed initData a second time 401 replayed, with no cookie', async () => {
    const { access } = setup()
    const initData = initDataFor(42)
    const first = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData }),
    })
    expect(first.status).toBe(200)
    const second = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData }),
    })
    expect(second.status).toBe(401)
    expect(second.headers.get('set-cookie')).toBeNull()
    expect(((await second.json()) as { error: string }).error).toBe('replayed')
  })

  it('refuses the owner route to a Mini App session, as to a paired one', async () => {
    const { access, admin } = setup()
    const signed = await send(access.handle, '/app/access/telegram', {
      method: 'POST',
      body: JSON.stringify({ initData: initDataFor(42) }),
    })
    expect(signed.status).toBe(200)
    const refused = await send(admin, '/admin/browsers', {
      headers: { cookie: cookieOf(signed), 'sec-fetch-site': 'same-origin' },
    })
    expect(refused.status).toBe(401)
  })

  it('answers 404 on the pairing and Telegram routes while each is off', async () => {
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'access-')), 's.json'),
    })
    const access = createBrowserAccess({ sessions })
    expect((await send(access.handle, '/access/pair', { method: 'POST' })).status).toBe(404)
    expect(
      (await send(access.handle, '/access/telegram', { method: 'POST', body: '{}' })).status,
    ).toBe(404)
    expect((await send(access.handle, '/telegram')).status).toBe(404)
  })
})

describe('setTelegramMenuButton', () => {
  it('posts a web_app menu button for the chat to setChatMenuButton', async () => {
    const calls: { url: string; body: unknown }[] = []
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      return Response.json({ ok: true, result: true })
    }) as typeof fetch
    await setTelegramMenuButton({
      botToken: BOT_TOKEN,
      url: 'https://panel.test/app/telegram',
      chatId: '42',
      fetch: fake,
    })
    expect(calls).toEqual([
      {
        url: `https://api.telegram.org/bot${BOT_TOKEN}/setChatMenuButton`,
        body: {
          chat_id: 42,
          menu_button: {
            type: 'web_app',
            text: 'Open panel',
            web_app: { url: 'https://panel.test/app/telegram' },
          },
        },
      },
    ])
  })

  it('refuses an http URL before calling Telegram', async () => {
    await expect(
      setTelegramMenuButton({
        botToken: BOT_TOKEN,
        url: 'http://panel.test/x',
        fetch: (() => {
          throw new Error('called')
        }) as never,
      }),
    ).rejects.toThrow(/must be https/)
  })

  it("reports Telegram's refusal without the token", async () => {
    const fake = (async () =>
      Response.json(
        { ok: false, description: 'Bad Request: chat not found' },
        { status: 400 },
      )) as unknown as typeof fetch
    const refusal = await setTelegramMenuButton({
      botToken: BOT_TOKEN,
      url: 'https://panel.test/x',
      fetch: fake,
    }).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(BrowserAccessError)
    expect((refusal as Error).message).toBe(
      'setChatMenuButton answered 400: Bad Request: chat not found',
    )
    expect((refusal as Error).message).not.toContain(BOT_TOKEN)
  })
})
