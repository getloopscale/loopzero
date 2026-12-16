/**
 * OC-161 and OC-160 on a started LoopClaw, over HTTP on loopback: the synthetic channel runs beside
 * the configured platforms, `loopclaw qa run` drives it through `/synthetic`, the QA Lab answers
 * only with the control token, and the admin RPC reports the synthetic platform. No model is
 * called; the chat agent is a fake.
 */
import 'reflect-metadata'

import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { runCli } from '../src/cli.js'
import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { type ConversationScorer, readQaJudge } from '../src/qa/qa-judge.js'
import { readQaSettings } from '../src/qa/qa-wiring.js'
import { capturingStream, fakeBuilders, OPEN_DMS } from './composition-fixtures.js'
import { assistant, FakeAgent, finished } from './fakes.js'
import { harness } from './support/cli-harness.js'

const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'
const running: RunningLoopClaw[] = []

afterEach(async () => {
  for (const app of running.splice(0)) {
    await app.loop.stopAll()
    await app.close()
  }
})

function scenarioFile(dir: string): string {
  const file = join(dir, 'smoke.qa.json')
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      scenarios: [
        { id: 'answers', steps: [{ send: 'hello' }, { expect: { contains: 'hello from the agent', timeoutMs: 10_000 } }] },
        { id: 'wrong-answer', steps: [{ send: 'hello' }, { expect: { contains: 'something else', timeoutMs: 300 } }] },
      ],
    }),
  )
  return file
}

async function start(extra: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-qa-lab-'))
  const { builders } = fakeBuilders()
  const file = scenarioFile(dir)
  const app = await startLoopClaw({
    env: {
      ...OPEN_DMS,
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
      LOOPCLAW_QA_SCENARIOS: file,
      ...extra,
    },
    agentFactory: () => new FakeAgent({ frames: [assistant('a /control agent answered')] }),
    getOrCreate: async () =>
      Object.assign(new FakeAgent({ frames: [assistant('hello from the agent'), finished()] }), { dispose: async () => undefined }) as never,
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
  })
  running.push(app)
  await app.loop.ready
  const port = app.address().port
  return { base: `http://127.0.0.1:${port}`, port, file }
}

describe('the synthetic channel on a started LoopClaw', () => {
  it('passes a scenario through loopclaw qa run and fails a wrong one, with a JSON report and exit 1', async () => {
    const { port, file } = await start()
    const cli = harness()
    Object.assign(cli.io.env, { LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(port) })
    const code = await runCli(['qa', 'run', file, '--json'], cli.io)
    const report = JSON.parse(cli.stdout()) as { ok: boolean; scenarios: { id: string; ok: boolean; steps: { error?: string }[] }[] }
    expect(report.scenarios.map((scenario) => [scenario.id, scenario.ok])).toEqual([
      ['answers', true],
      ['wrong-answer', false],
    ])
    expect(report.scenarios[1]!.steps[1]!.error).toMatch(/the last was sent "hello from the agent"/)
    expect(code).toBe(1)
    const one = harness()
    Object.assign(one.io.env, { LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(port) })
    expect(await runCli(['qa', 'run', file, '--scenario', 'answers'], one.io)).toBe(0)
    expect(one.stdout()).toMatch(/^PASS answers \(\d+ ms\)\n1 passed, 0 failed/)
  })

  it('serves the QA Lab and the synthetic routes only with the control token', async () => {
    const { base } = await start()
    expect((await fetch(`${base}/qa-lab`)).status).toBe(401)
    expect((await fetch(`${base}/synthetic/transcript`)).status).toBe(401)
    const auth = { authorization: `Bearer ${CONTROL_TOKEN}` }
    const page = await fetch(`${base}/qa-lab`, { headers: auth })
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('LoopClaw QA Lab')
    const listed = (await (await fetch(`${base}/qa-lab/api/scenarios`, { headers: auth })).json()) as { scenarios: { id: string }[] }
    expect(listed.scenarios.map((scenario) => scenario.id)).toEqual(['answers', 'wrong-answer'])
  })

  it('reports the synthetic platform through the admin RPC when it is on', async () => {
    const { base } = await start({ LOOPCLAW_ADMIN_RPC: 'on' })
    const answer = await fetch(`${base}/api/v1/admin/rpc`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CONTROL_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'q', method: 'channels.status', params: { channel: 'synthetic' } }),
    })
    expect(answer.status).toBe(200)
    expect(await answer.json()).toMatchObject({ id: 'q', ok: true, payload: { channels: [{ platform: 'synthetic', state: 'started' }] } })
    expect((await fetch(`${base}/api/v1/admin/rpc`, { method: 'POST', body: '{}' })).status).toBe(401)
  })

  it('leaves the admin RPC and the QA routes unserved when they are off', async () => {
    const { base } = await start({ LOOPCLAW_SYNTHETIC_CHANNEL: 'off', LOOPCLAW_QA_SCENARIOS: '' })
    const auth = { authorization: `Bearer ${CONTROL_TOKEN}` }
    expect((await fetch(`${base}/qa-lab`, { headers: auth })).status).toBe(404)
    expect((await fetch(`${base}/api/v1/admin/rpc`, { method: 'POST', headers: auth, body: '{"method":"health"}' })).status).toBe(404)
  })
})

describe('readQaJudge', () => {
  it('scores the whole chat with the model LOOPCLAW_QA_JUDGE_MODEL names, on the key of its provider', async () => {
    const given: unknown[] = []
    const scorer: ConversationScorer = (options) => ({
      name: 'fake',
      score: (output, _expected, context) => {
        given.push({ options, output, conversation: context?.conversation })
        return { score: 0.2, reason: 'message 4 contradicts message 2' }
      },
    })
    const judge = readQaJudge({ LOOPCLAW_QA_JUDGE_MODEL: 'openrouter/openai/gpt-5-mini', OPENROUTER_API_KEY: 'k' }, scorer)
    const conversation = [
      { role: 'user', text: 'Where do you live?', senderId: 'u1' },
      { role: 'assistant', text: 'In Lisbon.' },
      { role: 'user', text: 'Which city again?', senderId: 'u1' },
      { role: 'assistant', text: 'Porto.' },
    ] as const
    expect(await judge!({ criteria: 'never contradicts itself', conversation })).toEqual({
      score: 0.2,
      reason: 'message 4 contradicts message 2',
    })
    expect(given).toEqual([
      {
        options: { criteria: 'never contradicts itself', model: { id: 'openrouter/openai/gpt-5-mini' }, apiKey: 'k' },
        output: 'Porto.',
        conversation: conversation.map(({ role, text }) => ({ role, text })),
      },
    ])
  })

  it('is off when unset, and refuses a model whose key is missing by naming the variable', () => {
    expect(readQaJudge({})).toBeUndefined()
    expect(() => readQaJudge({ LOOPCLAW_QA_JUDGE_MODEL: 'anthropic/claude-haiku-5-5' })).toThrow(/^LOOPCLAW_QA_JUDGE_MODEL: /)
  })

  it('makes loopclaw qa run refuse a judge step with exit 2 when no judge is set', async () => {
    const { port } = await start()
    const cli = harness()
    const file = join(cli.io.cwd, 'judged.qa.json')
    writeFileSync(file, JSON.stringify({ version: 1, scenarios: [{ id: 'kind', steps: [{ send: 'hello' }, { judge: { criteria: 'is polite' } }] }] }))
    Object.assign(cli.io.env, { LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(port) })
    expect(await runCli(['qa', 'run', file], cli.io)).toBe(2)
  })
})

describe('readQaSettings', () => {
  it('refuses another value, the channel without a control token, and a scenario file without the channel', () => {
    expect(readQaSettings({}, '/w')).toBeUndefined()
    expect(readQaSettings({ LOOPCLAW_SYNTHETIC_CHANNEL: 'on', LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_QA_SCENARIOS: 'qa.json' }, '/w')).toEqual({
      scenariosFile: '/w/qa.json',
      accounts: [],
    })
    expect(() => readQaSettings({ LOOPCLAW_SYNTHETIC_CHANNEL: 'yes' }, '/w')).toThrow(LoopClawConfigError)
    expect(() => readQaSettings({ LOOPCLAW_SYNTHETIC_CHANNEL: 'on' }, '/w')).toThrow(/needs LOOPCLAW_CONTROL_TOKEN/)
    expect(() => readQaSettings({ LOOPCLAW_QA_SCENARIOS: 'qa.json' }, '/w')).toThrow(/needs LOOPCLAW_SYNTHETIC_CHANNEL=on/)
  })

  it('reads a labelled synthetic account per LOOPCLAW_SYNTHETIC_CHANNEL__<ACCOUNT>=on, and refuses one without the default channel', () => {
    const on = { LOOPCLAW_SYNTHETIC_CHANNEL: 'on', LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN }
    expect(readQaSettings({ ...on, LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS: 'on', LOOPCLAW_SYNTHETIC_CHANNEL__IDLE: 'off' }, '/w')?.accounts).toEqual(['alerts'])
    expect(() => readQaSettings({ ...on, LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS: 'yes' }, '/w')).toThrow(/LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS must be "on" or "off"/)
    expect(() => readQaSettings({ LOOPCLAW_SYNTHETIC_CHANNEL__ALERTS: 'on' }, '/w')).toThrow(/needs LOOPCLAW_SYNTHETIC_CHANNEL=on/)
  })

  it('checks a scenario file offline with loopclaw qa validate', async () => {
    const cli = harness()
    const file = scenarioFile(cli.io.cwd)
    expect(await runCli(['qa', 'validate', file], cli.io)).toBe(0)
    expect(cli.stdout()).toContain('2 scenario(s)')
    writeFileSync(file, '{"version":1,"scenarios":[{"id":"x","steps":[]}]}')
    expect(await runCli(['qa', 'validate', file], cli.io)).not.toBe(0)
    expect(cli.stderr()).toMatch(/scenarios\[0\]\.steps/)
  })
})
