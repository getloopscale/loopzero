// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * Added in getloopscale/loopzero#54: a shell command waiting for the owner shows in the chat of the
 * owner's browser, with the answers a channel gives. On 2026-12-09 no command could be approved from the web.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  history.replaceState(null, '', '/')
})

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

/** The server of a browser holding the owner's session, with one command waiting until it is answered. */
function ownerServer() {
  const answers: unknown[] = []
  const asked: string[] = []
  const routes = async (request: Request): Promise<Response | undefined> => {
    const { pathname } = new URL(request.url)
    if (pathname === '/webchat/access/session')
      return Response.json({ kind: 'paired', expiresAt: Date.now() + 60_000 })
    if (!pathname.startsWith('/webchat/approvals')) return undefined
    asked.push(`${request.method} ${pathname}`)
    if (request.method === 'POST') {
      answers.push(await request.json())
      return new Response(null, { status: 204 })
    }
    const pending =
      answers.length === 0
        ? [{ id: ID, command: 'node --version', expiresAt: Date.now() + 60_000 }]
        : []
    return Response.json({ pending })
  }
  return { routes, answers, asked }
}

const allowOnce = (): HTMLButtonElement | undefined =>
  [...page!.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Allow once',
  )

describe('commands waiting in the chat of the owner browser', () => {
  it('shows the command with its answers', async () => {
    const server = ownerServer()

    page = await mountWebchat({ token: false, routes: server.routes })
    await page.send('run node --version')

    await vi.waitFor(() =>
      expect(page!.container.querySelector('.claw-waiting')?.textContent).toContain(
        'node --version',
      ),
    )
    expect(allowOnce()).toBeDefined()
  })

  it('sends the answer for that command and drops the card', async () => {
    const server = ownerServer()
    page = await mountWebchat({ token: false, routes: server.routes })
    await page.send('run node --version')
    await vi.waitFor(() => expect(allowOnce()).toBeDefined())

    await act(async () => allowOnce()!.click())

    await vi.waitFor(() => expect(server.answers).toEqual([{ answer: 'once' }]))
    expect(server.asked).toContain(`POST /webchat/approvals/${ID}`)
    await vi.waitFor(() => expect(page!.container.querySelector('.claw-waiting')).toBeNull())
  })

  it('asks nothing for a tab holding only the WebChat token', async () => {
    const server = ownerServer()

    page = await mountWebchat({ routes: server.routes })
    await page.send('run node --version')
    await new Promise((resolve) => setTimeout(resolve, 200))

    expect(server.asked).toEqual([])
  })
})
