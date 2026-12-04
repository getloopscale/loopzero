/**
 * The service worker script a page registers to show Web Push notifications, run in a `vm` context
 * with a stand-in `self`: what a push event shows, and where a click on the notification leads.
 */
import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { webPushServiceWorker } from '../../src/web-push/index.js'

type Listener = (event: Record<string, unknown>) => void

interface FakeClient {
  url: string
  focused: boolean
  navigatedTo?: string
  focus(): Promise<FakeClient>
  navigate(url: string): Promise<FakeClient>
}

function worker(clientUrls: string[] = []) {
  const listeners = new Map<string, Listener>()
  const shown: { title: string; options: Record<string, unknown> }[] = []
  const opened: string[] = []
  const clients = clientUrls.map(
    (url): FakeClient => ({
      url,
      focused: false,
      focus() {
        this.focused = true
        return Promise.resolve(this)
      },
      navigate(next: string) {
        this.navigatedTo = next
        return Promise.resolve(this)
      },
    }),
  )
  const self = {
    registration: {
      scope: 'https://claw.example.com/webchat/',
      showNotification: (title: string, options: Record<string, unknown>) => {
        shown.push({ title, options })
        return Promise.resolve()
      },
    },
    clients: {
      matchAll: () => Promise.resolve(clients),
      openWindow: (url: string) => {
        opened.push(url)
        return Promise.resolve(null)
      },
    },
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
  }
  // The worker's own source, run as a browser runs it: the code under test, not input.
  // eslint-disable-next-line sonarjs/code-eval
  runInNewContext(webPushServiceWorker({ defaultTitle: 'LoopClaw' }), { self, URL, JSON, Promise })
  const dispatch = async (type: string, event: Record<string, unknown>): Promise<void> => {
    let pending: Promise<unknown> = Promise.resolve()
    listeners.get(type)?.({ ...event, waitUntil: (work: Promise<unknown>) => (pending = work) })
    await pending
  }
  return { shown, opened, clients, dispatch, listeners }
}

const pushEvent = (data: unknown) => ({
  data: {
    json: () => (typeof data === 'string' ? JSON.parse(data) : data),
    text: () => String(data),
  },
})

const clickEvent = (url: unknown) => {
  const notification = {
    data: { url },
    closed: false,
    close() {
      this.closed = true
    },
  }
  return { notification }
}

describe('webPushServiceWorker', () => {
  it('shows the pushed title, body and tag, keeping the target URL for the click', async () => {
    const sw = worker()
    await sw.dispatch(
      'push',
      pushEvent({
        title: 'Approval requested',
        body: 'Open the panel.',
        tag: 'approval-1',
        url: '/webchat#approvals',
      }),
    )
    expect(sw.shown).toEqual([
      {
        title: 'Approval requested',
        options: expect.objectContaining({
          body: 'Open the panel.',
          tag: 'approval-1',
          data: { url: '/webchat#approvals' },
        }),
      },
    ])
  })

  it('falls back to the default title and the plain text when the push is not JSON', async () => {
    const sw = worker()
    await sw.dispatch('push', {
      data: {
        json: () => {
          throw new SyntaxError('no')
        },
        text: () => 'plain words',
      },
    })
    expect(sw.shown[0]).toMatchObject({ title: 'LoopClaw', options: { body: 'plain words' } })
  })

  it('renotifies only a tagged notification that asked to', async () => {
    const sw = worker()
    await sw.dispatch('push', pushEvent({ title: 'A', renotify: true }))
    await sw.dispatch('push', pushEvent({ title: 'B', tag: 't', renotify: true }))
    expect(sw.shown.map((entry) => entry.options.renotify)).toEqual([false, true])
  })

  it('focuses an open page of the scope and navigates it to the target', async () => {
    const sw = worker(['https://claw.example.com/webchat'])
    await sw.dispatch('notificationclick', clickEvent('/webchat#devices'))
    expect(sw.clients[0]).toMatchObject({
      focused: true,
      navigatedTo: 'https://claw.example.com/webchat#devices',
    })
    expect(sw.opened).toEqual([])
  })

  it('opens a window on the target when no page of the scope is open', async () => {
    const sw = worker(['https://elsewhere.example.com/'])
    await sw.dispatch('notificationclick', clickEvent('/webchat#approvals'))
    expect(sw.opened).toEqual(['https://claw.example.com/webchat#approvals'])
  })

  it('never leads a click outside its own origin and scope', async () => {
    for (const target of [
      'https://evil.example.net/webchat',
      '/admin',
      // eslint-disable-next-line sonarjs/code-eval -- a script URL the worker must refuse
      'javascript:alert(1)',
      42,
    ]) {
      const sw = worker()
      await sw.dispatch('notificationclick', clickEvent(target))
      expect(sw.opened).toEqual(['https://claw.example.com/webchat/'])
    }
  })
})
