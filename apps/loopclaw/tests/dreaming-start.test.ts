/**
 * Dreaming through `startLoopClaw` (OC-153): a `/control` turn is recorded in the owner's scope in
 * `<state>/memory/turns.jsonl` beside earlier sessions' turns; a run over that file saves a memory
 * the owner repeated into the owner's SDK memory store, writes `DREAMS.md`, answers on the admin
 * RPC, is undone from it, and the WebChat Dreaming page shows it in a headless Chrome. The dream's
 * model is a scripted double typed against `DreamingModel`; the chat turn goes to a local stub.
 */
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DreamingModel, DreamingModelAnswer, DreamRunReport } from 'loopzero-agents/dreaming'
import { Agent, listMemoryFacts } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import type { TurnAgent } from '../src/agent-port.js'
import { startLoopClaw } from '../src/composition.js'
import { ADMIN_RPC_PATH } from '../src/control-plane/admin-rpc-route.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { findChrome, launchCdpPage } from './support/cdp-browser.js'
import { startModelStub } from './session-model-stub.js'

const CONTROL_TOKEN = 'dreaming-start-control-token-0123456789'
const WEBCHAT_TOKEN = 'dreaming-start-webchat-token-0123456789'
const STUB_KEY = ['sk', 'stub', 'dreaming', 'start'].join('-')
const MEMORY = 'The owner goes bouldering at a climbing gym.'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

/** The scripted dream model: it cites every excerpt that mentions the gym, and records each prompt. */
function scriptedDreamModel(): DreamingModel & { readonly prompts: string[] } {
  const prompts: string[] = []
  const model = async (prompt: string): Promise<DreamingModelAnswer> => {
    prompts.push(prompt)
    const json = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '{"excerpts":[]}'
    const excerpts = (JSON.parse(json) as { excerpts: { id: string; text: string }[] }).excerpts
    const evidence = excerpts.filter((excerpt) => /climbing gym/i.test(excerpt.text)).map((excerpt) => excerpt.id)
    return {
      text: JSON.stringify({ memories: [{ text: MEMORY, evidence, importance: 8 }], diary: 'Chalk and Saturday plans kept surfacing.' }),
      usage: { inputTokens: 700, outputTokens: 60, totalTokens: 760 },
    }
  }
  return Object.assign(model, { prompts })
}

interface Instance {
  readonly base: string
  readonly state: string
  readonly workspace: string
  readonly model: ReturnType<typeof scriptedDreamModel>
}

async function startInstance(): Promise<Instance> {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-dreaming-start-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const state = join(root, 'state')
  const workspace = join(root, 'workspace')
  mkdirSync(state)
  mkdirSync(workspace)
  const stub = await startModelStub({ reply: () => 'Have fun at the climbing gym.' })
  cleanups.push(() => stub.close())
  vi.stubEnv('HOME', state)
  const model = scriptedDreamModel()
  let handle: ControlPlaneHandle | undefined
  const app = await startLoopClaw({
    cwd: workspace,
    env: {
      LOOPCLAW_MODEL: 'openrouter/stub',
      OPENROUTER_API_KEY: STUB_KEY,
      LOOPCLAW_PORT: '0',
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      LOOPCLAW_ADMIN_RPC: 'on',
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_TRANSCRIPTS: 'on',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_CONFIG: join(root, 'loopclaw.env'),
      LOOPCLAW_DREAMING_SCHEDULE: '0 4 * * *',
      LOOPCLAW_DREAMING_TIMEZONE: 'Europe/Stockholm',
    },
    agentFactory: () =>
      Agent.create({ apiKey: STUB_KEY, model: { id: 'openai/stub', url: stub.url }, local: { cwd: workspace, sessionDir: join(workspace, '.sessions') } }) as unknown as TurnAgent,
    dreamingModel: model,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [],
    stdout: () => undefined,
    stderr: () => undefined,
    listen: async (options) => {
      handle = await listenControlPlane(options)
      return handle
    },
  })
  cleanups.push(async () => {
    await app.close()
  })
  if (handle === undefined) throw new Error('the control plane did not listen')
  return { base: `http://127.0.0.1:${String(handle.address().port)}`, state, workspace, model }
}

async function rpc<T>(instance: Instance, method: string, params?: unknown): Promise<{ status: number; payload: T }> {
  const response = await fetch(`${instance.base}${ADMIN_RPC_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CONTROL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(params === undefined ? { method } : { method, params }),
  })
  const body = (await response.json()) as { payload: T }
  return { status: response.status, payload: body.payload }
}

/** One `/control` turn with the owner token, to its `done` frame: LoopClaw records it in the owner's scope. */
async function controlTurn(instance: Instance, message: string): Promise<void> {
  const socket = new WebSocket(`${instance.base.replace(/^http/, 'ws')}/control`, { headers: { authorization: `Bearer ${CONTROL_TOKEN}` } })
  cleanups.push(() => socket.close())
  const done = new Promise<void>((resolve, reject) => {
    socket.on('message', (data) => {
      const frame = JSON.parse(String(data)) as { type?: string }
      if (frame.type === 'done') resolve()
      if (frame.type === 'error') reject(new Error(`the control turn failed: ${String(data)}`))
    })
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  socket.send(JSON.stringify({ type: 'chat', message }))
  await done
}

/** Earlier turns of other sessions, in the layout LoopClaw writes: two of the owner's, one of a stranger's. */
function seedEarlierTurns(turnsFile: string): void {
  const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
  const rows = [
    { surface: 'telegram', sessionKey: 'telegram-dm-owner', user: 'Back from the climbing gym, my forearms hurt', assistant: 'Rest well.', at: hoursAgo(50), scope: 'owner' },
    { surface: 'webchat', sessionKey: 'webchat-plans', user: 'Book me the climbing gym on Saturday morning', assistant: 'Booked.', at: hoursAgo(26), scope: 'owner' },
    { surface: 'telegram', sessionKey: 'telegram-dm-stranger', user: 'I adore sailing, remember that', assistant: 'Sure.', at: hoursAgo(3), scope: 'telegram:stranger' },
  ]
  appendFileSync(turnsFile, rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
}

const ownerMemory = (instance: Instance) => listMemoryFacts(instance.workspace, { directory: join(instance.state, 'memory'), userId: 'owner' })

describe('dreaming through startLoopClaw', () => {
  it('records a /control turn in the owner’s scope, dreams over the real files, saves to the owner’s memory, and undoes it', { timeout: 90_000 }, async () => {
    const instance = await startInstance()
    const turnsFile = join(instance.state, 'memory', 'turns.jsonl')
    await controlTurn(instance, 'Climbing gym again tonight, new bouldering problems')
    await expect.poll(() => (existsSync(turnsFile) ? readFileSync(turnsFile, 'utf8') : ''), { timeout: 15_000 }).toContain('"scope":"owner"')
    seedEarlierTurns(turnsFile)

    const status = await rpc<{ enabled: boolean; schedule: string; timezone: string; nextRunAt: number; model: boolean }>(instance, 'dreaming.status')
    expect(status.payload).toMatchObject({ enabled: true, schedule: '0 4 * * *', timezone: 'Europe/Stockholm', model: true })
    expect(status.payload.nextRunAt).toBeGreaterThan(Date.now())

    // A preview asks the model and writes nothing.
    const preview = await rpc<{ report: DreamRunReport }>(instance, 'dreaming.run', { dryRun: true })
    expect(preview.payload.report).toMatchObject({ status: 'ok', dryRun: true, promoted: [expect.objectContaining({ text: MEMORY, memoryId: '' })] })
    expect(await ownerMemory(instance)).toEqual([])
    expect(existsSync(join(instance.state, 'memory', 'dreaming', 'DREAMS.md'))).toBe(false)

    const run = await rpc<{ report: DreamRunReport }>(instance, 'dreaming.run')
    const report = run.payload.report
    expect(report).toMatchObject({ status: 'ok', trigger: 'manual', tracesRead: 4, tracesUsed: 3, excluded: { untrusted: 1 } })
    expect(report.promoted).toEqual([expect.objectContaining({ text: MEMORY, traces: 3, sessions: 3 })])
    // The model never saw the stranger's turn; the memory is in the owner's SDK store, on disk.
    expect(instance.model.prompts.at(-1)).not.toContain('sailing')
    expect((await ownerMemory(instance)).map((fact) => fact.text)).toEqual([MEMORY])
    const diary = readFileSync(join(instance.state, 'memory', 'dreaming', 'DREAMS.md'), 'utf8')
    expect(diary).toContain('Chalk and Saturday plans kept surfacing.')
    expect(diary).toContain(`run=${report.id}`)
    const read = await rpc<{ found: boolean; entries: { runId: string }[] }>(instance, 'doctor.memory.dreamDiary', { limit: 5 })
    expect(read.payload).toMatchObject({ found: true, entries: [{ runId: report.id }] })

    // Nothing new since: the next run is skipped without a model call.
    const calls = instance.model.prompts.length
    expect((await rpc<{ report: DreamRunReport }>(instance, 'dreaming.run')).payload.report.status).toBe('skipped')
    expect(instance.model.prompts).toHaveLength(calls)

    expect((await rpc(instance, 'dreaming.undo', { runId: report.id })).payload).toEqual({ runId: report.id, removed: 1, missing: 0 })
    expect(await ownerMemory(instance)).toEqual([])
    expect((await rpc(instance, 'dreaming.undo', { runId: report.id })).status).toBe(404)

    expect((await rpc<{ enabled: boolean; nextRunAt?: number }>(instance, 'dreaming.setEnabled', { enabled: false })).payload).toMatchObject({ enabled: false })
    expect(JSON.parse(readFileSync(join(instance.state, 'memory', 'dreaming', 'dreaming-state.json'), 'utf8'))).toMatchObject({ enabled: false })
    expect((await rpc<{ nextRunAt?: number }>(instance, 'dreaming.status')).payload.nextRunAt).toBeUndefined()
  })
})

const CHROME = findChrome()
const BUNDLE = existsSync(fileURLToPath(new URL('../dist/web/assets/app.js', import.meta.url)))
const BROWSER = (CHROME !== undefined && BUNDLE) || process.env.LOOPCLAW_LIVE === '1'

describe.skipIf(!BROWSER)('the Dreaming page in a browser, through startLoopClaw', () => {
  it('dreams from the page, shows the run and the diary, and undoes it, in Swedish too', { timeout: 120_000 }, async () => {
    if (CHROME === undefined || !BUNDLE) throw new Error('LOOPCLAW_LIVE=1 needs a Chrome (LOOPCLAW_TEST_CHROME) and the built page (pnpm run build:web)')
    const instance = await startInstance()
    const turnsFile = join(instance.state, 'memory', 'turns.jsonl')
    await controlTurn(instance, 'Climbing gym again tonight, new bouldering problems')
    await expect.poll(() => (existsSync(turnsFile) ? readFileSync(turnsFile, 'utf8') : ''), { timeout: 15_000 }).toContain('"scope":"owner"')
    seedEarlierTurns(turnsFile)
    const page = await launchCdpPage(CHROME)
    cleanups.push(() => page.close())
    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(() => page.evaluate<boolean>('document.readyState === "complete"'), { timeout: 20_000 }).toBe(true)
    await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.token', ${JSON.stringify(WEBCHAT_TOKEN)}); sessionStorage.setItem('loopclaw.operator.token', ${JSON.stringify(CONTROL_TOKEN)})`)
    await page.navigate(`${instance.base}/webchat`)
    const open = (menu: string, nav: string, label: string): Promise<boolean> =>
      page.evaluate<boolean>(
        `(() => { document.querySelector('button[aria-label=${JSON.stringify(menu)}]')?.click(); const b = [...document.querySelectorAll('nav[aria-label=${JSON.stringify(nav)}] button')].find((e) => e.textContent.includes(${JSON.stringify(label)})); b?.click(); return b !== undefined })()`,
      )
    const text = (): Promise<string> => page.evaluate<string>('document.querySelector("main.claw-page")?.innerText ?? ""')
    const click = (label: string): Promise<boolean> =>
      page.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('main.claw-page button')].find((e) => e.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return b !== undefined })()`)

    await expect.poll(() => open('Show the menu', 'Operator', 'Dreaming'), { timeout: 20_000 }).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toContain('0 4 * * * (Europe/Stockholm)')
    expect(await text()).toContain('No run yet.')

    expect(await click('Preview')).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toContain('it would save 1 from 3 turns, and wrote nothing')
    expect(await ownerMemory(instance)).toEqual([])

    expect(await click('Dream now')).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toContain('The run ended ok: 1 saved from 3 turns.')
    await expect.poll(text, { timeout: 15_000 }).toContain('Chalk and Saturday plans kept surfacing.')
    expect(await text()).toContain(MEMORY)
    expect((await ownerMemory(instance)).map((fact) => fact.text)).toEqual([MEMORY])

    await page.evaluate('window.confirm = () => true')
    expect(await click('Undo')).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toMatch(/was undone: 1 memories removed/)
    expect(await ownerMemory(instance)).toEqual([])

    expect(await click('Turn off')).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toContain('Dreaming is off.')

    await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.locale', 'sv')`)
    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(() => open('Visa menyn', 'Operatör', 'Drömmande'), { timeout: 20_000 }).toBe(true)
    await expect.poll(text, { timeout: 15_000 }).toContain('Drömdagbok')
    expect(await text()).toContain('Slå på')
  })
})
