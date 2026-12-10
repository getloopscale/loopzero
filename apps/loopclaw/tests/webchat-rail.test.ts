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
    await act(async () => button('New chat').click())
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
    await act(async () => button('New chat').click())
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

    expect(button('Ny chatt')).toBeDefined()
    expect(container.querySelector('aside')!.textContent).toContain('Kanaler')
    expect(container.querySelector('main')!.textContent).toContain('Redo när du är det.')
  })
})

/** The menu item with this name, once the overview has put its count beside it. */
async function place(label: string): Promise<HTMLButtonElement> {
  return vi.waitFor(() => {
    const found = [...container.querySelectorAll<HTMLButtonElement>('aside button')].find(
      (b) => b.querySelector('.claw-place-label')?.textContent === label,
    )
    if (found?.querySelector('.claw-place-count') == null) {
      throw new Error(`the menu has no counted item "${label}" yet`)
    }
    return found
  })
}

describe('the pages of the instance', () => {
  const overview = (): WebchatOverview => ({
    model: 'openrouter/anthropic/claude-sonnet-4.5',
    platforms: ['telegram', 'google-chat'],
    schedules: [{ id: 'j1', name: 'Morning brief', cron: '0 8 * * *', timezone: 'UTC' }],
  })

  it('names the model in the top bar without the provider path', async () => {
    await mountWith(overview)

    await vi.waitFor(() =>
      expect(container.querySelector('.claw-now')?.textContent).toContain('claude-sonnet-4.5'),
    )
    expect(container.querySelector('.claw-now')!.textContent).not.toContain('openrouter/')
  })

  it('counts the channels and the scheduled jobs in the menu', async () => {
    await mountWith(overview)

    const channels = await place('Channels')
    const schedules = await place('Schedules')

    // WebChat itself is a channel, beside the two platforms.
    expect(channels.querySelector('.claw-place-count')!.textContent).toBe('3')
    expect(schedules.querySelector('.claw-place-count')!.textContent).toBe('1')
  })

  it('lists the platforms the agent answers on in the channels page', async () => {
    await mountWith(overview)

    const channels = await place('Channels')
    await act(async () => channels.click())

    const page = container.querySelector('main')!.textContent
    expect(page).toContain('WebChat')
    expect(page).toContain('Telegram')
    expect(page).toContain('Google Chat')
    expect(channels.getAttribute('aria-current')).toBe('page')
  })

  it('lists each scheduled job with its cron expression and time zone', async () => {
    await mountWith(overview)

    const schedules = await place('Schedules')
    await act(async () => schedules.click())

    const cells = [...container.querySelectorAll('main td')].map((cell) => cell.textContent)
    expect(cells).toEqual(['Morning brief', '0 8 * * *', 'UTC'])
  })

  it('counts a job scheduled during a reply once the reply ends', async () => {
    // loopclaw 0.5.2, 2026-12-10: a reminder the agent scheduled from a request fired two minutes
    // later, while the menu and the schedules page still said nothing was scheduled.
    const jobs: WebchatOverview['schedules'][number][] = []
    await mountWith(() => ({ model: 'm', platforms: [], schedules: [...jobs] }))
    const schedules = await place('Schedules')
    jobs.push({ id: 'water', name: 'Drink water', cron: '@at 2026-12-10T01:15:28Z' })

    await send('remind me')

    await vi.waitFor(() =>
      expect(schedules.querySelector('.claw-place-count')!.textContent).toBe('1'),
    )
  })

  it('lists a job scheduled since the page loaded when the schedules page opens', async () => {
    const jobs: WebchatOverview['schedules'][number][] = []
    await mountWith(() => ({ model: 'm', platforms: [], schedules: [...jobs] }))
    const schedules = await place('Schedules')
    jobs.push({ id: 'brief', name: 'Morning brief', cron: '0 8 * * *', timezone: 'UTC' })

    await act(async () => schedules.click())

    await vi.waitFor(() =>
      expect([...container.querySelectorAll('main td')].map((cell) => cell.textContent)).toEqual([
        'Morning brief',
        '0 8 * * *',
        'UTC',
      ]),
    )
  })

  it('says so when nothing is scheduled', async () => {
    await mountWith(() => ({ model: 'm', platforms: [], schedules: [] }))

    const schedules = await place('Schedules')
    await act(async () => schedules.click())

    expect(container.querySelector('main')!.textContent).toContain('Nothing scheduled')
  })

  it('comes back to the conversation from a page of the instance', async () => {
    await mountWith(overview)
    const channels = await place('Channels')
    await act(async () => channels.click())

    await act(async () => button('Chat').click())

    expect(container.querySelector('textarea')).not.toBeNull()
  })
})

describe('the WebChat menu', () => {
  it('hides and shows again', async () => {
    await mountWith(undefined)
    await vi.waitFor(() => expect(container.querySelector('aside')).not.toBeNull())

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Hide the menu"]')!.click(),
    )
    expect(container.querySelector('aside')).toBeNull()

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Show the menu"]')!.click(),
    )
    expect(container.querySelector('aside')).not.toBeNull()
  })

  it('keeps the chat usable when the server gives no overview', async () => {
    await mountWith(undefined)

    await vi.waitFor(() => expect(container.querySelector('textarea')).not.toBeNull())
    expect(container.querySelector('.claw-now')).toBeNull()
    expect(container.querySelector('.claw-place-count')).toBeNull()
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
      (button) => button.textContent === 'New chat',
    )!
    await act(async () => fresh.click())

    expect(container.querySelector('textarea')!.value).toBe('')
  })
})
