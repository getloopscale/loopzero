import { describe, expect, it } from 'vitest'

import * as tools from '../../src/tools-entry.js'

describe('Firecrawl through loopzero-agents/tools', () => {
  it('selects Firecrawl search when only FIRECRAWL_API_KEY is set', () => {
    const resolved = tools.resolveWebSearchAdapter({ FIRECRAWL_API_KEY: 'fc-test' })

    expect(resolved?.provider).toBe('firecrawl')
  })

  it('refuses a private address before calling Firecrawl', async () => {
    let calls = 0
    const scrape = tools.createFirecrawlScrapeTool({
      apiKey: 'fc-test',
      fetchImpl: async () => {
        calls += 1
        return new Response('{}')
      },
    })

    const output = await scrape.handler({ url: 'http://127.0.0.1/' })

    expect(String(output)).toContain('ssrf_blocked')
    expect(calls).toBe(0)
  })

  it('caps a crawl at the hard page limit', () => {
    expect(tools.FIRECRAWL_MAX_CRAWL_LIMIT).toBe(100)
    expect(() => tools.createFirecrawlCrawlTool({ apiKey: 'fc-test', maxLimit: 500 })).toThrow()
  })
})
