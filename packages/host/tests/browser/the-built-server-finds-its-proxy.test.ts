import { existsSync } from 'node:fs'

import { browserMcpServer } from 'loopzero-host/browser'
import { expect, it } from 'vitest'

// The proxy is found next to the module that starts it, and the build decides where that module ends
// up. A wrong place shows only as a browser without tools, so this asks the built package.
it('names a proxy that is in the built package', () => {
  const { args = [] } = browserMcpServer({ mode: 'shared', cdpEndpoint: 'http://127.0.0.1:1' })
  expect(args[0]).toMatch(/dist\/.*proxy-entry\.js$/)
  expect(existsSync(args[0] ?? '')).toBe(true)
})
