import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  BrowserAccessError,
  createBrowserAccess,
  createMiniAppLaunchTickets,
  createTelegramMiniAppSignIn,
  type MiniAppLaunchTickets,
  miniAppLaunchUrl,
  openBrowserSessionStore,
  signTelegramInitData,
} from '../../src/browser-access/index.js'

const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const OWNER = '42'
const START = 1_800_000_000_000

/** A clock the test moves by hand. */
function clock() {
  let at = START
  return {
    now: () => at,
    advance: (ms: number): void => {
      at += ms
    },
  }
}

const initDataFor = (id: number, now: number): string =>
  signTelegramInitData(
    {
      auth_date: String(Math.floor(now / 1000)),
      user: JSON.stringify({ id, first_name: 'A' }),
    },
    BOT_TOKEN,
  )

describe('createMiniAppLaunchTickets', () => {
  it('issues a ticket the same user can consume once, within five minutes', () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const { ticket, expiresAt } = tickets.issue(OWNER)
    expect(ticket).toMatch(/^[\w-]{43}$/)
    expect(expiresAt).toBe(START + 300_000)
    time.advance(299_999)
    expect(tickets.consume(ticket, OWNER)).toBe('ok')
    expect(tickets.consume(ticket, OWNER)).toBe('unknown')
  })

  it('refuses a ticket after five minutes as expired', () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const { ticket } = tickets.issue(OWNER)
    time.advance(300_000)
    expect(tickets.consume(ticket, OWNER)).toBe('expired')
  })

  it('refuses a ticket presented by another user, and burns it', () => {
    const tickets = createMiniAppLaunchTickets()
    const { ticket } = tickets.issue(OWNER)
    expect(tickets.consume(ticket, '7')).toBe('wrong_user')
    expect(tickets.consume(ticket, OWNER)).toBe('unknown')
  })

  it('refuses to issue a ticket for a user id that is not numeric', () => {
    const tickets = createMiniAppLaunchTickets()
    expect(() => tickets.issue('@owner')).toThrow(BrowserAccessError)
    expect(() => tickets.issue('@owner')).toThrow(
      'a launch ticket is bound to a numeric Telegram user id',
    )
  })
})

describe('miniAppLaunchUrl', () => {
  it('puts the ticket in the fragment, which the browser never sends to a server', () => {
    const url = miniAppLaunchUrl('https://claw.example/webchat/telegram', 'TICKET-1')
    expect(url).toBe('https://claw.example/webchat/telegram#launchTicket=TICKET-1')
  })

  it('refuses a URL that is not HTTPS', () => {
    expect(() => miniAppLaunchUrl('http://claw.example/webchat/telegram', 'T')).toThrow(
      BrowserAccessError,
    )
  })
})

function signInWith(tickets: MiniAppLaunchTickets, now: () => number) {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'launch-')), 's.json'),
    now,
  })
  return createTelegramMiniAppSignIn({
    botToken: BOT_TOKEN,
    sessions,
    isOwner: (id) => id === OWNER,
    launchTickets: tickets,
    now,
  })
}

describe('Mini App sign-in with a launch ticket', () => {
  it('signs the owner in with the ticket issued to them', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    const { ticket } = tickets.issue(OWNER)
    const result = await signIn.signIn(initDataFor(42, time.now()), ticket)
    expect(result.ok).toBe(true)
  })

  it('refuses a ticket issued to another user', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    const { ticket } = tickets.issue('7')
    const result = await signIn.signIn(initDataFor(42, time.now()), ticket)
    expect(result).toEqual({ ok: false, reason: 'launch_ticket_wrong_user' })
  })

  it('refuses an expired ticket', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    const { ticket } = tickets.issue(OWNER)
    time.advance(300_000)
    const result = await signIn.signIn(initDataFor(42, time.now()), ticket)
    expect(result).toEqual({ ok: false, reason: 'launch_ticket_expired' })
  })

  it('refuses a ticket used twice, even with fresh initData', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    const { ticket } = tickets.issue(OWNER)
    expect((await signIn.signIn(initDataFor(42, time.now()), ticket)).ok).toBe(true)
    time.advance(1_000)
    const again = await signIn.signIn(initDataFor(42, time.now()), ticket)
    expect(again).toEqual({ ok: false, reason: 'launch_ticket_unknown' })
  })

  it('leaves the ticket unspent when the initData is forged', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    const { ticket } = tickets.issue(OWNER)
    const forged = initDataFor(42, time.now()).replace('first_name', 'first_namf')
    expect((await signIn.signIn(forged, ticket)).ok).toBe(false)
    expect(tickets.consume(ticket, OWNER)).toBe('ok')
  })

  it('signs in without a ticket, as from the menu button', async () => {
    const time = clock()
    const tickets = createMiniAppLaunchTickets({ now: time.now })
    const signIn = signInWith(tickets, time.now)
    expect((await signIn.signIn(initDataFor(42, time.now()))).ok).toBe(true)
  })

  it('refuses any ticket when the sign-in has no ticket store', async () => {
    const time = clock()
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'launch-')), 's.json'),
      now: time.now,
    })
    const signIn = createTelegramMiniAppSignIn({
      botToken: BOT_TOKEN,
      sessions,
      isOwner: (id) => id === OWNER,
      now: time.now,
    })
    const result = await signIn.signIn(initDataFor(42, time.now()), 'anything')
    expect(result).toEqual({ ok: false, reason: 'launch_ticket_unknown' })
  })
})

describe('the sign-in route with a launch ticket', () => {
  function routes() {
    const sessions = openBrowserSessionStore({
      file: join(mkdtempSync(join(tmpdir(), 'launch-')), 's.json'),
    })
    const tickets = createMiniAppLaunchTickets()
    const telegram = createTelegramMiniAppSignIn({
      botToken: BOT_TOKEN,
      sessions,
      isOwner: (id) => id === OWNER,
      launchTickets: tickets,
    })
    return { tickets, access: createBrowserAccess({ basePath: '/app', sessions, telegram }) }
  }
  const post = (access: ReturnType<typeof routes>['access'], body: unknown) =>
    access.handle(
      new Request('https://panel.test/app/access/telegram', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    ) as Promise<Response>

  it('signs in with a valid ticket and refuses its second use 401', async () => {
    const { tickets, access } = routes()
    const { ticket } = tickets.issue(OWNER)
    // auth_date has whole seconds. Both sign-ins read one clock and sit 5s apart, so the second
    // initData never repeats the first and the replay guard cannot answer before the ticket check.
    const now = Date.now()
    const first = await post(access, {
      initData: initDataFor(42, now),
      launchTicket: ticket,
    })
    expect(first.status).toBe(200)
    const second = await post(access, {
      initData: initDataFor(42, now - 5_000),
      launchTicket: ticket,
    })
    expect(second.status).toBe(401)
    expect(((await second.json()) as { error: string }).error).toBe('launch_ticket_unknown')
  })

  it('refuses a launchTicket that is not a string 400', async () => {
    const { access } = routes()
    const response = await post(access, { initData: initDataFor(42, Date.now()), launchTicket: 1 })
    expect(response.status).toBe(400)
  })

  it('serves a boot script that sends the fragment ticket with the initData', async () => {
    const { access } = routes()
    const boot = (await access.handle(new Request('https://panel.test/app/access/mini-app.js')))!
    const script = await boot.text()
    expect(script).toContain("get('launchTicket')")
    expect(script).toContain('launchTicket')
  })
})
