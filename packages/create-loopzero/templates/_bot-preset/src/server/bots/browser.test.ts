import { expect, it, vi } from 'vitest'

/** One tab whose picture never changes, so it stays open until the page that watches it closes. */
vi.mock('loopzero-host/browser', () => ({
  browserMcpServer: () => ({}),
  createSharedBrowser: () => ({ connect: async () => ({}), start: async () => '' }),
  listBrowserTabs: async () => [{ targetId: 'tab', title: '', url: 'https://example.com' }],
  startBrowserScreencast: async () => {
    let close = () => {}
    const closed = new Promise<void>((done) => (close = done))
    return {
      close,
      async *[Symbol.asyncIterator]() {
        yield { data: Buffer.from('jpeg'), metadata: { deviceWidth: 1280, deviceHeight: 720 } }
        await closed
      },
    }
  },
}))
const { browserIsFree, controlBrowser, watchBrowser } = await import('./browser.js')

it('holds the browser tools of a bot while the owner has control, and no longer', async () => {
  expect(controlBrowser('scout', true)).toBe(false)

  const page = new AbortController()
  const pictures = (await watchBrowser('scout', page.signal)).getReader()
  await pictures.read()
  await pictures.read()
  expect(controlBrowser('scout', true)).toBe(true)

  const clicked = vi.fn()
  const click = browserIsFree('scout', 'mcp_browser_browser_click').then(clicked)
  await browserIsFree('scout', 'read_page')
  await browserIsFree('quill', 'mcp_browser_browser_click')
  expect(clicked).not.toHaveBeenCalled()

  page.abort()
  await click
  expect(clicked).toHaveBeenCalled()
})
