// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createWebchatRoutes, type WebchatOverview } from '../src/webchat/routes.js'

const TOKEN = 'r'.repeat(40)

let root: Root | undefined
let container: HTMLElement

/** Mount the page for an owner whose tab already holds the token, against routes with this overview. */
async function mountWith(overview: (() => WebchatOverview) | undefined): Promise<void> {
  vi.resetModules()
  const page = await import('../web/chat-app.js')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.setItem('loopclaw.webchat.token', TOKEN)
  const handle = createWebchatRoutes({
    token: TOKEN,
    assetsDir: '/unused',
    turnFor: () => () => Promise.resolve({ ok: true }),
    ...(overview === undefined ? {} : { overview }),
  })
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    handle(new Request(new URL(String(input), 'http://127.0.0.1'), init)),
  )
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(page.ChatApp))
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  container.remove()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('the WebChat rail', () => {
  it('names the model, the platforms the agent answers on and the scheduled jobs', async () => {
    await mountWith(() => ({
      model: 'openrouter/anthropic/claude-sonnet-4.5',
      platforms: ['telegram', 'google-chat'],
      schedules: [{ id: 'j1', name: 'Morning brief', cron: '0 8 * * *', timezone: 'UTC' }],
    }))

    await vi.waitFor(() =>
      expect(container.querySelector('aside')?.textContent).toContain('Telegram'),
    )
    const rail = container.querySelector('aside')!.textContent
    expect(rail).toContain('claude-sonnet-4.5')
    expect(rail).not.toContain('openrouter/')
    expect(rail).toContain('Google Chat')
    expect(rail).toContain('Morning brief')
    expect(rail).toContain('0 8 * * * UTC')
  })

  it('says so when nothing is scheduled', async () => {
    await mountWith(() => ({ model: 'm', platforms: [], schedules: [] }))

    await vi.waitFor(() =>
      expect(container.querySelector('aside')?.textContent).toContain('Nothing scheduled'),
    )
  })

  it('keeps the chat usable when the server gives no overview', async () => {
    await mountWith(undefined)

    await vi.waitFor(() => expect(container.querySelector('textarea')).not.toBeNull())
    expect(container.querySelector('aside .claw-surface')).toBeNull()
    expect(container.querySelector('header h1')?.textContent).toBe('LoopClaw')
  })

  it('starts an empty conversation from the rail', async () => {
    await mountWith(undefined)
    const textarea = await vi.waitFor(() => {
      const found = container.querySelector('textarea')
      if (found === null) throw new Error('the composer is not on the page yet')
      return found
    })
    const first = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Plan my week from what I tell you next',
    )!
    await act(async () => first.click())
    expect(textarea.value).toBe('Plan my week from what I tell you next')

    const fresh = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'New conversation',
    )!
    await act(async () => fresh.click())

    expect(container.querySelector('textarea')!.value).toBe('')
  })
})
