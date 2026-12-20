// @vitest-environment jsdom
import { type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatThread, ChatMessage } from 'loopzero-ui'
import { type UIMessage } from 'loopzero/client'

// The framework's `Link` prefetches routes through the app's own router, which a unit test does not
// mount. A plain anchor stands in for it; everything else in `loopzero/client` is the real module.
vi.mock('loopzero/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('loopzero/client')>()),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))

// The theme switcher needs the theme provider the framework mounts around the app. It is not what
// these tests are about, so it is left out.
vi.mock('loopzero-ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('loopzero-ui')>()),
  ThemeSwitcher: () => null,
}))

import { Sidebar } from './components/Sidebar'
import { ConversationsProvider } from './hooks/use-conversations'
import { STARTERS, WELCOME_HEADLINE } from './lib/constants'
import { STORAGE_KEY, upsertConversation } from './lib/conversations'
import { toRenderable } from './lib/renderable'
import Page from './page'

/** The page as the layout mounts it: inside the router and the conversation list. */
function renderApp() {
  return render(
    <MemoryRouter>
      <ConversationsProvider>
        <Sidebar collapsed={false} drawerOpen={false} onClose={() => {}} />
        <Page />
      </ConversationsProvider>
    </MemoryRouter>,
  )
}

const SAVED: UIMessage[] = [
  { id: 'u-0', role: 'user', parts: [{ type: 'text', text: 'Draft the launch email' }] },
  { id: 'a-0', role: 'assistant', parts: [{ type: 'text', text: 'Tell me what is due.' }] },
]

/**
 * Guards the chat page against `loopzero-ui` API drift (issue #80): a fresh scaffold must both
 * type-check AND render. Renders the real React tree in jsdom.
 */
describe('default chat page', () => {
  beforeEach(() => window.localStorage.clear())
  afterEach(cleanup)

  it('opens on the welcome screen: one line, the message box and things to try', () => {
    renderApp()
    expect(screen.getByRole('heading', { name: WELCOME_HEADLINE })).toBeDefined()
    expect(screen.getByLabelText('Message')).toBeDefined()
    for (const starter of STARTERS) expect(screen.getByText(starter.title)).toBeDefined()
    expect(screen.getByText('Your conversations will be listed here.')).toBeDefined()
  })

  it('lists a saved conversation and shows its messages when it is opened', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(upsertConversation([], 'conversation-1', SAVED, 1)),
    )
    const { container } = renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Draft the launch email' }))
    expect(container.querySelector('[data-loopzero-chat-message="user"]')).not.toBeNull()
    expect(container.querySelector('[data-loopzero-chat-message="assistant"]')).not.toBeNull()
    expect(screen.queryByRole('heading', { name: WELCOME_HEADLINE })).toBeNull()
  })

  it('goes back to the welcome screen on New chat', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(upsertConversation([], 'conversation-1', SAVED, 1)),
    )
    renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Draft the launch email' }))
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.getByRole('heading', { name: WELCOME_HEADLINE })).toBeDefined()
  })

  it('removes a conversation from the list and from the browser when it is deleted', () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(upsertConversation([], 'conversation-1', SAVED, 1)),
    )
    renderApp()
    fireEvent.click(
      screen.getByRole('button', { name: 'Delete the conversation "Draft the launch email"' }),
    )
    expect(screen.queryByRole('button', { name: 'Draft the launch email' })).toBeNull()
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('[]')
  })

  it('names the model the server reported for the reply, not a label fixed in the bundle', () => {
    // getloopscale/loopzero#164: the label was the literal in `shared/agent.ts`, so it read
    // `gpt-4o-mini` while `LLM_MODEL` had the server run another model.
    const answered: UIMessage[] = [
      SAVED[0]!,
      { ...SAVED[1]!, metadata: { model: 'meta-llama/llama-3.3-70b-instruct:free' } },
    ]
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(upsertConversation([], 'conversation-1', answered, 1)),
    )
    renderApp()
    expect(screen.queryByText('gpt-4o-mini')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Draft the launch email' }))
    expect(screen.getByText('meta-llama/llama-3.3-70b-instruct:free')).toBeDefined()
    expect(screen.queryByText('gpt-4o-mini')).toBeNull()
  })

  it('a streamed message renders through the conversion the app actually uses', () => {
    // Typed as what `useAgent()` RETURNS, not as what `<ChatMessage>` takes. Those are different
    // types on purpose, and a scaffold that conflated them failed its own typecheck twice
    // (getloopscale/loopzero#80, #396). `toRenderable` is the seam, and this is what exercises it.
    const assistant: UIMessage = {
      id: 'a-0',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Reading src/index.ts', state: 'done' }],
    }
    const { container } = render(
      <ChatThread>
        <ChatMessage message={toRenderable(assistant)} />
      </ChatThread>,
    )
    expect(container.querySelector('[data-slot="chat-message"]')).not.toBeNull()
    expect(container.querySelector('[data-loopzero-chat-message="assistant"]')).not.toBeNull()
  })
})
