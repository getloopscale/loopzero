import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  browserAccessAdminRoute,
  createBrowserAccess,
  createSignInLinks,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'

/**
 * A one-use sign-in link an owner mints from a surface they already hold, so a browser opens the app
 * signed in without pasting the master token (getloopscale/loopzero#60). On 2026-12-09 opening the
 * LoopClaw WebChat meant finding its token in the configuration; OpenClaw printed a link.
 */

const ORIGIN = 'https://panel.test'
const MASTER = 'master-token-value-0123456789abcdef'

function setup(options: { now?: () => number } = {}) {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'links-')), 's.json'),
  })
  const signInLinks = createSignInLinks({
    sessions,
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  const access = createBrowserAccess({ basePath: '/app', sessions, signInLinks })
  const admin = browserAccessAdminRoute(access, {
    path: '/admin/browsers',
    authorize: (request) => request.headers.get('authorization') === `Bearer ${MASTER}`,
  })
  const call = async (
    handler: (r: Request) => Promise<Response | undefined>,
    path: string,
    init: RequestInit = {},
  ) => {
    const response = await handler(new Request(`${ORIGIN}${path}`, init))
    if (response === undefined) throw new Error(`${path} was not answered`)
    return response
  }
  const mint = () =>
    call(admin, '/admin/browsers/link', {
      method: 'POST',
      headers: { authorization: `Bearer ${MASTER}` },
    })
  const redeem = (ticket: unknown) =>
    call(access.handle, '/app/access/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
  return { access, mint, redeem }
}

describe('sign-in links', () => {
  it('an owner mints a ticket with the master token', async () => {
    const { mint } = setup()

    const minted = await mint()

    expect(minted.status).toBe(201)
    expect(await minted.json()).toMatchObject({
      ticket: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: expect.any(Number),
    })
  })

  it('minting without the master token is refused', async () => {
    const { access } = setup()
    const admin = browserAccessAdminRoute(access, {
      path: '/admin/browsers',
      authorize: () => false,
    })

    const refused = await admin(new Request(`${ORIGIN}/admin/browsers/link`, { method: 'POST' }))

    expect(refused?.status).toBe(401)
  })

  it('the ticket signs a browser in with the session cookie', async () => {
    const { access, mint, redeem } = setup()
    const { ticket } = (await (await mint()).json()) as { ticket: string }

    const signedIn = await redeem(ticket)

    expect(signedIn.status).toBe(200)
    const cookie = signedIn.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    const next = new Request(`${ORIGIN}/app/chat`, { headers: { cookie: cookie.split(';')[0]! } })
    expect(access.sessionOf(next)?.kind).toBe('paired')
  })

  it('a ticket signs in once', async () => {
    const { mint, redeem } = setup()
    const { ticket } = (await (await mint()).json()) as { ticket: string }
    await redeem(ticket)

    const again = await redeem(ticket)

    expect(again.status).toBe(410)
    expect(again.headers.get('set-cookie')).toBeNull()
  })

  it('a ticket past its lifetime signs no one in', async () => {
    let clock = 1_000_000
    const { mint, redeem } = setup({ now: () => clock })
    const { ticket } = (await (await mint()).json()) as { ticket: string }

    clock += 5 * 60_000 + 1
    const late = await redeem(ticket)

    expect(late.status).toBe(410)
  })

  it('an unknown or malformed ticket is refused', async () => {
    const { redeem } = setup()

    expect((await redeem('x'.repeat(43))).status).toBe(410)
    expect((await redeem(42)).status).toBe(400)
  })

  it('without sign in links the route is off', async () => {
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'links-')), 's.json'),
    })
    const access = createBrowserAccess({ sessions })

    const off = await access.handle(
      new Request(`${ORIGIN}/access/link`, { method: 'POST', body: '{}' }),
    )

    expect(off?.status).toBe(404)
  })
})

describe('sign-in links held at once', () => {
  it('drops the oldest ticket past the most held at once', async () => {
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'links-')), 's.json'),
    })
    const links = createSignInLinks({ sessions, maxOutstanding: 2 })
    const oldest = links.issue().ticket
    const kept = [links.issue().ticket, links.issue().ticket]

    expect((await links.redeem(oldest, 'a browser')).ok).toBe(false)
    for (const ticket of kept) expect((await links.redeem(ticket, 'a browser')).ok).toBe(true)
  })
})
