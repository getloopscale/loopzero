// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The WebChat works on a page that is not a secure context (getloopscale/loopzero#50). Served over
 * plain HTTP from a LAN or container address, Chrome leaves `crypto.randomUUID` undefined and keeps
 * `crypto.getRandomValues` (observed 2026-12-09 on `http://172.17.0.5:9788`). The page called
 * `randomUUID` for each new conversation and went blank after the token.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
})

/**
 * The code that runs in the browser (the page and the framework's client) as an insecure origin sees
 * it: crypto without `randomUUID`. The WebChat routes share this realm in the test but run in Node in
 * production, where `randomUUID` exists, so a read from anywhere else gets the real one.
 */
const BROWSER_SIDE = /apps\/loopclaw\/web\/|packages\/agents\/src\/client\/|loopzero-agents\/dist\/client/

function insecureCrypto(): void {
  const real = globalThis.crypto
  const insecure = new Proxy(real, {
    get(target, key) {
      // Only the frame that reads the value counts: the routes run under the client's fetch call.
      const reader = String(new Error().stack).split('\n')[2] ?? ''
      if (key === 'randomUUID' && BROWSER_SIDE.test(reader)) return undefined
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value
    },
  })
  vi.stubGlobal('crypto', insecure)
}

describe('the WebChat outside a secure context', () => {
  it('opens and answers a message without crypto.randomUUID', async () => {
    page = await mountWebchat({ beforeImport: insecureCrypto })

    await page.send('hello')

    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer to hello'))
  })

  it('starts a new chat without crypto.randomUUID', async () => {
    page = await mountWebchat({ beforeImport: insecureCrypto })
    await page.send('first')
    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer to first'))

    await act(async () => page!.button('New chat').click())
    await page.send('second')

    await vi.waitFor(() => expect(page!.container.textContent).toContain('answer to second'))
    expect(page.posted.map((body) => body.sessionId)).toHaveLength(2)
  })
})
