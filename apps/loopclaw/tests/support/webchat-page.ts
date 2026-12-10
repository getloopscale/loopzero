import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { expect, vi } from 'vitest'

import type { BrowserAccess } from 'loopzero-host/browser-access'

import type { TurnRunner } from '../../src/control-plane/turn.js'
import { createWebchatRoutes, type WebchatOverview } from '../../src/webchat/routes.js'

/**
 * The WebChat page mounted in happy-dom against the real WebChat routes, for an owner whose tab
 * already holds the token. Each test file declares `// @vitest-environment happy-dom` itself.
 */

export const WEBCHAT_TOKEN = 'r'.repeat(40)

export interface MountedWebchat {
  readonly container: HTMLElement
  /** The body of each chat post the page made. */
  readonly posted: Record<string, unknown>[]
  /** Each line the WebChat routes wrote to the LoopClaw log, in order. */
  readonly logged: string[]
  /** Each rewind the page asked for, in order. */
  readonly rewinds: { readonly chatId: string; readonly beforeUserTurn: number }[]
  /** Type `message` into the composer and submit it. */
  send(message: string): Promise<void>
  button(label: string): HTMLButtonElement
  /** Unmount the page; `keepStorage` leaves the tab's storage for a page mounted next. */
  unmount(options?: { readonly keepStorage?: boolean }): Promise<void>
}

export interface MountOptions {
  readonly turnFor?: (chatId: string) => TurnRunner
  readonly overview?: () => WebchatOverview
  /** The models a chat post's composer may pick (#56). */
  readonly models?: readonly string[]
  /** Runs before the page module loads, so a test can change globals the page reads at import. */
  readonly beforeImport?: () => void
  /** `false`: the tab holds no WebChat token, as a browser opened from a link. Default: it holds one. */
  readonly token?: false
  /** Browser access the routes serve (sign-in links, pairing); default: none. */
  readonly access?: BrowserAccess
  /** The page's address when it loads, e.g. `/webchat#signin=...`. Default: the test's own. */
  readonly url?: string
  /** Answers ahead of the WebChat routes, for a path they do not serve; `undefined` passes the request on. */
  readonly routes?: (request: Request) => Promise<Response | undefined>
  /** What the mount waits for: the chat's composer (default), the token form, or a page of the shell (`main`). */
  readonly until?: 'chat' | 'gate' | 'page'
  /** What `POST /webchat/rewind` does; default: it records the call and succeeds. */
  readonly rewind?: (chatId: string, beforeUserTurn: number) => Promise<void>
}

/** The default turn: one text delta that names the message it answers. */
export const echoTurn = (): TurnRunner => (message, emit) => {
  emit({ type: 'text_delta', content: `answer to ${message}` })
  return Promise.resolve({ ok: true })
}

const UNTIL = { chat: 'textarea', gate: 'input[type="password"]', page: 'main' } as const

export async function mountWebchat(options: MountOptions = {}): Promise<MountedWebchat> {
  vi.resetModules()
  options.beforeImport?.()
  const page = await import('../../web/chat-app.js')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  if (options.token !== false) sessionStorage.setItem('loopclaw.webchat.token', WEBCHAT_TOKEN)
  if (options.url !== undefined) history.replaceState(null, '', options.url)
  const container = document.createElement('div')
  document.body.append(container)
  const posted: Record<string, unknown>[] = []
  const rewinds: { chatId: string; beforeUserTurn: number }[] = []
  const logged: string[] = []
  const handle = createWebchatRoutes({
    token: WEBCHAT_TOKEN,
    assetsDir: '/unused',
    write: (line) => logged.push(line),
    turnFor: options.turnFor ?? echoTurn,
    rewind: async (chatId, beforeUserTurn) => {
      rewinds.push({ chatId, beforeUserTurn })
      await options.rewind?.(chatId, beforeUserTurn)
    },
    ...(options.overview === undefined ? {} : { overview: options.overview }),
    ...(options.models === undefined ? {} : { models: () => options.models ?? [] }),
    ...(options.access === undefined ? {} : { access: options.access }),
  })
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(new URL(String(input), 'http://127.0.0.1'), init)
    if (
      request.method === 'POST' &&
      new URL(request.url).pathname.endsWith('/chat') &&
      request.headers.get('content-type')?.includes('json')
    ) {
      posted.push((await request.clone().json()) as Record<string, unknown>)
    }
    return (await options.routes?.(request.clone())) ?? handle(request)
  })
  let root: Root | undefined
  await act(async () => {
    root = createRoot(container)
    root.render(createElement(page.ChatApp))
  })
  // The first render loads the lazy page chunks, which takes past waitFor's 1 s default on a loaded
  // machine; 4 s stays inside the 5 s a test has.
  await vi.waitFor(
    () => expect(container.querySelector(UNTIL[options.until ?? 'chat'])).not.toBeNull(),
    { timeout: 4_000 },
  )

  const button = (label: string): HTMLButtonElement => {
    const found = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === label || b.getAttribute('aria-label') === label,
    )
    if (found === undefined) throw new Error(`no button reads "${label}"`)
    return found
  }

  const send = async (message: string): Promise<void> => {
    const textarea = container.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        message,
      )
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => textarea.form!.requestSubmit())
  }

  const unmount = async ({
    keepStorage = false,
  }: { readonly keepStorage?: boolean } = {}): Promise<void> => {
    await act(async () => root?.unmount())
    container.remove()
    if (!keepStorage) sessionStorage.clear()
    vi.unstubAllGlobals()
  }

  return { container, posted, logged, rewinds, send, button, unmount }
}
