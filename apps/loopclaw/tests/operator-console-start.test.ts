/**
 * The operator console through `startLoopClaw` (OC-153): with the admin RPC on, the instance's own
 * log lines, its turns' usage, its stored sessions and its standing approvals answer on the
 * control-token endpoint, and the WebChat page's operator pages read and change them in a real
 * headless Chrome driven over the DevTools protocol. The browser case runs where a Chrome and the
 * built page (`build:web`) are present, and always with LOOPCLAW_LIVE=1 (a missing one then fails).
 */
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createJsonlLedger } from 'loopzero-agents/auth'
import { createDevicePairing } from 'loopzero-agents/control'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import type { TurnAgent } from '../src/agent-port.js'
import { startLoopClaw } from '../src/composition.js'
import { ADMIN_RPC_PATH } from '../src/control-plane/admin-rpc-route.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { createExecApproval, createExecApprovalStore } from '../src/tools/exec-approval.js'
import { findChrome, launchCdpPage, type CdpPage } from './support/cdp-browser.js'
import { startModelStub } from './session-model-stub.js'

const CONTROL_TOKEN = 'operator-console-control-token-0123456789'
const WEBCHAT_TOKEN = 'operator-console-webchat-token-0123456789'
// Assembled at run time so no key-shaped literal sits in the source; the stub accepts any key.
const STUB_KEY = ['sk', 'stub', 'operator', 'console'].join('-')
const APPROVED = 'git status --short'
const JOB_ID = 'job-seeded1'
const DEVICE_CREDENTIAL = ['device', 'credential', 'for', 'the', 'operator', 'test', '0123456789'].join('-')

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

interface Instance {
  readonly base: string
  readonly state: string
  readonly workspace: string
  readonly config: string
  readonly sessionId: string
  readonly deviceId: string
}

/**
 * One stored conversation in the layout the SDK's `listSessions` reads (`projects/<cwd>/<id>.jsonl`,
 * the session id and cwd on the head line), named as LoopClaw names a chat session's agent.
 */
function seedTranscript(workspace: string, sessionId: string): void {
  const dir = join(workspace, '.loopclaw', 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${sessionId.replace(/[^a-zA-Z0-9_-]/g, '-')}.jsonl`), `${JSON.stringify({ type: 'session', sessionId, cwd: workspace })}\n`)
}

/** The app with WebChat and the admin RPC on, one command approved for good, turns answered by the stub. */
async function startInstance(): Promise<Instance> {
  const root = tempDir('loopclaw-operator-start-')
  const state = join(root, 'state')
  const workspace = join(root, 'workspace')
  mkdirSync(state)
  mkdirSync(workspace)
  // The approval goes through the gate with the state directory's ledger, so the history holds its receipt.
  await createExecApproval({ store: createExecApprovalStore(state), ask: async () => 'always', ledger: createJsonlLedger(state) })(APPROVED)
  const sessionId = 'loopclaw-webchat:seeded-g0'
  seedTranscript(workspace, sessionId)
  mkdirSync(join(workspace, '.loopclaw'), { recursive: true })
  writeFileSync(
    join(workspace, '.loopclaw', 'schedules.json'),
    JSON.stringify({ version: 1, jobs: [{ id: JOB_ID, name: 'Seeded brief', cron: '0 9 * * *', prompt: 'brief me', target: { platform: 'telegram', channelId: '42' }, createdAt: 1 }] }),
  )
  const pairing = createDevicePairing({ dir: state })
  const request = pairing.request(pairing.issueCode(), 'Operator phone', DEVICE_CREDENTIAL, 'Oslo')
  if (!request.ok) throw new Error('the seeded device request was refused')
  await pairing.approve(request.id)
  const config = join(root, 'loopclaw.env')
  const stub = await startModelStub({ reply: () => 'done' })
  cleanups.push(() => stub.close())
  vi.stubEnv('HOME', state)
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
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_CONFIG: config,
    },
    agentFactory: () =>
      Agent.create({ apiKey: STUB_KEY, model: { id: 'openai/stub', url: stub.url }, local: { cwd: workspace, sessionDir: join(workspace, '.sessions') } }) as unknown as TurnAgent,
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
  return { base: `http://127.0.0.1:${String(handle.address().port)}`, state, workspace, config, sessionId, deviceId: request.id }
}

async function rpc<T>(instance: Instance, method: string, params?: unknown, token = CONTROL_TOKEN): Promise<{ status: number; payload: T }> {
  const response = await fetch(`${instance.base}${ADMIN_RPC_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(params === undefined ? { method } : { method, params }),
  })
  const body = (await response.json()) as { payload: T }
  return { status: response.status, payload: body.payload }
}

/** One `/control` turn with the owner token, to its `done` frame: the turn writes its usage line. */
async function controlTurn(instance: Instance): Promise<void> {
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
  socket.send(JSON.stringify({ type: 'chat', message: 'count this turn' }))
  await done
}

interface UsageAnswer {
  readonly totals: { readonly turns: number; readonly inputTokens: number; readonly outputTokens: number }
  readonly bySurface: readonly { readonly key: string; readonly turns: number }[]
}

describe('the operator console methods, through startLoopClaw', () => {
  it('tails the instance’s own log lines on the admin RPC', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const tail = await rpc<{ cursor: number; lines: string[] }>(instance, 'logs.tail')
    expect(tail.status).toBe(200)
    expect(tail.payload.lines.some((line) => line.includes('admin RPC on'))).toBe(true)
    expect(tail.payload.lines.join('\n')).not.toContain(CONTROL_TOKEN)
  })

  it('counts a finished /control turn in the usage totals', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    await controlTurn(instance)
    await expect.poll(async () => (await rpc<UsageAnswer>(instance, 'sessions.usage')).payload.totals.turns, { timeout: 15_000 }).toBe(1)
    const usage = (await rpc<UsageAnswer>(instance, 'sessions.usage')).payload
    expect(usage.bySurface).toEqual([expect.objectContaining({ key: 'control', turns: 1 })])
  })

  it('lists the standing approvals from the state directory and revokes one', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    expect((await rpc<{ approvals: { command: string }[] }>(instance, 'exec.approvals.get')).payload.approvals.map((entry) => entry.command)).toEqual([APPROVED])
    expect((await rpc(instance, 'exec.approvals.revoke', { command: APPROVED })).status).toBe(200)
    expect(createExecApprovalStore(instance.state).has(APPROVED)).toBe(false)
  })

  it('answers the stored sessions, and refuses every method without the control token', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    expect((await rpc<{ count: number }>(instance, 'sessions.list')).status).toBe(200)
    expect((await rpc(instance, 'logs.tail', undefined, WEBCHAT_TOKEN)).status).toBe(401)
  })

  it('writes a live setting to the config file and the running model routes, and refuses one the environment pinned', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const read = await rpc<{ entries: { key: string }[] }>(instance, 'config.get')
    expect(read.status).toBe(200)
    expect(JSON.stringify(read.payload)).not.toContain(CONTROL_TOKEN)
    expect(JSON.stringify(read.payload)).not.toContain(STUB_KEY)
    expect((await rpc(instance, 'config.set', { key: 'LOOPCLAW_MODEL_FALLBACK', value: 'openrouter/backup' })).status).toBe(200)
    expect(readFileSync(instance.config, 'utf8')).toBe('LOOPCLAW_MODEL_FALLBACK="openrouter/backup"\n')
    expect((await rpc<{ fallbacks: string[] }>(instance, 'models.list')).payload.fallbacks).toEqual(['openrouter/backup'])
    expect((await rpc(instance, 'config.set', { key: 'LOOPCLAW_MODEL', value: 'openrouter/other' })).status).toBe(400)
    expect((await rpc(instance, 'config.set', { key: 'LOOPCLAW_PORT', value: '1' })).status).toBe(400)
    const secrets = await rpc<{ secrets: { name: string; present: boolean }[] }>(instance, 'secrets.list')
    expect(secrets.payload.secrets).toEqual(expect.arrayContaining([{ name: 'LOOPCLAW_CONTROL_TOKEN', present: true }, { name: 'OPENROUTER_API_KEY', present: true }]))
  })

  it('renames, archives and sets the reasoning level of a stored session, kept in the state directory', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const id = instance.sessionId
    expect((await rpc<{ sessions: { id: string }[] }>(instance, 'sessions.list')).payload.sessions.map((entry) => entry.id)).toEqual([id])
    expect((await rpc(instance, 'sessions.patch', { id, title: 'Trip plans', thinking: 'high' })).status).toBe(200)
    expect(JSON.parse(readFileSync(join(instance.state, 'session-labels.json'), 'utf8'))).toEqual({ version: 1, labels: [{ sessionId: id, title: 'Trip plans' }] })
    expect((await rpc<{ sessions: { thinking?: string }[] }>(instance, 'sessions.list')).payload.sessions[0]?.thinking).toBe('high')
    expect((await rpc(instance, 'sessions.patch', { id, archived: true })).status).toBe(200)
    expect((await rpc<{ count: number }>(instance, 'sessions.list')).payload.count).toBe(0)
    expect((await rpc<{ count: number }>(instance, 'sessions.list', { includeArchived: true })).payload.count).toBe(1)
  })

  it('edits, pauses, resumes and runs a stored automation, and lists the run', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const stored = () => (JSON.parse(readFileSync(join(instance.workspace, '.loopclaw', 'schedules.json'), 'utf8')) as { jobs: Record<string, unknown>[] }).jobs[0]
    expect((await rpc(instance, 'cron.update', { id: JOB_ID, patch: { prompt: 'brief me now' } })).status).toBe(200)
    expect(stored()).toMatchObject({ prompt: 'brief me now' })
    expect((await rpc(instance, 'cron.pause', { id: JOB_ID })).status).toBe(200)
    expect(stored()).toMatchObject({ paused: true })
    expect((await rpc(instance, 'cron.resume', { id: JOB_ID })).status).toBe(200)
    expect(stored()?.paused).toBeUndefined()
    expect((await rpc(instance, 'cron.run', { id: JOB_ID })).status).toBe(200)
    expect((await rpc<{ runs: { jobId: string }[] }>(instance, 'cron.runs')).payload.runs.map((run) => run.jobId)).toEqual([JOB_ID])
  })

  it('lists the paired device and removes it from the state directory, and reads the approval history', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    expect((await rpc<{ paired: unknown[] }>(instance, 'device.pair.list')).payload.paired).toEqual([{ deviceId: instance.deviceId, name: 'Operator phone', city: 'Oslo' }])
    expect((await rpc(instance, 'device.pair.remove', { deviceId: instance.deviceId })).status).toBe(200)
    expect(JSON.parse(readFileSync(join(instance.state, 'devices.json'), 'utf8'))).toEqual({ devices: [] })
    const history = await rpc<{ decisions: { command?: string; allowed: boolean }[] }>(instance, 'exec.approvals.history')
    expect(history.payload.decisions).toEqual([expect.objectContaining({ command: APPROVED, allowed: true })])
  })

  it('reads the skills, plugins and MCP servers, the update channel and the memory state', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const extensions = await rpc<{ skills: { name: string; source: string }[] }>(instance, 'extensions.list')
    expect(extensions.payload.skills.some((skill) => skill.source === 'bundled')).toBe(true)
    const update = await rpc<{ version: string; command: string }>(instance, 'update.status')
    expect(update.payload.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(update.payload.command).toMatch(/loopclaw update|npm i -g loopclaw@latest/)
    expect((await rpc(instance, 'memory.status')).payload).toEqual({ enabled: false, backend: 'builtin' })
  })
})

const CHROME = findChrome()
const BUNDLE = existsSync(fileURLToPath(new URL('../dist/web/assets/app.js', import.meta.url)))
const BROWSER = (CHROME !== undefined && BUNDLE) || process.env.LOOPCLAW_LIVE === '1'

/** Click the operator menu entry whose label is `label`, opening the menu first on a narrow window. */
const openPlace = (page: CdpPage, label: string): Promise<boolean> =>
  page.evaluate<boolean>(
    `(() => { document.querySelector('button[aria-label="Show the menu"]')?.click(); const b = [...document.querySelectorAll('nav[aria-label="Operator"] button')].find((e) => e.textContent.includes(${JSON.stringify(label)})); b?.click(); return b !== undefined })()`,
  )

const pageText = (page: CdpPage): Promise<string> => page.evaluate<string>('document.querySelector("main.claw-page")?.innerText ?? ""')

describe.skipIf(!BROWSER)('the operator pages in a browser, through startLoopClaw', () => {
  it('asks for the control token, then reads the overview, the logs and the usage, and revokes an approval', { timeout: 120_000 }, async () => {
    if (CHROME === undefined || !BUNDLE) throw new Error('LOOPCLAW_LIVE=1 needs a Chrome (LOOPCLAW_TEST_CHROME) and the built page (pnpm run build:web)')
    const instance = await startInstance()
    await controlTurn(instance)
    const page = await launchCdpPage(CHROME)
    cleanups.push(() => page.close())

    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(() => page.evaluate<boolean>('document.readyState === "complete"'), { timeout: 20_000 }).toBe(true)
    await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.token', ${JSON.stringify(WEBCHAT_TOKEN)})`)
    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(() => openPlace(page, 'Overview'), { timeout: 20_000 }).toBe(true)

    // No control token yet: the page asks for it, and a wrong one brings the form back.
    await expect.poll(() => pageText(page), { timeout: 10_000 }).toContain('Operator access')
    const submit = (token: string): Promise<void> =>
      page.evaluate(
        `(() => { const i = document.querySelector('main.claw-page form input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(token)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit() })()`,
      )
    await submit('not-the-control-token-0123456789')
    await expect.poll(() => pageText(page), { timeout: 10_000 }).toContain('Operator access')
    await submit(CONTROL_TOKEN)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('UPTIME')
    expect(await pageText(page)).toContain('openrouter/stub')

    await expect.poll(() => openPlace(page, 'Logs'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('admin RPC on')

    await expect.poll(() => openPlace(page, 'Usage'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => page.evaluate<string>('document.querySelector("main.claw-page table")?.innerText ?? ""'), { timeout: 15_000 }).toContain('control')

    await expect.poll(() => openPlace(page, 'Approvals'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain(APPROVED)
    await page.evaluate(`[...document.querySelectorAll('main.claw-page button')].find((b) => b.textContent === 'Revoke').click()`)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('The approval was revoked.')
    expect(createExecApprovalStore(instance.state).has(APPROVED)).toBe(false)
    // The control token never reaches a URL or a cookie: it lives in the tab's sessionStorage only.
    expect(await page.evaluate<string>('location.href')).not.toContain(CONTROL_TOKEN)
    expect(await page.evaluate<string>('document.cookie')).toBe('')
  })

  it('reads every settings page and writes through each one, in Swedish too', { timeout: 180_000 }, async () => {
    if (CHROME === undefined || !BUNDLE) throw new Error('LOOPCLAW_LIVE=1 needs a Chrome (LOOPCLAW_TEST_CHROME) and the built page (pnpm run build:web)')
    const instance = await startInstance()
    const page = await launchCdpPage(CHROME)
    cleanups.push(() => page.close())
    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(() => page.evaluate<boolean>('document.readyState === "complete"'), { timeout: 20_000 }).toBe(true)
    await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.token', ${JSON.stringify(WEBCHAT_TOKEN)}); sessionStorage.setItem('loopclaw.operator.token', ${JSON.stringify(CONTROL_TOKEN)})`)
    await page.navigate(`${instance.base}/webchat`)
    // confirm() would block the page under the DevTools protocol; the owner's answer is yes.
    const confirmYes = (): Promise<void> => page.evaluate('window.confirm = () => true')
    const click = (text: string): Promise<boolean> =>
      page.evaluate<boolean>(`(() => { const b = [...document.querySelectorAll('main.claw-page button')].find((e) => e.textContent.trim() === ${JSON.stringify(text)}); b?.click(); return b !== undefined })()`)
    const type = (label: string, value: string): Promise<boolean> =>
      page.evaluate<boolean>(
        `(() => { const i = document.querySelector('main.claw-page [aria-label=${JSON.stringify(label)}]'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); return true })()`,
      )

    await expect.poll(() => openPlace(page, 'Configuration'), { timeout: 20_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('LOOPCLAW_MODEL_FALLBACK')
    expect(await pageText(page)).not.toContain(CONTROL_TOKEN)
    expect(await pageText(page)).toContain('LOOPCLAW_CONTROL_TOKEN')
    await expect.poll(() => type('LOOPCLAW_MODEL_FALLBACK', 'openrouter/from-the-page'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('LOOPCLAW_MODEL_FALLBACK was saved')
    expect(readFileSync(instance.config, 'utf8')).toBe('LOOPCLAW_MODEL_FALLBACK="openrouter/from-the-page"\n')

    await expect.poll(() => openPlace(page, 'Models'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('openrouter/from-the-page')
    expect(await pageText(page)).toContain('openrouter/stub')

    await expect.poll(() => openPlace(page, 'Skills and tools'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('bundled')
    expect(await pageText(page)).toContain('Plugins')
    // The runtime switch (OC-153): a skill turned off and back on from the page, kept in the state directory.
    const skill = (await rpc<{ skills: { name: string }[] }>(instance, 'extensions.list')).payload.skills[0]?.name ?? ''
    const switchSkill = (label: string): Promise<boolean> =>
      page.evaluate<boolean>(`(() => { const b = document.querySelector('main.claw-page button[aria-label=${JSON.stringify(`${label} ${skill}`)}]'); b?.click(); return b !== null })()`)
    const switches = () => (JSON.parse(readFileSync(join(instance.state, 'extension-switches.json'), 'utf8')) as { disabled: { skills: string[] } }).disabled.skills
    await expect.poll(() => switchSkill('Turn off'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain(`${skill} is off from the next turn.`)
    expect(switches()).toEqual([skill])
    await expect.poll(() => switchSkill('Turn on'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain(`${skill} is on from the next turn.`)
    expect(switches()).toEqual([])

    await expect.poll(() => openPlace(page, 'Update and memory'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 20_000 }).toMatch(/loopclaw update|npm i -g loopclaw@latest/)
    expect(await pageText(page)).toContain('dreaming consolidates it in a background pass')

    await expect.poll(() => openPlace(page, 'Channel status'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('No chat platform is configured.')

    await expect.poll(() => openPlace(page, 'Automations'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('Seeded brief')
    expect(await click('Pause')).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain(`Paused ${JOB_ID}.`)
    const job = () => (JSON.parse(readFileSync(join(instance.workspace, '.loopclaw', 'schedules.json'), 'utf8')) as { jobs: { paused?: boolean; prompt: string }[] }).jobs[0]
    expect(job()?.paused).toBe(true)
    expect(await click('Resume')).toBe(true)
    await expect.poll(() => job()?.paused, { timeout: 15_000 }).toBeUndefined()
    expect(await click('Run now')).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 30_000 }).toContain(`Ran ${JOB_ID}`)
    await expect.poll(() => page.evaluate<string>('[...document.querySelectorAll("main.claw-page table")].map((t) => t.innerText).join("\\n")'), { timeout: 15_000 }).toContain(JOB_ID)

    await expect.poll(() => openPlace(page, 'Sessions'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain(instance.sessionId)
    await expect.poll(() => type(`Title of ${instance.sessionId}`, 'Named in the browser'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('The session was renamed.')
    expect(JSON.parse(readFileSync(join(instance.state, 'session-labels.json'), 'utf8'))).toEqual({ version: 1, labels: [{ sessionId: instance.sessionId, title: 'Named in the browser' }] })
    expect(await click('Archive')).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('The session was archived.')
    expect(JSON.parse(readFileSync(join(instance.state, 'session-labels.json'), 'utf8')).labels[0]).toMatchObject({ archived: true })

    await expect.poll(() => openPlace(page, 'Approvals'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('Decision history')
    await expect.poll(() => page.evaluate<string>('[...document.querySelectorAll("main.claw-page table")].map((t) => t.innerText).join("\\n")'), { timeout: 15_000 }).toContain(APPROVED)

    await expect.poll(() => openPlace(page, 'Devices'), { timeout: 10_000 }).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('Operator phone')
    await confirmYes()
    expect(await click('Remove')).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('The device was removed.')
    expect(JSON.parse(readFileSync(join(instance.state, 'devices.json'), 'utf8'))).toEqual({ devices: [] })

    // The same pages in Swedish: the labels come from the Swedish catalogue.
    await page.evaluate(`sessionStorage.setItem('loopclaw.webchat.locale', 'sv')`)
    await page.navigate(`${instance.base}/webchat`)
    await expect.poll(
      () => page.evaluate<boolean>(`(() => { document.querySelector('button[aria-label="Visa menyn"]')?.click(); const b = [...document.querySelectorAll('nav[aria-label="Operatör"] button')].find((e) => e.textContent.includes('Konfiguration')); b?.click(); return b !== undefined })()`),
      { timeout: 20_000 },
    ).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('Hemligheter')
    expect(await pageText(page)).toContain('gäller direkt')
    await expect.poll(
      () => page.evaluate<boolean>(`(() => { document.querySelector('button[aria-label="Visa menyn"]')?.click(); const b = [...document.querySelectorAll('nav[aria-label="Operatör"] button')].find((e) => e.textContent.includes('Färdigheter och verktyg')); b?.click(); return b !== undefined })()`),
      { timeout: 20_000 },
    ).toBe(true)
    await expect.poll(() => pageText(page), { timeout: 15_000 }).toContain('Stäng av')
  })
})
