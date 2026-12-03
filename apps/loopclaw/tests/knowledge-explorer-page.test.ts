// @vitest-environment happy-dom
/**
 * The knowledge explorer page LoopClaw serves at `/control/knowledge` (OC-121), run in a DOM against
 * the app's own routes: it shows the vault pages that conflict with the store, searches every
 * record through the full-text index, offers the loaded ontology's types and names each record's
 * source, a mail included.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { KNOWLEDGE_CONTROL_PATH, knowledgeFirst } from '../src/tools/knowledge-explorer.js'
import { knowledgeFile, readKnowledgeSettings, type KnowledgeSettings } from '../src/tools/knowledge-settings.js'
import { waitFor } from './fakes.js'

const TOKEN = 'control-token-0123456789'

let root: string
let settings: KnowledgeSettings

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'loopclaw-explorer-page-'))
  settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on', LOOPCLAW_KNOWLEDGE_RECALL: 'on' }, root)!
})

afterEach(() => {
  settings.index?.close()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
  rmSync(root, { recursive: true, force: true })
})

/** Load the page and its script from the routes, with every fetch answered by them under the control token. */
async function openPage(): Promise<void> {
  const routes = knowledgeFirst(TOKEN, settings, undefined, undefined)!
  const call = async (path: string, init?: RequestInit): Promise<Response> => {
    const request = new Request(new URL(path, 'http://127.0.0.1'), init)
    request.headers.set('authorization', `Bearer ${TOKEN}`)
    return (await routes(request)) ?? new Response('not found', { status: 404 })
  }
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => call(String(input), init))
  const html = await (await call(KNOWLEDGE_CONTROL_PATH)).text()
  const script = await (await call(`${KNOWLEDGE_CONTROL_PATH}/explorer.js`)).text()
  const page = new DOMParser().parseFromString(html, 'text/html')
  document.body.setAttribute('data-base', page.body.getAttribute('data-base') ?? '')
  document.body.replaceChildren(...[...page.body.children].filter((node) => node.tagName !== 'SCRIPT').map((node) => document.importNode(node, true)))
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the page's own script, as the browser would run it
  new Function(script)()
}

const text = (id: string): string => document.getElementById(id)?.textContent ?? ''

describe('the knowledge explorer page', () => {
  it('lists a vault page whose hand edit conflicts with the store, with the copy kept of it', async () => {
    const { entity } = await settings.store.recordFact({
      entity: { name: 'Billing service', kind: 'project' },
      statement: 'The billing service runs in us-east-1.',
      source: { kind: 'conversation', conversationId: 'telegram:42', excerpt: 'billing fica em us-east-1' },
    })
    const page = join(dirname(knowledgeFile(root)), 'vault', settings.store.vaultPath(entity))
    // An excerpt is the record's evidence and cannot be edited on the page: the page conflicts.
    writeFileSync(page, readFileSync(page, 'utf8').replace('  > billing fica em us-east-1', '  > changed by hand'))

    await openPage()
    await waitFor(() => text('conflicts').includes('copy at vault/.conflicts/'), 5_000, () => `the conflict; list: ${text('conflicts')}`)

    expect(text('conflicts')).toContain(`vault/${settings.store.vaultPath(entity)}`)
  })

  it('searches every record through the index and opens the entity of a hit, naming a mail as its source', async () => {
    await settings.store.recordFact({
      entity: { name: 'Acme', kind: 'organization' },
      statement: 'Acme renewed its contract for 2027.',
      source: { kind: 'mail', messageId: 'm-1@outside.test', from: 'bruno@outside.test', subject: 'Renewal', receivedAt: 1, excerpt: 'Acme signed the renewal for 2027' },
    })
    await openPage()
    await waitFor(() => text('conflicts').includes('No conflicts.'), 5_000, 'the conflicts list')

    ;(document.getElementById('fts-query') as HTMLInputElement).value = 'contract renewed'
    document.getElementById('fts-search')!.click()
    await waitFor(() => text('fts-hits').includes('Acme renewed its contract for 2027.'), 5_000, () => `the hit; status: ${text('fts-status')}`)
    ;(document.querySelector('#fts-hits button') as HTMLButtonElement).click()
    await waitFor(() => text('detail').includes('mail from bruno@outside.test "Renewal"'), 5_000, () => `the entity; detail: ${text('detail')}`)

    expect(document.querySelector('#detail h1')?.textContent).toBe('Acme')
  })

  it('offers the entity types of the loaded ontology in the kind filter', async () => {
    mkdirSync(join(dirname(knowledgeFile(root)), 'vault'), { recursive: true })
    writeFileSync(
      join(dirname(knowledgeFile(root)), 'vault', 'ontology.yaml'),
      ['format: loopzero-knowledge-ontology-v1', 'extends: loopzero-knowledge-default', 'definitions:', '  - name: vendor', '    kind: entity', '    directory: vendors'].join('\n'),
    )

    await openPage()
    const options = (): string[] => [...(document.getElementById('kind') as HTMLSelectElement).options].map((option) => option.value)
    await waitFor(() => options().includes('vendor'), 5_000, () => `the kinds: ${options().join(', ')}`)

    expect(options()).toEqual(['', 'person', 'organization', 'project', 'place', 'concept', 'meeting', 'other', 'vendor'])
  })

  it('says search is not available when the store has no index', async () => {
    settings.index?.close()
    settings = readKnowledgeSettings({ LOOPCLAW_KNOWLEDGE: 'on' }, root)!

    await openPage()
    ;(document.getElementById('fts-query') as HTMLInputElement).value = 'anything'
    document.getElementById('fts-search')!.click()
    await waitFor(() => text('fts-status').startsWith('Search is not available'), 5_000, () => `the status: ${text('fts-status')}`)

    expect(text('fts-hits')).toBe('')
  })
})
