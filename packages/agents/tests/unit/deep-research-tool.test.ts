import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { createDeepResearchTool } from '../../src/research/deep-research-tool.js'
import { PassagesSchema, PlanSchema } from '../../src/research/research-report.js'
import type { ResearchGenerate } from '../../src/research/research-types.js'
import {
  createWebSourceReader,
  htmlToPage,
  ResearchSourceError,
} from '../../src/research/web-source-reader.js'

const PUBLIC_LOOKUP = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }])

let server: Server | undefined
afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve()
    else server.close(() => resolve())
  })
  server = undefined
})

/** A real HTTP server on loopback, and a fetch that sends every URL's path to it. */
async function serve(
  routes: Record<string, { status?: number; type: string; body: string }>,
): Promise<typeof fetch> {
  server = createServer((request, response) => {
    const route = routes[request.url ?? '']
    response.writeHead(route?.status ?? (route === undefined ? 404 : 200), {
      'content-type': route?.type ?? 'text/plain',
    })
    response.end(route?.body ?? 'not found')
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    return fetch(`http://127.0.0.1:${String(port)}${url.pathname}`, init)
  }) as typeof fetch
}

describe('htmlToPage', () => {
  it('keeps the title and the text, drops scripts and styles, and breaks lines at blocks', () => {
    const page = htmlToPage(
      '<html><head><title>Tea &amp; Co</title><style>p{}</style></head><body>' +
        '<header>Top</header><script>alert(1)</script><!-- note --><p>First&nbsp;line</p><p>Second &#8212; &#x41;</p></body></html>',
    )

    expect(page).toEqual({ title: 'Tea & Co', text: 'Top\nFirst line\nSecond — A' })
  })
})

describe('createWebSourceReader', () => {
  it('reads an HTML page through the screened fetch', async () => {
    const fetchImpl = await serve({
      '/tea': {
        type: 'text/html; charset=utf-8',
        body: '<title>Tea</title><p>Camellia sinensis.</p>',
      },
    })
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP })

    const page = await read('https://tea.example/tea', new AbortController().signal)

    expect(page).toEqual({ title: 'Tea', text: 'Camellia sinensis.' })
  })

  it('refuses a host that resolves to a loopback address', async () => {
    const read = createWebSourceReader({
      lookup: () => Promise.resolve([{ address: '127.0.0.1', family: 4 }]),
    })

    await expect(
      read('https://inside.example/', new AbortController().signal),
    ).rejects.toBeInstanceOf(ResearchSourceError)
  })

  it('refuses an error status and a body that is not text', async () => {
    const fetchImpl = await serve({
      '/missing': { status: 404, type: 'text/html', body: 'gone' },
      '/image': { type: 'image/png', body: 'png' },
    })
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP })
    const signal = new AbortController().signal

    await expect(read('https://x.example/missing', signal)).rejects.toThrow(/HTTP 404/)
    await expect(read('https://x.example/image', signal)).rejects.toThrow(
      /"image\/png" is not text/,
    )
  })

  it('cuts the body at maxBytes', async () => {
    const fetchImpl = await serve({ '/long': { type: 'text/plain', body: 'x'.repeat(10_000) } })
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP, maxBytes: 100 })

    const page = await read('https://x.example/long', new AbortController().signal)

    expect(page.text).toHaveLength(100)
  })
})

const QUOTE = 'Green and black tea come from the same plant.'

function researchTool(
  generate: ResearchGenerate,
  extra: Partial<Parameters<typeof createDeepResearchTool>[0]> = {},
): CustomTool {
  return createDeepResearchTool({
    search: () => Promise.resolve([{ title: 'Tea', url: 'https://a.example/', snippet: '' }]),
    readSource: () => Promise.resolve({ title: 'Tea', text: QUOTE }),
    generate,
    budget: { maxSources: 3, maxSearches: 2 },
    ...extra,
  })
}

const workingModel: ResearchGenerate = (_prompt, schema) => {
  if (schema === PlanSchema) return Promise.resolve({ subQuestions: ['Where does tea come from?'] })
  if (schema === PassagesSchema)
    return Promise.resolve({ passages: [{ quote: QUOTE, subQuestion: 1 }] })
  return Promise.resolve({
    summary: [{ text: 'One plant.', passages: [1] }],
    sections: [],
    gaps: [],
  })
}

async function call(tool: CustomTool, input: Record<string, unknown>, signal?: AbortSignal) {
  return JSON.parse(
    String(await tool.handler(input, signal === undefined ? undefined : { signal })),
  ) as Record<string, unknown>
}

describe('createDeepResearchTool', () => {
  it('answers the Markdown report, its sources and its usage', async () => {
    const result = await call(researchTool(workingModel), { question: 'Where does tea come from?' })

    expect(result.ok).toBe(true)
    expect(result.report).toContain('- One plant. [1]')
    expect(result.sources).toEqual([{ id: 1, url: 'https://a.example/', title: 'Tea' }])
  })

  it('offers the model no more searches or sources than the host allows', () => {
    const tool = researchTool(workingModel)
    const properties = (tool.inputSchema as { properties: Record<string, { maximum?: number }> })
      .properties

    expect(properties.max_sources?.maximum).toBe(3)
    expect(properties.max_searches?.maximum).toBe(2)
  })

  it('refuses a second run while one is in progress', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const slowModel: ResearchGenerate = async (prompt, schema) => {
      if (schema === PlanSchema) await held
      return workingModel(prompt, schema)
    }
    const tool = researchTool(slowModel)

    const first = call(tool, { question: 'first' })
    const second = await call(tool, { question: 'second' })
    release()

    expect(second).toMatchObject({ ok: false, error: 'busy' })
    expect((await first).ok).toBe(true)
  })

  it('reports a cancelled run to the model and to onRunEnd', async () => {
    const ends: unknown[] = []
    const controller = new AbortController()
    const hanging: ResearchGenerate = () => {
      controller.abort()
      return new Promise(() => undefined)
    }
    const tool = researchTool(hanging, { onRunEnd: (outcome) => ends.push(outcome) })

    const result = await call(tool, { question: 'q' }, controller.signal)

    expect(result).toMatchObject({ ok: false, error: 'deep_research_cancelled' })
    expect(ends).toEqual([
      { status: 'failed', code: 'DEEP_RESEARCH_CANCELLED', error: 'DeepResearchCancelledError' },
    ])
  })
})
