import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { agentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'
import { requireLiveModel } from './support/live-model.js'

/**
 * OC-63 against a real model and a real search engine: `LOOPCLAW_SEARCH=searxng:<url>` points
 * `web_search` at a throwaway SearXNG in Docker (published on loopback only, JSON output on, the
 * limiter off), which queries public engines that need no key. The test asks SearXNG the same query itself and
 * checks that the URL in the reply is one SearXNG returned, so an answer from memory fails. Runs
 * only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key; `LOOPCLAW_LIVE_SEARXNG_IMAGE` picks the image.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const IMAGE = process.env.LOOPCLAW_LIVE_SEARXNG_IMAGE ?? 'searxng/searxng:2026.11.30-ac80ddb03'
const QUERY = 'Node.js'
/**
 * Engines that answer from a CI runner's address with no key. The default set (DuckDuckGo, Google
 * CSE and others) refused the runner on every attempt of live-model run 48982554319 ("Suspended:
 * access denied", "too many requests"). Wikipedia answers datacenter addresses and needs only a
 * contact URL; Bing and Yahoo answered locally on 2026-12-12. More than one, so one engine
 * refusing a run does not empty the results.
 */
const ENGINES = ['wikipedia', 'bing', 'yahoo'] as const
/** Cold start: the image may be pulled, and SearXNG loads its engines before it answers. */
const SERVER_START_MS = 180_000

interface Searx {
  readonly url: string
  remove(): void
}

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args[0] ?? ''} failed: ${result.stderr}`)
  return result.stdout.trim()
}

async function startSearx(): Promise<Searx> {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-live-searxng-'))
  const secret = randomBytes(16).toString('hex')
  writeFileSync(
    join(dir, 'settings.yml'),
    [
      'use_default_settings:',
      '  engines:',
      `    keep_only: [${ENGINES.join(', ')}]`,
      'general:',
      // The Wikipedia engine refuses to load without a contact URL for its API's user agent.
      '  contact_url: "https://github.com/getloopscale/loopzero"',
      'server:',
      `  secret_key: "${secret}"`,
      '  limiter: false',
      '  public_instance: false',
      'search:',
      '  formats: [html, json]',
      'engines:',
      // Wikipedia shows only an infobox by default; `list` puts its article among the results.
      '  - name: wikipedia',
      '    display_type: [list, infobox]',
      '  - name: bing',
      '    disabled: false',
      '  - name: yahoo',
      '    disabled: false',
      '',
    ].join('\n'),
  )
  const id = run('docker', ['run', '-d', '--rm', '--label', 'loopclaw.live-searxng=1', '-p', '127.0.0.1::8080', '-v', `${dir}/settings.yml:/etc/searxng/settings.yml:ro`, IMAGE])
  const remove = (): void => {
    spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' })
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const port = run('docker', ['port', id, '8080']).split('\n')[0]?.split(':').pop() ?? ''
    const url = `http://127.0.0.1:${port}`
    const deadline = Date.now() + SERVER_START_MS
    while (Date.now() < deadline) {
      const up = await fetch(`${url}/healthz`).then((r) => r.ok, () => false)
      if (up) return { url, remove }
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    throw new Error(`SearXNG did not answer on ${url} within ${String(SERVER_START_MS)} ms`)
  } catch (error) {
    remove()
    throw error
  }
}

async function searxUrls(base: string): Promise<string[]> {
  const response = await fetch(`${base}/search?q=${encodeURIComponent(QUERY)}&format=json`)
  if (!response.ok) throw new Error(`SearXNG answered ${String(response.status)}`)
  const body = (await response.json()) as { results: { url: string; engines?: string[] }[]; unresponsive_engines?: unknown }
  // Which engines answered from this address, so a run shows which ones a runner may use.
  const answered = [...new Set(body.results.flatMap((result) => result.engines ?? []))]
  console.log(`OC-63 live: engines answered ${JSON.stringify(answered)}, unresponsive ${JSON.stringify(body.unresponsive_engines ?? [])}`)
  return body.results.map((result) => result.url)
}

describe.skipIf(!LIVE)('web_search over a real SearXNG and a real model (OC-63)', () => {
  let searx: Searx | undefined
  beforeAll(async () => {
    searx = await startSearx()
  }, SERVER_START_MS + 10_000)
  // `docker rm -f` waits for SearXNG to stop, which took over the 10 s default hook timeout locally.
  afterAll(() => searx?.remove(), 60_000)

  it('answers with a URL the search engine returned for the query', { timeout: 180_000, retry: 2 }, async () => {
    const { model, apiKey } = requireLiveModel()
    const workspace = makeHostToolsWorkspace()
    try {
      const settings = resolveToolSettings({ LOOPCLAW_SEARCH: `searxng:${searx!.url}` }, workspace.path)
      const agent = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions: agentToolOptions(settings) }))
      const toolCalls: string[] = []
      let searched = ''
      let answer = ''
      try {
        const turn = await agent.send(`Use the web_search tool to search for "${QUERY}", then reply with the URL of the first result and nothing else.`)
        for await (const event of turn.stream()) {
          if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') toolCalls.push(String(event.name))
          if (event.type === 'tool_call' && 'name' in event && event.name === 'web_search' && 'result' in event) searched += JSON.stringify(event.result)
        }
        const outcome = await turn.wait()
        if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}`)
        answer = String((outcome as { result?: unknown }).result ?? '')
      } finally {
        await agent[Symbol.asyncDispose]()
      }
      expect(toolCalls).toContain('web_search')
      // The tool answered from SearXNG: its output names URLs the engine returns for the query.
      const returned = await searxUrls(searx!.url)
      expect(returned.some((url) => searched.includes(url)), `web_search returned: ${searched.slice(0, 500)}`).toBe(true)
      // And the reply quotes one of the URLs the tool returned, so it did not answer from memory.
      const quoted = (answer.match(/https?:\/\/[^\s)>\]"'`]+/g) ?? []).map((url) => url.replace(/[.,]$/, ''))
      expect(quoted.length > 0 && quoted.some((url) => searched.includes(url)), `answer: ${answer}`).toBe(true)
    } finally {
      workspace.remove()
    }
  })
})
