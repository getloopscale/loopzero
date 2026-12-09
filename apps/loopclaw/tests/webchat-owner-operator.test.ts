// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The operator pages for a browser that holds an owner's session (getloopscale/loopzero#55): on
 * 2026-12-09 each page asked for the control token on top of the sign-in the chat had used. The page
 * now calls `/webchat/operator/rpc` with its cookie, and asks for the token only when that is refused.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  history.replaceState(null, '', '/')
})

const STATUS = { status: 'ok', model: 'some/model', uptimeMs: 1000, channels: [], scheduledJobs: 0 }

/** The server of a browser that holds a session; `rpc` answers `/webchat/operator/rpc` for each method. */
function ownerServer(rpc: (method: string) => Response) {
  const calls: { path: string; authorization: string | null }[] = []
  const routes = (request: Request): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url)
    if (pathname === '/webchat/access/session') return Promise.resolve(Response.json({ kind: 'paired', expiresAt: Date.now() + 60_000 }))
    if (!pathname.startsWith('/webchat/operator/') && !pathname.startsWith('/api/')) return Promise.resolve(undefined)
    calls.push({ path: pathname, authorization: request.headers.get('authorization') })
    return request.json().then((body: { method?: string }) => rpc(body.method ?? ''))
  }
  return { routes, calls }
}

const answers = (method: string): Response =>
  Response.json({ ok: true, payload: method === 'commands.list' ? { methods: ['status'] } : STATUS })

const gateShown = (): boolean => page!.container.textContent?.includes('Operator access') === true

describe('the operator pages for an owner browser session', () => {
  it('open with the session, with no token asked', async () => {
    const server = ownerServer(answers)

    page = await mountWebchat({ token: false, routes: server.routes, url: '/webchat#overview', until: 'page' })

    await vi.waitFor(() => expect(page!.container.textContent).toContain('some/model'))
    expect(gateShown()).toBe(false)
  })

  it('call the owner route with the cookie and no Authorization header', async () => {
    const server = ownerServer(answers)

    page = await mountWebchat({ token: false, routes: server.routes, url: '/webchat#overview', until: 'page' })

    await vi.waitFor(() => expect(server.calls.length).toBeGreaterThan(0))
    expect(server.calls.every((call) => call.path === '/webchat/operator/rpc' && call.authorization === null)).toBe(true)
  })

  it('ask for the control token once the instance refuses the session', async () => {
    const server = ownerServer(() => Response.json({ error: 'unauthorized' }, { status: 401 }))

    page = await mountWebchat({ token: false, routes: server.routes, url: '/webchat#overview', until: 'page' })

    await vi.waitFor(() => expect(gateShown()).toBe(true))
  })

  it('still ask a tab signed in with the WebChat token for the control token', async () => {
    page = await mountWebchat({ url: '/webchat#overview', until: 'page' })

    await vi.waitFor(() => expect(gateShown()).toBe(true))
  })
})
