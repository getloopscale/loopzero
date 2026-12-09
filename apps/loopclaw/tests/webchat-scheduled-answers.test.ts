// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The answer of a job scheduled from a WebChat chat shows in that chat (getloopscale/loopzero#53).
 * A WebChat chat has no adapter to push to, so the page reads the answers back from the server.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  history.replaceState(null, '', '/')
})

function ownerServer(messages: { at: number; text: string }[]) {
  const asked: string[] = []
  const routes = (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url)
    if (url.pathname === '/webchat/access/session') return Promise.resolve(Response.json({ kind: 'paired', expiresAt: Date.now() + 60_000 }))
    if (url.pathname !== '/webchat/scheduled') return Promise.resolve(undefined)
    asked.push(url.searchParams.get('chat') ?? '')
    return Promise.resolve(Response.json({ messages }))
  }
  return { routes, asked }
}

describe('scheduled answers in the chat of the owner browser', () => {
  it("shows a job's answer in the chat that scheduled it", async () => {
    const server = ownerServer([{ at: Date.now(), text: 'scheduling test: ok' }])

    page = await mountWebchat({ token: false, routes: server.routes })
    await page.send('in 2 minutes send me scheduling test: ok here')

    await vi.waitFor(() => expect(page!.container.querySelector('.claw-scheduled')?.textContent).toContain('scheduling test: ok'))
    expect(server.asked.every((chat) => chat.length > 0)).toBe(true)
  })

  it('asks nothing for a tab holding only the WebChat token', async () => {
    const server = ownerServer([])

    page = await mountWebchat({ routes: server.routes })
    await page.send('hello')
    await new Promise((resolve) => setTimeout(resolve, 200))

    expect(server.asked).toEqual([])
  })
})
