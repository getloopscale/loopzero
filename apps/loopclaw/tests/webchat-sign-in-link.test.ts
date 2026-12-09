// @vitest-environment happy-dom
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createBrowserAccess, createSignInLinks, openBrowserSessionStore } from 'loopzero-host/browser-access'
import { afterEach, describe, expect, it } from 'vitest'

import { WEBCHAT_ROUTE } from '../src/webchat/paths.js'
import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The WebChat opened from a `loopclaw open` link (getloopscale/loopzero#60): the page spends the
 * ticket in the fragment, takes it out of the address bar and opens the chat with no token typed.
 */

let page: MountedWebchat | undefined

afterEach(async () => {
  await page?.unmount()
  page = undefined
  history.replaceState(null, '', '/')
})

function browserAccess() {
  const sessions = openBrowserSessionStore({ file: join(mkdtempSync(join(tmpdir(), 'webchat-link-')), 's.json') })
  const signInLinks = createSignInLinks({ sessions })
  const access = createBrowserAccess({ basePath: WEBCHAT_ROUTE, cookieName: 'loopclaw_session', sessions, signInLinks })
  return { access, ticket: () => signInLinks.issue().ticket }
}

describe('the WebChat opened from a sign-in link', () => {
  it('opens the chat with no token typed', async () => {
    const { access, ticket } = browserAccess()

    page = await mountWebchat({ token: false, access, url: `/webchat#signin=${ticket()}` })

    expect(page.container.querySelector('textarea')).not.toBeNull()
  })

  it('takes the ticket out of the address bar', async () => {
    const { access, ticket } = browserAccess()

    page = await mountWebchat({ token: false, access, url: `/webchat?x=1#signin=${ticket()}` })

    expect(location.hash).toBe('')
    expect(`${location.pathname}${location.search}`).toBe('/webchat?x=1')
  })

  it('shows the token form and says the link is spent when the server refuses the ticket', async () => {
    const { access } = browserAccess()

    page = await mountWebchat({ token: false, access, url: `/webchat#signin=${'x'.repeat(43)}`, until: 'gate' })

    expect(page.container.querySelector('[role="alert"]')?.textContent).toContain('loopclaw open')
  })
})
