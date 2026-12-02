/**
 * OC-121 in LoopClaw: the knowledge vault beside the knowledge file, the scribe's switch and bounds
 * read from the environment, and the explorer routes mounted behind the control token and, for a
 * paired browser, under `/webchat`.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import type { BrowserAccess, BrowserSession } from 'loopzero-host/browser-access'
import { knowledgeVaultPath } from 'loopzero-agents/tools'
import { describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { KNOWLEDGE_CONTROL_PATH, KNOWLEDGE_WEBCHAT_PATH, knowledgeFirst, withKnowledgeExplorer } from '../src/tools/knowledge-explorer.js'
import { knowledgeScribe, readKnowledgeSettings } from '../src/tools/knowledge-settings.js'
import type { GenerateObject } from '../src/workflows/triage-workflow.js'

const workspace = (): string => mkdtempSync(join(tmpdir(), 'loopclaw-knowledge-explorer-'))
const said = { kind: 'conversation' as const, conversationId: 'telegram:743', excerpt: 'Initech is our printer vendor' }

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

/** A model that must not be called. */
const silentModel = ((): Promise<never> => Promise.reject(new Error('the model was called'))) as GenerateObject

describe('the knowledge vault and scribe settings', () => {
  it('writes a Markdown page for each entity beside the knowledge file and commits it with the file', async () => {
    const dir = workspace()
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, dir)!

    const { entity } = await settings.store.recordFact({ entity: { name: 'Initech', kind: 'organization' }, statement: 'Initech sells printers.', source: said })

    const knowledgeDir = dirname(settings.file)
    expect(knowledgeDir).toBe(join(dir, '.loopclaw', 'knowledge'))
    expect(existsSync(join(knowledgeDir, 'vault', knowledgeVaultPath(entity)))).toBe(true)
    expect(git(knowledgeDir, 'ls-files').trim().split('\n').sort((a, b) => a.localeCompare(b))).toEqual(['knowledge.json', `vault/${knowledgeVaultPath(entity)}`].sort((a, b) => a.localeCompare(b)))
  })

  it('turns the scribe off with LOOPCLAW_KNOWLEDGE_SCRIBE=off, so no turn reaches the model', () => {
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_SCRIBE: 'off' }, workspace())!
    const scribe = knowledgeScribe(settings, silentModel, () => undefined)!

    const admission = scribe.observe({ conversationId: 'telegram:743', messages: [{ role: 'user', text: 'Initech is our printer vendor.' }] })

    expect(admission).toBe('disabled')
    expect(scribe.status()).toMatchObject({ enabled: false, runsToday: 0 })
  })

  it('bounds the scribe by the runs and characters the environment allows per day, and says so when a turn is not read', async () => {
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY: '1', LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY: '5000' }, workspace())!
    const lines: string[] = []
    const prompts: string[] = []
    const model = ((prompt: string) => {
      prompts.push(prompt)
      return Promise.resolve({ facts: [], commitments: [] })
    }) as GenerateObject
    const scribe = knowledgeScribe(settings, model, (line) => lines.push(line))!

    const first = scribe.observe({ conversationId: 'telegram:743', messages: [{ role: 'user', text: 'one' }] })
    const second = scribe.observe({ conversationId: 'telegram:743', messages: [{ role: 'user', text: 'two' }] })
    await scribe.idle()

    expect([first, second]).toEqual(['queued', 'budget_exhausted'])
    expect(prompts).toHaveLength(1)
    expect(scribe.status()).toMatchObject({ maxRunsPerDay: 1, maxCharsPerDay: 5000 })
    expect(lines).toEqual(["loopclaw-knowledge: telegram:743: turn not read, the scribe's daily budget is used up"])
  })

  it('refuses a scribe switch other than on or off, and a bound that is not a positive integer, before anything starts', () => {
    for (const env of [
      { LOOPCLAW_KNOWLEDGE_SCRIBE: 'sometimes' },
      { LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY: '0' },
      { LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY: '1e6' },
    ]) {
      expect(() => readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', ...env }, workspace())).toThrow(LoopClawConfigError)
    }
  })
})

describe('the knowledge explorer routes in LoopClaw', () => {
  const TOKEN = 'control-token-0123456789'

  it('serves /control/knowledge with the control token only, and passes every other path on', async () => {
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace())!
    const { entity } = await settings.store.recordFact({ entity: { name: 'Initech', kind: 'organization' }, statement: 'Initech sells printers.', source: said })
    const passed: string[] = []
    const handler = knowledgeFirst(TOKEN, settings, undefined, (request) => {
      passed.push(new URL(request.url).pathname)
      return Promise.resolve(new Response('next'))
    })!

    const withToken = await handler(new Request(`http://127.0.0.1${KNOWLEDGE_CONTROL_PATH}/api/entities/${entity.id}`, { headers: { authorization: `Bearer ${TOKEN}` } }))
    const without = await handler(new Request(`http://127.0.0.1${KNOWLEDGE_CONTROL_PATH}/api/entities`))
    const scribe = await handler(new Request(`http://127.0.0.1${KNOWLEDGE_CONTROL_PATH}/api/scribe`, { headers: { authorization: `Bearer ${TOKEN}` } }))
    await handler(new Request('http://127.0.0.1/v1/models'))

    expect(withToken?.status).toBe(200)
    expect(((await withToken!.json()) as { claims: { source: unknown }[] }).claims[0]?.source).toEqual(said)
    expect(without?.status).toBe(401)
    expect(scribe?.status).toBe(404)
    expect(passed).toEqual(['/v1/models'])
  })

  it('answers /control/knowledge/api/search with recall on, and 404 with it off', async () => {
    const on = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'on' }, workspace())!
    const off = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace())!
    await on.store.recordFact({ entity: { name: 'Initech', kind: 'organization' }, statement: 'Initech sells printers.', source: said })
    const search = (settings: typeof on) =>
      knowledgeFirst(TOKEN, settings, undefined, undefined)!(new Request(`http://127.0.0.1${KNOWLEDGE_CONTROL_PATH}/api/search?q=printers`, { headers: { authorization: `Bearer ${TOKEN}` } }))

    const found = await search(on)
    const missing = await search(off)

    expect(found?.status).toBe(200)
    expect(await found!.json()).toMatchObject({ hits: [{ recordKind: 'fact', body: 'Initech sells printers.' }] })
    expect(missing?.status).toBe(404)
  })

  it('mounts nothing without a control token or with knowledge off', () => {
    const next = (): Promise<Response> => Promise.resolve(new Response('next'))
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace())

    expect(knowledgeFirst(undefined, settings, undefined, next)).toBe(next)
    expect(knowledgeFirst(TOKEN, undefined, undefined, next)).toBe(next)
  })

  it('serves /webchat/knowledge to a paired browser session, which can switch the scribe with a JSON body', async () => {
    const settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, workspace())!
    const scribe = knowledgeScribe(settings, silentModel, () => undefined)!
    const session: BrowserSession = { id: '0123456789ab', kind: 'paired', label: 'laptop', createdAt: 0, expiresAt: Number.MAX_SAFE_INTEGER }
    const access: Pick<BrowserAccess, 'sessionOf'> = {
      sessionOf: (request) => ((request.headers.get('cookie') ?? '') === 'session=paired' ? session : undefined),
    }
    const webchat = withKnowledgeExplorer(() => Promise.resolve(new Response('webchat')), settings, scribe, access, TOKEN)!
    const browser = { cookie: 'session=paired' }

    const page = await webchat(new Request(`http://127.0.0.1${KNOWLEDGE_WEBCHAT_PATH}`, { headers: browser }))
    const stranger = await webchat(new Request(`http://127.0.0.1${KNOWLEDGE_WEBCHAT_PATH}/api/entities`))
    const off = await webchat(new Request(`http://127.0.0.1${KNOWLEDGE_WEBCHAT_PATH}/api/scribe`, { method: 'POST', headers: { ...browser, 'content-type': 'application/json' }, body: '{"enabled":false}' }))
    const chat = await webchat(new Request('http://127.0.0.1/webchat'))

    expect(page.status).toBe(200)
    expect(await page.text()).toContain(`<script src="${KNOWLEDGE_WEBCHAT_PATH}/explorer.js"></script>`)
    expect(stranger.status).toBe(401)
    expect(off.status).toBe(200)
    expect(scribe.status().enabled).toBe(false)
    expect(await chat.text()).toBe('webchat')
  })
})
