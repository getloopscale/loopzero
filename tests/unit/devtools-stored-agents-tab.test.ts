// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createAgentStoreHandler,
  createInMemoryAgentStorage,
  defineAgentStore,
  type AgentStore,
} from '../../packages/agent-store/src/index.js'
import { AgentBuilder } from '../../packages/agents/dist/index.js'
import { StoredAgentsTab } from '../../packages/loopzero/src/devtools/components/Tabs/StoredAgentsTab.js'

/** Render the tab over the real routes of a store, and wait for what it loads. */
async function open(store?: AgentStore): Promise<HTMLElement> {
  const handler = store && createAgentStoreHandler(store)
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    const notFound = new Response('<!doctype html>', { status: 404 })
    return handler ? handler(new Request(`http://app.test${path}`, init)) : notFound
  })
  const element = document.createElement('div')
  await act(async () => {
    createRoot(element).render(createElement(StoredAgentsTab))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  return element
}

describe('StoredAgentsTab', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('shows the versions of an agent and activates the one that is clicked', async () => {
    const store = defineAgentStore({
      storage: createInMemoryAgentStorage(),
      base: AgentBuilder.create().model('openai/stub').build(),
    })
    await store.create({ id: 'support', config: { instructions: 'Answer in one line.' } })
    await store.update('support', { config: { instructions: 'Answer at length.' } })
    await store.activate('support', 2)

    const tab = await open(store)
    expect(tab.textContent).toContain('Answer at length.')
    const buttons = [...tab.querySelectorAll('button')]
    expect(buttons.map((button) => button.textContent)).toEqual(['activate v1'])

    await act(async () => {
      buttons[0]?.click()
      await new Promise((resolve) => setTimeout(resolve, 10))
    })

    expect(await store.get('support')).toMatchObject({ activeVersion: 1 })
    expect(tab.querySelector('button')?.textContent).toBe('activate v2')
  })

  it('says what to mount when the app has no such routes', async () => {
    const tab = await open()

    expect(tab.querySelector('[role=alert]')?.textContent).toContain(
      '/api/agent-store answered 404',
    )
  })
})
