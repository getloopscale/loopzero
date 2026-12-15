import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CdpSession } from '../../src/browser/cdp-session.js'
import {
  createSharedBrowser,
  listBrowserTabs,
  startBrowserScreencast,
  type BrowserConnection,
} from '../../src/browser/index.js'

const hasChromium = (() => {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright')
  return (
    existsSync(cache) && readdirSync(cache).some((d) => d.startsWith('chromium_headless_shell-'))
  )
})()

const metadata = {
  deviceWidth: 800,
  deviceHeight: 600,
  offsetTop: 0,
  pageScaleFactor: 1,
  scrollOffsetX: 0,
  scrollOffsetY: 0,
}

function fakeSession() {
  const sent: [string, unknown][] = []
  const listeners = new Set<(params: unknown) => void>()
  let leave: () => void = () => undefined
  const session: CdpSession = {
    send: async (method, params) => {
      sent.push([method, params])
      return {}
    },
    on: (_event, listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    closed: new Promise((resolve) => (leave = resolve)),
    close: () => {
      leave()
    },
  }
  return {
    sent,
    leave: () => {
      leave()
    },
    deps: { openSession: async () => session },
    frame: (text: string, sessionId: number) => {
      for (const listener of listeners) {
        listener({ data: Buffer.from(text).toString('base64'), metadata, sessionId })
      }
    },
    commands: (method: string) => sent.filter(([name]) => name === method).map(([, p]) => p),
  }
}

const nowhere: BrowserConnection = { endpoint: 'http://127.0.0.1:1' }

describe('startBrowserScreencast', () => {
  it('screencast yields frames from a cdp session and acks each one', async () => {
    const fake = fakeSession()
    const cast = await startBrowserScreencast(nowhere, {}, fake.deps)
    fake.frame('one', 1)
    fake.frame('two', 2)

    const seen: string[] = []
    const ackedBefore: number[] = []
    for await (const { data, metadata: where } of cast) {
      seen.push(Buffer.from(data).toString())
      ackedBefore.push(fake.commands('Page.screencastFrameAck').length)
      expect(where).toEqual(metadata)
      if (seen.length === 2) fake.leave()
    }
    expect(seen).toEqual(['one', 'two'])
    expect(ackedBefore).toEqual([0, 1])
    expect(fake.commands('Page.screencastFrameAck')).toEqual([{ sessionId: 1 }, { sessionId: 2 }])
  })

  it('ends a loop that is waiting when it is closed', async () => {
    const cast = await startBrowserScreencast(nowhere, {}, fakeSession().deps)
    const waiting = cast[Symbol.asyncIterator]().next()
    await cast.close()
    expect(await waiting).toEqual({ done: true, value: undefined })
  })

  it('takes no input unless it was started with control', async () => {
    const fake = fakeSession()
    const cast = await startBrowserScreencast(nowhere, {}, fake.deps)
    await expect(cast.input({ type: 'text', text: 'x' })).rejects.toMatchObject({
      code: 'browser_view_only',
    })
    expect(fake.commands('Input.insertText')).toEqual([])
  })

  it('replays a drag, a shortcut and a typed key', async () => {
    const fake = fakeSession()
    const cast = await startBrowserScreencast(nowhere, { control: true }, fake.deps)
    await cast.input({ type: 'mouse', action: 'down', x: 1, y: 2 })
    await cast.input({ type: 'mouse', action: 'move', x: 3, y: 4 })
    await cast.input({ type: 'mouse', action: 'up', x: 3, y: 4 })
    await cast.input({ type: 'key', action: 'down', key: 'a', ctrl: true })
    await cast.input({ type: 'key', action: 'down', key: 'a', code: 'KeyA' })

    expect(fake.commands('Input.dispatchMouseEvent')).toMatchObject([
      { type: 'mousePressed', buttons: 1, button: 'left', clickCount: 1 },
      { type: 'mouseMoved', buttons: 1, x: 3, y: 4 },
      { type: 'mouseReleased', buttons: 0, button: 'left' },
    ])
    expect(fake.commands('Input.dispatchKeyEvent')).toEqual([
      { type: 'rawKeyDown', key: 'a', modifiers: 2, windowsVirtualKeyCode: 65 },
      {
        type: 'keyDown',
        key: 'a',
        code: 'KeyA',
        modifiers: 0,
        text: 'a',
        windowsVirtualKeyCode: 65,
      },
    ])
  })

  it('reports an endpoint that is not a browser', async () => {
    await expect(startBrowserScreencast(nowhere)).rejects.toThrow()
  })
})

describe.skipIf(!hasChromium)('a real Chromium', () => {
  const browser = createSharedBrowser(join(mkdtempSync(join(tmpdir(), 'host-cast-')), 'profile'))
  let connection: BrowserConnection

  beforeAll(async () => {
    connection = await browser.connect()
  }, 30_000)
  afterAll(() => browser.close())

  it('shows what a click and typed keys did to the page', async () => {
    const page = `data:text/html,<title>start</title><input autofocus style="position:fixed;inset:0;font-size:90px" oninput="document.title=this.value" onkeydown="if(event.key==='Enter')document.title+='!'">`
    const opened = await fetch(`${connection.endpoint}/json/new?${encodeURIComponent(page)}`, {
      method: 'PUT',
    })
    const { id } = (await opened.json()) as { id: string }
    const cast = await startBrowserScreencast(connection, { targetId: id, control: true })
    const frames = cast[Symbol.asyncIterator]()

    const first = await frames.next()
    if (first.done === true) throw new Error('no frame')
    expect([...first.value.data.subarray(0, 2)]).toEqual([0xff, 0xd8])
    expect(first.value.metadata.deviceWidth).toBeGreaterThan(0)

    await cast.input({ type: 'mouse', action: 'down', x: 50, y: 50 })
    await cast.input({ type: 'mouse', action: 'up', x: 50, y: 50 })
    await cast.input({ type: 'key', action: 'down', key: 'o' })
    await cast.input({ type: 'key', action: 'up', key: 'o' })
    await cast.input({ type: 'text', text: 'lá' })
    expect((await frames.next()).done).toBe(false)
    await cast.input({ type: 'key', action: 'down', key: 'Enter' })

    const tabs = await listBrowserTabs(connection)
    expect(tabs.find((tab) => tab.targetId === id)?.title).toBe('olá!')
    await cast.close()
    expect(await frames.next()).toMatchObject({ done: true })
  }, 30_000)

  it('ends when the tab closes', async () => {
    const opened = await fetch(`${connection.endpoint}/json/new?about:blank`, { method: 'PUT' })
    const { id } = (await opened.json()) as { id: string }
    const cast = await startBrowserScreencast(connection, { targetId: id })
    await fetch(`${connection.endpoint}/json/close/${id}`)
    let frames = 0
    for await (const _ of cast) frames++
    expect(frames).toBeLessThan(5)
  }, 30_000)
})
