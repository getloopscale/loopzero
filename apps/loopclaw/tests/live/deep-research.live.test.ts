import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createLoopClawAgent } from '../../src/agent/create-agent.js'
import { createAgentFactory } from '../../src/control-plane/agent-factory.js'
import { deepResearchTools, readDeepResearchSettings } from '../../src/tools/research-settings.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { createObjectGenerator } from '../../src/workflows/object-generator.js'

/**
 * `deep_research` (LOOPCLAW_DEEP_RESEARCH=on) on a real model, from a `/control` agent built the
 * way the start builds one. It runs only with LOOPCLAW_LIVE=1.
 *
 * No search provider key is assumed, so the search and the pages are served by a real HTTP server
 * on loopback: LoopClaw's own search path (`LOOPZERO_SEARCH_API_URL`, the generic HTTP adapter)
 * queries it, and the pages are read through the same screened fetch `web_fetch` uses. The fetch
 * sends every request to that server, and the DNS lookup answers a public address, because the
 * screen refuses loopback on purpose; the host names read as real sites because a `.test` address
 * has made models refuse to fetch at all. The pages carry a code name made at test time, so a
 * report that holds it was written from them and not from the model's memory.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const SITE = 'https://www.harbor-heritage-notes.org'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function liveEnv(): Readonly<Record<string, string | undefined>> {
  if (!process.env.LOOPCLAW_MODEL) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  return process.env
}

function article(title: string, paragraphs: readonly string[]): string {
  return `<!doctype html><html><head><title>${title}</title><script>var tracking = 1</script></head><body><nav>Home | Archive</nav><article><h1>${title}</h1>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`
}

interface LocalSite {
  readonly fetchImpl: typeof fetch
  /** Every path the server answered, in order. */
  readonly requests: string[]
}

/** The search API and two articles, on loopback; the returned fetch routes any URL's path there. */
async function serveSite(codeName: string): Promise<LocalSite> {
  const pages: Record<string, string> = {
    '/articles/varnholt-light': article('The Varnholt light', [
      `The Varnholt lighthouse was first lit on 3 March 1874, under the harbour code name ${codeName}.`,
      'Its lantern burned whale oil until 1902.',
    ]),
    '/articles/first-keeper': article('Keepers of Varnholt', [
      'The first keeper of the Varnholt lighthouse was Ilse Brandvik, who kept the light for 31 years.',
      'She was followed by her son Arne.',
    ]),
  }
  const requests: string[] = []
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://local')
    requests.push(url.pathname)
    if (url.pathname === '/api') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          results: [
            { title: 'The Varnholt light', url: `${SITE}/articles/varnholt-light`, snippet: 'When the Varnholt lighthouse was first lit.' },
            { title: 'Keepers of Varnholt', url: `${SITE}/articles/first-keeper`, snippet: 'The keepers of the Varnholt lighthouse.' },
          ],
        }),
      )
      return
    }
    const page = pages[url.pathname]
    response.writeHead(page === undefined ? 404 : 200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(page ?? 'not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => server.close())
  const { port } = server.address() as AddressInfo
  const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    return fetch(`http://127.0.0.1:${String(port)}${url.pathname}${url.search}`, init)
  }) as typeof fetch
  return { fetchImpl, requests }
}

describe.skipIf(!LIVE)('deep_research against a real model', () => {
  it('a real model researches a question and answers with claims cited to the pages it read', { timeout: 300_000, retry: 1 }, async () => {
    const env = liveEnv()
    const codeName = `KESTREL-${randomBytes(3).toString('hex').toUpperCase()}`
    const site = await serveSite(codeName)
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-research-live-'))
    cleanups.push(() => rmSync(workspace, { recursive: true, force: true }))
    const settings = resolveToolSettings(
      { LOOPZERO_SEARCH_API_URL: `${SITE}/api`, LOOPZERO_SEARCH_API_KEY: 'local-search-key' },
      workspace,
      { fetchImpl: site.fetchImpl, lookup: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]), warn: () => undefined },
    )
    const research = readDeepResearchSettings({ LOOPCLAW_DEEP_RESEARCH: 'on' }, settings)
    const lines: string[] = []
    const tools = deepResearchTools(research, createObjectGenerator(env, workspace), (line) => lines.push(line))
    const agent = await createAgentFactory(env, createLoopClawAgent)(agentToolOptions(settings, tools))
    const toolCalls: string[] = []
    let output = ''
    let answer = ''
    try {
      const run = await agent.send(
        'Use the deep_research tool exactly once with the question "When was the Varnholt lighthouse first lit, under what harbour code name, and who was its first keeper?". ' +
          'Then reply with what the report found, keeping its [n] citations.',
      )
      for await (const event of run.stream()) {
        if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
        if (event.type === 'tool_call' && 'name' in event && event.name === 'deep_research' && 'status' in event && event.status === 'completed' && 'result' in event) {
          output = typeof event.result === 'string' ? event.result : JSON.stringify(event.result)
        }
      }
      const outcome = await run.wait()
      if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify({ outcome, toolCalls, lines })}`)
      answer = String((outcome as { result?: unknown }).result ?? '')
    } finally {
      await (agent as unknown as AsyncDisposable)[Symbol.asyncDispose]()
    }

    expect(toolCalls).toContain('deep_research')
    // The tool-call event carries the tool's text as `stdout`.
    const event = JSON.parse(output) as { stdout?: string }
    const result = JSON.parse(event.stdout ?? output) as { ok: boolean; report: string; sources: { id: number; url: string }[] }
    expect(result.ok, output).toBe(true)
    // The search went through LoopClaw's search path, and the pages through the screened fetch.
    expect(site.requests).toContain('/api')
    expect(site.requests.filter((path) => path.startsWith('/articles/')).length).toBeGreaterThan(0)
    // Every cited source is a page that was served, and every source is cited in the report.
    expect(result.sources.length).toBeGreaterThan(0)
    for (const source of result.sources) {
      expect(source.url.startsWith(`${SITE}/articles/`), source.url).toBe(true)
      expect(result.report).toContain(`[${String(source.id)}]`)
    }
    // The code name exists only on the served page.
    expect(result.report).toContain(codeName)
    expect(lines.some((line) => line.startsWith('loopclaw-research: completed'))).toBe(true)
    expect(answer.length).toBeGreaterThan(0)
  })
})
