// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createWebchatRoutes, type WebchatOverview } from '../src/webchat/routes.js'

const TOKEN = 'r'.repeat(40)

let root: Root | undefined
let container: HTMLElement
/** The body of each chat post the page made. */
let posted: { sessionId?: string }[] = []

/** Mount the page for an owner whose tab already holds the token, against routes with this overview. */
async function mountWith(overview: (() => WebchatOverview) | undefined): Promise<void> {
  vi.resetModules()
  const page = await import('../web/chat-app.js')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  sessionStorage.setItem('loopclaw.webchat.token', TOKEN)
  const handle = createWebchatRoutes({
    token: TOKEN,
    assetsDir: '/unused',
    turnFor: () => (message, emit) => {
      emit({ type: 'text_delta', content: `answer to ${message}` })
      return Promise.resolve({ ok: true })
    },
    ...(overview === undefined ? {} : { overview }),
  })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input), 'http://127.0.0.1'), init)
    if (request.method === 'POST') posted.push((await request.clone().json()) as { sessionId?: string })
    return handle(request)
  })
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(page.ChatApp))
  })
}

beforeEach(() => {
  posted = []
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

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) => b.textContent === label)
  if (found === undefined) throw new Error(`no button reads "${label}"`)
  return found
}

async function send(message: string): Promise<void> {
  const textarea = container.querySelector('textarea')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      message,
    )
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => textarea.form!.requestSubmit())
  await vi.waitFor(() => expect(container.textContent).toContain(`answer to ${message}`))
}

describe('the conversations of a tab', () => {
  it('lists each conversation by its first message and brings one back with its messages', async () => {
    await mountWith(undefined)
    await vi.waitFor(() => expect(container.querySelector('textarea')).not.toBeNull())
    await send('first topic')
    await act(async () => button('New conversation').click())
    expect(container.querySelector('main')!.textContent).not.toContain('first topic')
    await send('second topic')

    const listed = [...container.querySelectorAll('[aria-label="Conversations"] button')].map(
      (b) => b.textContent,
    )
    expect(listed).toEqual(['second topic', 'first topic'])

    await act(async () => button('first topic').click())

    const thread = container.querySelector('main')!.textContent
    expect(thread).toContain('answer to first topic')
    expect(thread).not.toContain('second topic')
    expect(button('first topic').getAttribute('aria-current')).toBe('true')
  })

  it('sends each conversation under a chat id of its own, and the same one for a follow-up', async () => {
    await mountWith(undefined)
    await vi.waitFor(() => expect(container.querySelector('textarea')).not.toBeNull())
    await send('one')
    await send('one again')
    await act(async () => button('New conversation').click())
    await send('two')

    const ids = posted.map((body) => body.sessionId)
    expect(ids[0]).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/)
    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
  })
})

describe('the WebChat page in Swedish', () => {
  it('shows its own labels in the language the owner picks', async () => {
    await mountWith(() => ({ model: 'm', platforms: [], schedules: [] }))
    await vi.waitFor(() => expect(container.querySelector('select')).not.toBeNull())
    const select = container.querySelector('select')!

    await act(async () => {
      select.value = 'sv'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    expect(button('Ny konversation')).toBeDefined()
    expect(container.querySelector('aside')!.textContent).toContain('Kanaler')
    expect(container.querySelector('main')!.textContent).toContain('Vad kan jag göra för dig?')
  })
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
