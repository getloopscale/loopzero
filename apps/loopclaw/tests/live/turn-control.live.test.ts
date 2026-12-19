import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { NEW_CONVERSATION_REPLY, STOPPED_REPLY } from '../../src/channels/reply-handler.js'
import { killInstance, type StartedInstance, startInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { skipKeyCheck } from './support/live-model.js'

/**
 * `/stop` mid-turn against a real model, on the two chat surfaces that share the sessions' turn
 * control (`loopzero-agents/commands`): the synthetic channel (OC-161) and the WebChat, in one
 * LoopClaw process started from source. A long turn is stopped while it streams; it ends with no
 * error reply, and the next message of the same chat is answered.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and OPENROUTER_API_KEY.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const KEY_SKIP = skipKeyCheck('turn-control.live.test.ts', 'a profiled instance keeps its own LOOPZERO_AUTH_HOME, and this check hands it OPENROUTER_API_KEY', process.env, ['OPENROUTER_API_KEY'])
const APP = fileURLToPath(new URL('../..', import.meta.url))
const TSX_LOADER = import.meta.resolve('tsx')
const WEBCHAT_TOKEN = `live-turn-control-${randomBytes(16).toString('hex')}`
const LONG_PROMPT = 'Write a story of at least 4000 words about a lighthouse keeper and a storm, in twenty numbered chapters. End it with the line THE END.'
/** The line a failed channel turn answers with (`reply-handler.ts`); a stopped turn must never send it. */
const ERROR_REPLY = 'Something went wrong on my side and I could not finish that.'

interface Entry {
  readonly seq: number
  readonly kind: string
  readonly chatId: string
  readonly text?: string
}

let instance: StartedInstance | undefined
let root = ''

const base = (): string => `http://127.0.0.1:${String(instance!.port)}`

async function synthetic(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${base()}/synthetic${path}`, {
    ...init,
    headers: { authorization: `Bearer ${instance!.token}`, 'content-type': 'application/json', ...init?.headers },
  })
  if (!response.ok) throw new Error(`/synthetic${path} answered ${String(response.status)}: ${await response.text()}`)
  return response
}

async function inbound(chatId: string, text: string): Promise<number> {
  const response = await synthetic('/inbound', { method: 'POST', body: JSON.stringify({ chatId, senderId: 'live-sender', text }) })
  return ((await response.json()) as { seq: number }).seq
}

/** The bot's messages in `chatId` after `after`, waiting until `done` holds for them or the deadline passes. */
async function sentUntil(chatId: string, after: number, done: (texts: readonly string[]) => boolean, deadlineMs: number): Promise<string[]> {
  const deadline = Date.now() + deadlineMs
  for (;;) {
    const page = (await (await synthetic(`/transcript?after=${String(after)}&chatId=${chatId}`)).json()) as { entries: Entry[] }
    const texts = page.entries.filter((entry) => entry.kind === 'sent').map((entry) => entry.text ?? '')
    if (done(texts) || Date.now() > deadline) return texts
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** One WebChat post: the response, whose body streams the turn's events as server-sent events. */
function webchat(chatId: string, message: string): Promise<Response> {
  return fetch(`${base()}/webchat/chat`, {
    method: 'POST',
    headers: { authorization: `Bearer ${WEBCHAT_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message, id: chatId }),
  })
}

interface StreamPart {
  readonly type?: string
  readonly delta?: string
}

function partsOf(body: string): StreamPart[] {
  return body
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice('data: '.length)) as StreamPart)
}

const textOf = (parts: readonly StreamPart[]): string =>
  parts.flatMap((part) => (part.type === 'text-delta' && typeof part.delta === 'string' ? [part.delta] : [])).join('')

describe.skipIf(!LIVE || KEY_SKIP)('/stop mid-turn against a real model, on a channel and on the WebChat', () => {
  beforeAll(async () => {
    if (!process.env.LOOPCLAW_MODEL || !process.env.OPENROUTER_API_KEY) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and OPENROUTER_API_KEY')
    root = mkdtempSync(join(tmpdir(), 'loopclaw-turn-control-live-'))
    instance = await startInstance({
      profile: 'turns',
      home: root,
      cwd: root,
      argv: ['--import', TSX_LOADER, join(APP, 'src', 'main.ts')],
      env: {
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        XDG_CONFIG_HOME: join(root, 'config'),
        // A synthetic sender cannot be an owner; open direct messages let it reach the agent.
        LOOPCLAW_OWNERS: 'telegram:1',
        LOOPCLAW_DM_POLICY: 'open',
        LOOPCLAW_SYNTHETIC_CHANNEL: 'on',
        LOOPCLAW_WEBCHAT_TOKEN: WEBCHAT_TOKEN,
      },
    })
    try {
      await waitForStartLine(instance, 'turns', 120_000)
      await waitForListener(instance.child, instance.port, 'turns', 60_000)
    } catch (error) {
      throw new Error(`${(error as Error).message}\n${instance.output()}`, { cause: error })
    }
  }, 200_000)

  afterAll(async () => {
    if (instance !== undefined) await killInstance(instance.child)
    if (root !== '') rmSync(root, { recursive: true, force: true })
  }, 20_000)

  it('stops a long synthetic-channel turn with no error reply, then answers the next message', { timeout: 240_000 }, async () => {
    const chat = `stop-${randomBytes(4).toString('hex')}`
    const start = await inbound(chat, LONG_PROMPT)
    // The turn has reached the model once its typing indicator shows.
    const deadline = Date.now() + 60_000
    for (;;) {
      const page = (await (await synthetic(`/transcript?after=${String(start)}&chatId=${chat}`)).json()) as { entries: Entry[] }
      if (page.entries.some((entry) => entry.kind === 'typing')) break
      if (Date.now() > deadline) throw new Error(`the turn never started: ${JSON.stringify(page.entries)}\n${instance!.output()}`)
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    const stopAt = await inbound(chat, '/stop')
    const afterStop = await sentUntil(chat, start, (texts) => texts.includes(STOPPED_REPLY), 60_000)
    expect(afterStop, JSON.stringify(afterStop)).toContain(STOPPED_REPLY)
    // Give a late error reply time to show, then check none came and the list was not answered.
    const settled = await sentUntil(chat, stopAt, () => false, 5_000)
    expect(settled.filter((text) => text.includes(ERROR_REPLY))).toEqual([])
    expect(settled.filter((text) => text.includes('THE END'))).toEqual([])

    const nextAt = await inbound(chat, 'Forget the story. Reply with the single word: pong')
    const next = await sentUntil(chat, nextAt, (texts) => texts.some((text) => /pong/i.test(text)), 90_000)
    expect(next.some((text) => /pong/i.test(text)), `${JSON.stringify(next)}\n${instance!.output()}`).toBe(true)
    expect(next.filter((text) => text.includes(ERROR_REPLY))).toEqual([])

    // `/new` answers on the same control, with no model turn.
    const newAt = await inbound(chat, '/new')
    expect(await sentUntil(chat, newAt, (texts) => texts.length > 0, 30_000)).toEqual([NEW_CONVERSATION_REPLY])
  })

  it('stops a long WebChat turn with no error event, then answers the next message', { timeout: 240_000 }, async () => {
    const chat = `stop-${randomBytes(4).toString('hex')}`
    const long = await webchat(chat, LONG_PROMPT)
    expect(long.status, instance!.output()).toBe(200)
    // Read until the answer streams, then stop it while the body is still open.
    const reader = long.body!.getReader()
    const decoder = new TextDecoder()
    let body = ''
    const deadline = Date.now() + 60_000
    while (textOf(partsOf(body)).length < 40) {
      if (Date.now() > deadline) throw new Error(`the turn never streamed: ${body}\n${instance!.output()}`)
      const { done, value } = await reader.read()
      if (done) throw new Error(`the turn ended before /stop: ${body}`)
      body += decoder.decode(value, { stream: true })
    }
    const stop = await webchat(chat, '/stop')
    expect(textOf(partsOf(await stop.text()))).toBe(STOPPED_REPLY)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      body += decoder.decode(value, { stream: true })
    }
    const parts = partsOf(body)
    expect(parts.filter((part) => part.type === 'error'), body).toEqual([])
    expect(textOf(parts)).not.toContain('THE END')

    const next = await webchat(chat, 'Forget the story. Reply with the single word: pong')
    const nextParts = partsOf(await next.text())
    expect(nextParts.filter((part) => part.type === 'error')).toEqual([])
    expect(textOf(nextParts)).toMatch(/pong/i)
  })
})
