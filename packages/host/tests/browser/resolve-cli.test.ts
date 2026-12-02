import { accessSync, constants, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { browserMcpServer, resolvePlaywrightMcpCli } from '../../src/browser/index.js'

describe('resolvePlaywrightMcpCli', () => {
  it('returns the playwright-mcp bin that the installed @playwright/mcp declares', () => {
    const manifestPath = createRequire(import.meta.url).resolve('@playwright/mcp/package.json')
    const { bin } = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      readonly bin: string | Readonly<Record<string, string>>
    }
    const declared = typeof bin === 'string' ? bin : bin['playwright-mcp']

    const cli = resolvePlaywrightMcpCli()

    expect(isAbsolute(cli)).toBe(true)
    expect(cli).toBe(join(dirname(manifestPath), declared))
    expect(() => {
      accessSync(cli, constants.R_OK)
    }).not.toThrow()
  })

  it('is the CLI browserMcpServer runs when no resolveCli is injected', () => {
    const config = browserMcpServer({ mode: 'isolated' }, { proxyPath: '/proxy.js' })

    expect(config.type === 'stdio' ? config.args : []).toContain(resolvePlaywrightMcpCli())
  })
})
