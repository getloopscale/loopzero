import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createDevicePairing } from 'loopzero-agents/control'
import { createJobStore, createScheduler, type Scheduler } from 'loopzero-agents/tools'
import { afterEach, describe, expect, it } from 'vitest'

import { ADMIN_RPC_PATH, adminRpcFirst } from '../src/control-plane/admin-rpc-route.js'
import { BROWSERS_PATH } from '../src/control-plane/browsers-route.js'
import { createOperatorFeed, operatorConsoleSources, sessionKeyOf } from '../src/control-plane/operator-console.js'
import { createLoginCodes } from '../src/channels/whatsapp-qr.js'
import { createExecApproval, createExecApprovalStore } from '../src/tools/exec-approval.js'
import { formatUsageLine, parseUsageLine } from '../src/usage/turn-usage.js'
import { WEBCHAT_MESSAGES } from '../web/messages.js'
import { OPERATOR_BROWSERS, OPERATOR_RPC, OWNER_OPERATOR_BROWSERS, OWNER_OPERATOR_RPC } from '../web/operator-rpc.js'
import { WEBCHAT_OPERATOR_BROWSERS, WEBCHAT_OPERATOR_RPC } from '../src/webchat/owner-operator.js'

const TOKEN = 'operator-console-route-token-0123456789'
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-operator-'))
  dirs.push(dir)
  return dir
}

describe('the operator pages reach the control routes', () => {
  it('by the paths the server serves them on', () => {
    // `web/` cannot import `src/` (its own tsconfig), so this test is the tie between the two.
    expect(OPERATOR_RPC).toBe(ADMIN_RPC_PATH)
    expect(OPERATOR_BROWSERS).toBe(BROWSERS_PATH)
    expect(OWNER_OPERATOR_RPC).toBe(WEBCHAT_OPERATOR_RPC)
    expect(OWNER_OPERATOR_BROWSERS).toBe(WEBCHAT_OPERATOR_BROWSERS)
  })
})

describe('parseUsageLine', () => {
  it('reads back what formatUsageLine wrote, priced and unpriced', () => {
    const priced = formatUsageLine('webchat', { model: 'openrouter/a/b', inputTokens: 12, outputTokens: 3, costUsd: 0.000123 })
    expect(parseUsageLine(priced)).toEqual({ surface: 'webchat', model: 'openrouter/a/b', inputTokens: 12, outputTokens: 3, costUsd: 0.000123 })
    const unpriced = formatUsageLine('channel', { model: 'm', inputTokens: 1, outputTokens: 2 })
    expect(parseUsageLine(unpriced)).toEqual({ surface: 'channel', model: 'm', inputTokens: 1, outputTokens: 2 })
  })

  it('ignores a line that only quotes a usage line', () => {
    expect(parseUsageLine('loopclaw: turn failed: loopclaw: usage webchat m in=1 out=1 cost=$1')).toBeUndefined()
    expect(parseUsageLine('loopclaw: usage webchat m in=1 out=1 cost=$1 extra')).toBeUndefined()
  })
})

describe('createOperatorFeed', () => {
  it('keeps every line in the tail and counts each usage line once', () => {
    const feed = createOperatorFeed()
    feed.write('loopclaw: listening on 127.0.0.1:1')
    feed.write(formatUsageLine('control', { model: 'm', inputTokens: 5, outputTokens: 7, costUsd: 0.5 }))
    expect(feed.logs.read().lines).toHaveLength(2)
    expect(feed.usage.summary().totals).toEqual({ turns: 1, inputTokens: 5, outputTokens: 7, costUsd: 0.5, unpricedTurns: 0 })
  })
})

describe('the standing shell approvals', () => {
  it('lists a command saved with always and revokes it, so it is asked again', async () => {
    const state = tempDir()
    await createExecApproval({ store: createExecApprovalStore(state), ask: async () => 'always' })('git status')
    const store = createExecApprovalStore(state)
    expect(store.list().map((entry) => entry.command)).toEqual(['git status'])
    expect(store.revoke('git status')).toBe(true)
    expect(store.has('git status')).toBe(false)
    expect(store.revoke('git status')).toBe(false)
  })
})

describe('the admin RPC with the operator console', () => {
  interface Setup {
    readonly stateDir?: string
    readonly env?: Record<string, string | undefined>
    readonly scheduler?: Scheduler
    readonly platforms?: string[]
    readonly devices?: ReturnType<typeof createDevicePairing>
  }

  async function endpoint(setup: Setup = {}) {
    const workspace = tempDir()
    mkdirSync(join(workspace, '.loopclaw'))
    const feed = createOperatorFeed()
    feed.write('loopclaw: started')
    const env = setup.env ?? {}
    const loginCodes = createLoginCodes()
    const handler = adminRpcFirst(
      TOKEN,
      {
        env,
        model: 'm',
        platforms: setup.platforms ?? [],
        channels: () => ({ started: new Map(), failed: [] }),
        scheduler: () => setup.scheduler,
        devices: setup.devices,
        startedAt: 0,
        console: operatorConsoleSources(feed, {
          env,
          homeDir: workspace,
          secretValues: ['sk-or-very-secret'],
          platforms: setup.platforms ?? [],
          workspace,
          stateDir: setup.stateDir,
          turns: () => undefined,
          memory: () => undefined,
          loginCodes: () => loginCodes,
        }),
      },
      () => undefined,
      undefined,
    )
    const call = async (method: string, params?: unknown) => {
      const response = await handler(
        new Request(`http://claw.test${ADMIN_RPC_PATH}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify(params === undefined ? { method } : { method, params }),
        }),
      )
      return { status: response!.status, body: (await response!.json()) as { payload: Record<string, unknown> } }
    }
    return Object.assign(call, { workspace, env, loginCodes })
  }

  it('answers the log tail, the usage, the stored sessions and the standing approvals', async () => {
    const call = await endpoint({ stateDir: tempDir() })
    expect((await call('logs.tail')).body.payload).toEqual({ cursor: 1, lines: ['loopclaw: started'], truncated: false })
    expect((await call('sessions.usage')).body.payload).toMatchObject({ totals: { turns: 0 } })
    expect((await call('sessions.list')).body.payload).toMatchObject({ count: 0, sessions: [] })
    expect((await call('exec.approvals.get')).body.payload).toEqual({ approvals: [] })
  })

  it('leaves the approval methods out without a state directory', async () => {
    const call = await endpoint()
    const methods = (await call('commands.list')).body.payload.methods as string[]
    expect(methods).toContain('logs.tail')
    expect(methods).not.toContain('exec.approvals.get')
    expect(methods).not.toContain('exec.approvals.history')
  })

  it('shows the effective settings with no secret value, and writes a live one to the file and the environment', async () => {
    const dir = tempDir()
    const file = join(dir, 'loopclaw.env')
    writeFileSync(file, '# mine\nLOOPCLAW_MODEL="openrouter/a"\nOPENROUTER_API_KEY="sk-or-very-secret"\n')
    const env = { LOOPCLAW_CONFIG: file, LOOPCLAW_MODEL: 'openrouter/a', OPENROUTER_API_KEY: 'sk-or-very-secret', LOOPCLAW_WEBHOOK_URL: 'https://x.test/sk-or-very-secret' }
    const call = await endpoint({ env })
    const read = await call('config.get')
    expect(JSON.stringify(read.body)).not.toContain('sk-or-very-secret')
    expect(read.body.payload).toMatchObject({ file, entries: expect.arrayContaining([expect.objectContaining({ key: 'OPENROUTER_API_KEY', secret: true, set: true })]) })

    const set = await call('config.set', { key: 'LOOPCLAW_MODEL', value: 'openrouter/b' })
    expect(set.status).toBe(200)
    expect(env.LOOPCLAW_MODEL).toBe('openrouter/b')
    expect(readFileSync(file, 'utf8')).toBe('# mine\nOPENROUTER_API_KEY="sk-or-very-secret"\nLOOPCLAW_MODEL="openrouter/b"\n')
    expect((await call('status')).body.payload).toMatchObject({ model: 'openrouter/b' })

    expect((await call('config.set', { key: 'LOOPCLAW_THINKING', value: 'enormous' })).status).toBe(400)
    expect((await call('config.set', { key: 'LOOPCLAW_PORT', value: '1' })).status).toBe(404)
    expect(readFileSync(file, 'utf8')).not.toContain('LOOPCLAW_THINKING')
    expect((await call('secrets.list')).body.payload).toEqual({ secrets: [{ name: 'OPENROUTER_API_KEY', present: true }] })
  })

  it('refuses a live setting the starting environment pinned, since the file would not win', async () => {
    const dir = tempDir()
    const file = join(dir, 'loopclaw.env')
    writeFileSync(file, 'LOOPCLAW_MODEL="openrouter/a"\n')
    const env = { LOOPCLAW_CONFIG: file, LOOPCLAW_MODEL: 'openrouter/from-env', OPENROUTER_API_KEY: 'k' }
    const call = await endpoint({ env })
    const refused = await call('config.set', { key: 'LOOPCLAW_MODEL', value: 'openrouter/b' })
    expect(refused.status).toBe(400)
    expect(JSON.stringify(refused.body)).toContain('environment')
    expect(env.LOOPCLAW_MODEL).toBe('openrouter/from-env')
    expect(readFileSync(file, 'utf8')).toBe('LOOPCLAW_MODEL="openrouter/a"\n')
  })

  it('lists models with provider credential presence and never a key', async () => {
    const call = await endpoint({ env: { LOOPCLAW_MODEL: 'openrouter/a', LOOPCLAW_MODEL_FALLBACK: 'openrouter/b, openrouter/c', OPENROUTER_API_KEY: 'sk-or-very-secret' } })
    const models = await call('models.list')
    expect(JSON.stringify(models.body)).not.toContain('sk-or-very-secret')
    expect(models.body.payload).toMatchObject({
      active: 'openrouter/a',
      fallbacks: ['openrouter/b', 'openrouter/c'],
      providers: expect.arrayContaining([{ name: 'openrouter', credential: 'present' }, { name: 'loopzero', credential: 'missing' }]),
    })
    expect((models.body.payload.catalog as unknown[]).length).toBeGreaterThan(0)
  })

  it('lists the skills with a missing binary, the plugins, the MCP servers, the memory and the update command', async () => {
    const call = await endpoint({ env: { PATH: '', LOOPCLAW_MEMORY: 'off' } })
    const extensions = (await call('extensions.list')).body.payload as { skills: { name: string; source: string; state: string; missing?: string[] }[] }
    expect(extensions.skills.find((skill) => skill.name === 'github')).toMatchObject({ source: 'bundled', state: 'unavailable', missing: ['gh'] })
    expect((await call('memory.status')).body.payload).toEqual({ enabled: false, backend: 'builtin' })
    const update = (await call('update.status')).body.payload as { version: string; command: string }
    expect(update.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(update.command).toMatch(/^(loopclaw update --channel stable|npm i -g loopclaw@latest)$/)
  })

  it('refuses a patch of a session it does not store', async () => {
    // The rename and the archive of a real transcript are proved through startLoopClaw (operator-console-start.test.ts).
    const call = await endpoint({ stateDir: tempDir() })
    expect((await call('sessions.patch', { id: 'loopclaw-webchat:none-g0', title: 'x' })).status).toBe(404)
  })

  it('reads the exec gate receipts back as the approval history, newest first', async () => {
    const stateDir = tempDir()
    const receipt = (at: string, command: string, allowed: boolean) =>
      JSON.stringify({ at, runId: 'r', agentId: 'a', tool: 'exec', query: { tool: 'exec', scope: stateDir, command: encodeURIComponent(command) }, allowed, decidedBy: 'person', reason: 'asked' })
    writeFileSync(join(stateDir, 'activity.jsonl'), `${receipt('2026-12-03T00:00:00Z', 'ls -la', true)}\n${receipt('2026-12-03T00:00:01Z', 'rm x', false)}\n`)
    const call = await endpoint({ stateDir })
    expect((await call('exec.approvals.history')).body.payload).toEqual({
      count: 2,
      decisions: [
        { at: '2026-12-03T00:00:01Z', tool: 'exec', command: 'rm x', allowed: false, decidedBy: 'person', reason: 'asked' },
        { at: '2026-12-03T00:00:00Z', tool: 'exec', command: 'ls -la', allowed: true, decidedBy: 'person', reason: 'asked' },
      ],
    })
  })

  it('creates, edits, pauses, resumes and runs an automation, and keeps its run history', async () => {
    const path = join(tempDir(), 'schedules.json')
    const scheduler = createScheduler({
      store: createJobStore(path),
      run: () => Promise.resolve({ ok: true, text: 'done' }),
      deliver: () => Promise.resolve({ ok: true }),
      write: () => undefined,
    })
    await scheduler.start()
    try {
      const call = await endpoint({ scheduler, platforms: ['telegram'] })
      expect((await call('cron.add', { cron: '0 9 * * *', prompt: 'x', target: { platform: 'slack', channelId: '1' } })).status).toBe(400)
      expect((await call('cron.add', { cron: 'nonsense', prompt: 'x', target: { platform: 'telegram', channelId: '1' } })).status).toBe(400)
      const added = await call('cron.add', { name: 'Morning', cron: '0 9 * * *', prompt: 'brief me', target: { platform: 'telegram', channelId: '42' } })
      expect(added.status).toBe(200)
      const id = (added.body.payload.job as { id: string }).id
      const stored = () => (JSON.parse(readFileSync(path, 'utf8')) as { jobs: Record<string, unknown>[] }).jobs.find((job) => job.id === id)
      expect(stored()).toMatchObject({ name: 'Morning', prompt: 'brief me', target: { platform: 'telegram', channelId: '42' } })

      expect((await call('cron.update', { id, patch: { prompt: 'brief me now', cron: '30 8 * * 1-5' } })).status).toBe(200)
      expect(stored()).toMatchObject({ prompt: 'brief me now', cron: '30 8 * * 1-5' })
      expect((await call('cron.update', { id, patch: {} })).status).toBe(400)

      expect((await call('cron.pause', { id })).body.payload).toEqual({ id, paused: true })
      expect(stored()).toMatchObject({ paused: true })
      expect((await call('cron.resume', { id })).body.payload).toEqual({ id, paused: false })
      expect(stored()?.paused).toBeUndefined()

      expect((await call('cron.run', { id })).body.payload).toEqual({ id, outcome: 'delivered' })
      expect((await call('cron.runs', { id })).body.payload).toMatchObject({ runs: [{ jobId: id, outcome: 'delivered' }] })
      expect((await call('cron.pause', { id: 'job-missing' })).status).toBe(404)
    } finally {
      await scheduler.stop()
    }
  })

  it('lists the paired devices beside the pending ones, never a credential digest', async () => {
    const devices = createDevicePairing({ dir: tempDir() })
    const request = devices.request(devices.issueCode(), 'phone', 'abcdefghijklmnopqrstuvwxyz0123456789', 'Oslo')
    if (!request.ok) throw new Error('request refused')
    await devices.approve(request.id)
    const call = await endpoint({ devices })
    const listed = await call('device.pair.list')
    expect(listed.body.payload).toEqual({ pending: [], paired: [{ deviceId: request.id, name: 'phone', city: 'Oslo' }] })
    expect(JSON.stringify(listed.body)).not.toMatch(/[0-9a-f]{64}/)
    expect((await call('device.pair.remove', { deviceId: request.id })).status).toBe(200)
    expect((await call('device.pair.list')).body.payload).toEqual({ pending: [], paired: [] })
  })

  it('offers the WhatsApp login code only when WhatsApp is configured', async () => {
    expect(((await (await endpoint())('commands.list')).body.payload.methods as string[])).not.toContain('channels.login.code')
    const call = await endpoint({ platforms: ['whatsapp'] })
    expect((await call('channels.login.code', { channel: 'whatsapp' })).body.payload).toEqual({ channel: 'whatsapp', code: null })
    call.loginCodes.record('2@pairing-payload')
    await expect.poll(async () => ((await call('channels.login.code', { channel: 'whatsapp' })).body.payload.code as { text?: string } | null)?.text ?? '').toMatch(/[▄▀█]/)
  })
})

describe('sessionKeyOf', () => {
  it('reads the routing key out of a stored session id', () => {
    expect(sessionKeyOf('loopclaw-telegram:dm:42-g3')).toBe('telegram:dm:42')
    expect(sessionKeyOf('something-else')).toBeUndefined()
  })
})

describe('the operator pages in Swedish', () => {
  it('have a Swedish string for every operator key the pages use, so none falls back to English', () => {
    const web = join(import.meta.dirname, '..', 'web')
    const sources = ['operator-pages.tsx', 'operator-settings-pages.tsx', 'operator-kit.tsx', 'chat-app.tsx', 'notifications.tsx']
      .map((file) => readFileSync(join(web, file), 'utf8'))
      .join('\n')
    const used = new Set([...sources.matchAll(/'((?:operator|nav\.op|nav\.operator|crumb\.operator)\.?[\w.]*)'/g)].map((match) => match[1]!))
    const english = WEBCHAT_MESSAGES.en ?? {}
    const swedish = WEBCHAT_MESSAGES.sv ?? {}
    const operatorKeys = Object.keys(english).filter((key) => /^(operator\.|nav\.op|crumb\.operator)/.test(key))
    expect(operatorKeys.length).toBeGreaterThan(200)
    expect(operatorKeys.filter((key) => swedish[key] === undefined)).toEqual([])
    expect([...used].filter((key) => key.split('.').length > 1 && english[key] === undefined && !key.endsWith('.'))).toEqual([])
  })
})
