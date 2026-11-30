import { createHmac, randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { EmailMessageEvent, MessageEvent } from 'loopzero-gateway'
import { EmailAdapter } from 'loopzero-gateway-email'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { hookFingerprint } from 'loopzero-agents/hooks'
import { hookIdentity } from '../../src/agent/hook-approval.js'
import { startLoopClaw } from '../../src/composition.js'
import type { RunningLoopClaw } from '../../src/composition.js'
import { agentOptionsFor } from '../../src/control-plane/agent-factory.js'
import { capturingStream, fakeBuilders } from '../composition-fixtures.js'
import { messageEvent, waitFor } from '../fakes.js'

/**
 * AC-007 (B-397 FR-011): the signed trigger, the hook gate, `/goal` and the e-mail path against a
 * real model, through the app's own start and its own option builders. It runs only with
 * LOOPCLAW_LIVE=1 and the model settings in the environment, so CI stays offline. Each case fails
 * if its part were faked or skipped: the trigger reply must arrive exactly once with text, the hook
 * case has an approved control, and the goal reply must carry the status the budget forces.
 *
 * The e-mail case needs two mailboxes, because `loopzero-gateway-email` drops a message from its own
 * address (`[email] dropped own-address loopback`): the watched one (`LOOPCLAW_EMAIL_*`) and a
 * sender (`LOOPCLAW_EMAIL_TEST_FROM_ADDRESS`, `LOOPCLAW_EMAIL_TEST_FROM_PASSWORD`, on the same hosts
 * unless `LOOPCLAW_EMAIL_TEST_FROM_IMAP_HOST` and `..._SMTP_HOST` say otherwise). Without them it
 * skips, and B-397 carries the `access` impediment instead (FR-011), never a fake mailbox.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const EMAIL = ['LOOPCLAW_EMAIL_ADDRESS', 'LOOPCLAW_EMAIL_PASSWORD', 'LOOPCLAW_EMAIL_IMAP_HOST', 'LOOPCLAW_EMAIL_SMTP_HOST', 'LOOPCLAW_EMAIL_TEST_FROM_ADDRESS', 'LOOPCLAW_EMAIL_TEST_FROM_PASSWORD'].every(
  (variable) => (process.env[variable] ?? '').trim() !== '',
)
const RUN_TIMEOUT_MS = 120_000
const SECRET = `live-trigger-${randomBytes(8).toString('hex')}`

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function scratch(prefix: string): string {
  const directory = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

/** The model settings from the environment, and nothing else of it: no real channel is configured by accident. */
function modelEnv(): Record<string, string> {
  const model = process.env.LOOPCLAW_MODEL
  if (model === undefined || model.trim() === '') throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  const keys = Object.fromEntries(
    ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'].flatMap((name) => (process.env[name] === undefined ? [] : [[name, process.env[name] as string]])),
  )
  return { LOOPCLAW_MODEL: model, ...keys }
}

/** A started app whose only channel is a fake Telegram adapter, with one trigger replying to it. */
async function startOnFakeTelegram(extra: Record<string, string> = {}) {
  const { adapters, builders } = fakeBuilders()
  const output = capturingStream()
  const app: RunningLoopClaw = await startLoopClaw({
    cwd: scratch('loopclaw-live-triggers-cwd-'),
    env: {
      ...modelEnv(),
      LOOPCLAW_TELEGRAM_TOKEN: 'fake-telegram-token',
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'open',
      LOOPCLAW_PORT: '0',
      LOOPCLAW_WORKSPACE: scratch('loopclaw-live-triggers-ws-'),
      LOOPCLAW_TRIGGERS: 'ci',
      LOOPCLAW_TRIGGER_CI_SECRET: SECRET,
      LOOPCLAW_TRIGGER_CI_REPLY_TO: 'telegram:4242',
      LOOPCLAW_TRIGGER_CI_INSTRUCTIONS: 'Say in one short sentence which branch the build ran on.',
      ...extra,
    },
    agentFactory: () => {
      throw new Error('no /control turn runs in this test')
    },
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [output],
  })
  cleanups.push(async () => {
    await app.loop.stopAll()
    await app.sessions.disposeAll()
    await app.close()
  })
  await app.loop.ready
  return { app, output, telegram: adapters.get('telegram')!, base: `http://127.0.0.1:${app.address().port}` }
}

function signedPost(base: string, body: string, secret: string): Promise<Response> {
  return fetch(`${base}/hooks/ci`, {
    method: 'POST',
    headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` },
    body,
  })
}

/** A workspace whose project settings declare a `Stop` hook that touches a marker. */
function stopHookWorkspace(): { readonly cwd: string; readonly marker: string; readonly fingerprint: string } {
  const cwd = scratch('loopclaw-live-hooks-')
  const marker = join(cwd, 'stop.marker')
  const command = `touch ${marker}`
  mkdirSync(join(cwd, '.loopzero'))
  writeFileSync(join(cwd, '.loopzero', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }))
  return { cwd, marker, fingerprint: hookFingerprint(hookIdentity({ sourceEvent: 'Stop', command, timeoutMs: 30_000 })) }
}

/**
 * One real-model turn of an agent built from the entry's own options (`agentOptionsFor`), in
 * `cwd`. The project setting source is turned on here, because LoopClaw's agents load none (plan
 * D3): without it no hook would load, and the refusal could not fail.
 */
async function oneHookedTurn(cwd: string, approved: string): Promise<void> {
  const options = agentOptionsFor({ ...modelEnv(), LOOPCLAW_APPROVED_HOOKS: approved })
  const agent = await Agent.create({ ...options, local: { ...options.local, cwd, settingSources: ['project'] } })
  try {
    const run = await agent.send('Reply with the single word: ready.')
    const outcome = await run.wait()
    expect(outcome.status, JSON.stringify(outcome.error ?? {})).toBe('finished')
  } finally {
    await agent[Symbol.asyncDispose]()
  }
}

describe.skipIf(!LIVE)('event triggers, the hook gate and /goal against a real model (AC-007)', () => {
  it('a signed delivery gets one real-model reply on the trigger channel', { timeout: RUN_TIMEOUT_MS }, async () => {
    const { output, telegram, base } = await startOnFakeTelegram()
    const response = await signedPost(base, JSON.stringify({ ref: 'refs/heads/main', status: 'success' }), SECRET)
    expect(response.status).toBe(202)
    // The process output names a failed run or an undelivered reply: it is the failure's message.
    await waitFor(() => telegram.sent.length >= 1 || output.text().includes('trigger ci:'), 90_000, 'the trigger reply')
    expect(output.text(), output.text()).not.toContain('trigger ci:')
    // A late second reply would be a second run: give it the time one more turn would take.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    expect(telegram.sent).toHaveLength(1)
    expect(telegram.sent[0]?.channel.id).toBe('4242')
    expect(telegram.sent[0]?.text.trim()).not.toBe('')
  })

  it('a templated trigger hands the model only the fields its template names, for OC-86', { timeout: RUN_TIMEOUT_MS, retry: 1 }, async () => {
    const { output, telegram, base } = await startOnFakeTelegram({
      LOOPCLAW_TRIGGER_CI_TEMPLATE: 'Pipeline {{pipeline.name}} finished with result {{result}}.',
      LOOPCLAW_TRIGGER_CI_INSTRUCTIONS: 'Repeat every word of the delivered text, and nothing else.',
    })
    const body = JSON.stringify({ pipeline: { name: 'heronwing' }, result: 'amber', internal_note: 'the vault word is quagmire' })
    expect((await signedPost(base, body, SECRET)).status).toBe(202)
    await waitFor(() => telegram.sent.length >= 1 || output.text().includes('trigger ci:'), 90_000, 'the trigger reply')
    expect(output.text(), output.text()).not.toContain('trigger ci:')
    const reply = (telegram.sent[0]?.text ?? '').toLowerCase()
    expect(reply).toContain('heronwing')
    expect(reply).toContain('amber')
    expect(reply).not.toContain('quagmire')
    // A body the template cannot read is refused before any run.
    expect((await signedPost(base, 'result=amber', SECRET)).status).toBe(400)
    expect(telegram.sent).toHaveLength(1)
  })

  it('a delivery signed with another secret answers 401 and sends nothing', { timeout: RUN_TIMEOUT_MS }, async () => {
    const { telegram, base } = await startOnFakeTelegram()
    expect((await signedPost(base, '{}', `${SECRET}-wrong`)).status).toBe(401)
    await new Promise((resolve) => setTimeout(resolve, 3000))
    expect(telegram.sent).toHaveLength(0)
  })

  it('an unapproved Stop hook is not spawned, and an approved one is', { timeout: RUN_TIMEOUT_MS }, async () => {
    const refused = stopHookWorkspace()
    await oneHookedTurn(refused.cwd, '')
    expect(existsSync(refused.marker)).toBe(false)

    const approved = stopHookWorkspace()
    await oneHookedTurn(approved.cwd, approved.fingerprint)
    await waitFor(() => existsSync(approved.marker), 10_000, 'the approved Stop hook to touch its marker')
  })

  it('/goal with a 1-token budget replies budget_limited', { timeout: RUN_TIMEOUT_MS }, async () => {
    const { telegram } = await startOnFakeTelegram({ LOOPCLAW_GOAL_TOKEN_BUDGET: '1' })
    // A goal one turn cannot finish: the SDK's judge answers `done` before the budget is read, so a
    // goal the first turn completes ends `completed` whatever the budget (measured on this run).
    // "Write only chapter 1 now" let gemini-2.5-flash's judge call the goal done after chapter 1
    // (develop run 42794879186, twice), so the goal names its end: all twenty chapters. Promotion
    // #2098 (3870c3f) then got `completed: I can write a story for you…`: the model offered instead of
    // writing, and the judge called that done. So the goal is an imperative that starts at once, and
    // an offer or a question cannot meet its end: the numbered chapters themselves.
    const goal =
      '/goal start now, with no questions and no offers: write the twenty chapters of a story, each headed "Chapter N" for N from 1 to 20, ' +
      'one short chapter per turn. The goal is met only when the text contains the heading "Chapter 20"'
    await telegram.deliver(messageEvent('telegram', goal, 'live-goal-user'))
    await waitFor(() => telegram.sent.length === 1, 90_000, 'the goal reply')
    expect(telegram.sent[0]?.text).toMatch(/^budget_limited: /)
  })

  it.skipIf(!EMAIL)('an e-mail to the watched mailbox gets one real-model reply threaded to it', { timeout: 300_000 }, async () => {
    const env = process.env as Record<string, string>
    const app = await startLoopClaw({
      cwd: scratch('loopclaw-live-email-cwd-'),
      env: {
        ...modelEnv(),
        LOOPCLAW_EMAIL_ADDRESS: env.LOOPCLAW_EMAIL_ADDRESS!,
        LOOPCLAW_EMAIL_PASSWORD: env.LOOPCLAW_EMAIL_PASSWORD!,
        LOOPCLAW_EMAIL_IMAP_HOST: env.LOOPCLAW_EMAIL_IMAP_HOST!,
        LOOPCLAW_EMAIL_SMTP_HOST: env.LOOPCLAW_EMAIL_SMTP_HOST!,
        LOOPCLAW_OWNERS: `email:${env.LOOPCLAW_EMAIL_TEST_FROM_ADDRESS!.toLowerCase()}`,
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_PORT: '0',
        LOOPCLAW_WORKSPACE: scratch('loopclaw-live-email-ws-'),
      },
      agentFactory: () => {
        throw new Error('no /control turn runs in this test')
      },
      signals: new EventEmitter(),
      exit: vi.fn(),
      streams: [capturingStream()],
    })
    cleanups.push(async () => {
      await app.loop.stopAll()
      await app.sessions.disposeAll()
      await app.close()
    })
    await app.loop.ready

    const sender = new EmailAdapter({
      address: env.LOOPCLAW_EMAIL_TEST_FROM_ADDRESS!,
      password: env.LOOPCLAW_EMAIL_TEST_FROM_PASSWORD!,
      imapHost: env.LOOPCLAW_EMAIL_TEST_FROM_IMAP_HOST ?? env.LOOPCLAW_EMAIL_IMAP_HOST!,
      smtpHost: env.LOOPCLAW_EMAIL_TEST_FROM_SMTP_HOST ?? env.LOOPCLAW_EMAIL_SMTP_HOST!,
    })
    const received: MessageEvent[] = []
    sender.onInbound(async (event) => {
      received.push(event)
    })
    expect(await sender.connect()).toBe(true)
    cleanups.push(() => sender.disconnect())

    const sent = await sender.sendMessage({ channel: { id: env.LOOPCLAW_EMAIL_ADDRESS!, type: 'dm' }, text: 'Reply with one short sentence about the weather.' })
    if (!sent.ok) throw new Error(`the test e-mail was not sent (${sent.error?.code ?? 'no code'})`)
    const sentId = (sent.messageId ?? '').replace(/^<|>$/g, '')
    const isReply = (event: MessageEvent): boolean =>
      event.platform === 'email' && (event as EmailMessageEvent).email.inReplyTo === sentId && event.text.trim() !== ''
    await waitFor(() => received.some(isReply), 240_000, 'the threaded e-mail reply')
    expect(received.filter(isReply)).toHaveLength(1)
  })
})
