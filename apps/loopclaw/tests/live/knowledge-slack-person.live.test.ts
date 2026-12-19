import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createKnowledgeStore, type KnowledgeFact } from 'loopzero-agents/tools'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { knowledgeFile } from '../../src/tools/knowledge-settings.js'
import { liveModelCredentials, liveModelEnv } from './support/live-model.js'

/**
 * OC-121's Slack feed on the real Slack, with a person posting in a channel the bot is in. Before
 * the instance starts, the person posts one message; LoopClaw must read it from the channel's history
 * on start. Once it runs, the person posts a second; LoopClaw must take it from the live event. Each
 * message states a fact, and a case passes when the knowledge store on disk holds a fact sourced as
 * that Slack message (`source.messageId` is the message's `ts`, read back from Slack's Web API).
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_SLACK_PERSON=1, LOOPCLAW_SLACK_BOT_TOKEN,
 * LOOPCLAW_SLACK_APP_TOKEN, OPENROUTER_API_KEY, LOOPCLAW_LIVE_SLACK_OWNER (the person's Slack user
 * id) and LOOPCLAW_LIVE_SLACK_CHANNEL, a public channel the bot is a member of. The bot token needs
 * `channels:history`. Nothing else may hold the app's Socket Mode connection while it runs.
 * `LOOPCLAW_LIVE_SLACK_LOG` names a file that gets the instance's whole output, for a failure.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_SLACK_PERSON === '1'
const BOT_TOKEN = (process.env.LOOPCLAW_SLACK_BOT_TOKEN ?? '').trim()
const APP_TOKEN = (process.env.LOOPCLAW_SLACK_APP_TOKEN ?? '').trim()
const OWNER = (process.env.LOOPCLAW_LIVE_SLACK_OWNER ?? '').trim()
const CHANNEL = (process.env.LOOPCLAW_LIVE_SLACK_CHANNEL ?? '').trim()
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/openai/gpt-5-mini').trim()
/** The credential of MODEL: OPENROUTER_API_KEY, or LOOPZERO_AUTH_HOME on an `openai-chatgpt/` model. */
const MODEL_ENV = { ...process.env, LOOPCLAW_MODEL: MODEL }
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_SLACK_LOG
const PERSON_TIMEOUT_MS = 10 * 60_000
const RECORD_TIMEOUT_MS = 180_000

interface SlackMessage {
  readonly ts: string
  readonly text?: string
  readonly user?: string
}

const code = (): string => `QX-${randomBytes(3).toString('hex').toUpperCase()}`

/** A made-up capitalized word, so each run names a person and a company no record has met. */
const word = (): string =>
  [...randomBytes(4)]
    .map((byte, i) => (i % 2 === 0 ? 'bcdfghklmnprstvz' : 'aeiouy')[byte % (i % 2 === 0 ? 16 : 6)])
    .join('')
    .replace(/^./, (first) => first.toUpperCase())

/**
 * A message that states one fact about a person and a company both made up for the run. A suffix
 * on a known name is not enough: the scribe takes "Teodora Quillan-1a2b" for the stored "Teodora
 * Quillan" and skips the new fact as a duplicate.
 */
const factMessage = (): string =>
  `FYI: ${word()} ${word()} joined ${word()} Logistics as head of procurement, and the badge code is ${code()}.`

async function slack<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${BOT_TOKEN}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  })
  const answer = (await response.json()) as { ok: boolean; error?: string } & T
  if (!answer.ok) throw new Error(`${method}: ${answer.error ?? `HTTP ${response.status}`}`)
  return answer
}

describe.skipIf(
  !LIVE ||
    BOT_TOKEN === '' ||
    APP_TOKEN === '' ||
    OWNER === '' ||
    CHANNEL === '' ||
    liveModelCredentials(MODEL_ENV) === undefined,
)('the knowledge store fed from a real Slack channel, with a person posting in it', () => {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-knowledge-slack-'))
  const workspace = mkdtempSync(join(root, 'ws-'))
  let child: ChildProcess | undefined
  let output = ''
  let historyPost: SlackMessage | undefined

  async function until<T>(
    find: () => Promise<T | undefined> | T | undefined,
    timeoutMs: number,
    what: string,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const found = await find()
      if (found !== undefined) return found
      if (Date.now() > deadline)
        throw new Error(`timed out waiting for ${what}\n${output.slice(-2000)}`)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }

  /** Asks the person to post `text` in the channel and waits for it there, from the owner. */
  async function personPosts(text: string): Promise<SlackMessage> {
    const after = (Date.now() / 1000 - 5).toFixed(6)
    process.stderr.write(`\n>>> post this in the Slack channel ${CHANNEL}: ${text}\n`)
    return until(
      async () =>
        (
          await slack<{ messages: SlackMessage[] }>('conversations.history', {
            channel: CHANNEL,
            oldest: after,
            limit: 50,
          })
        ).messages.find((message) => message.user === OWNER && (message.text ?? '').includes(text)),
      PERSON_TIMEOUT_MS,
      `the person's post "${text}"`,
    )
  }

  /** The store's facts sourced as the Slack message `ts`, as they are on disk now. */
  function factsFrom(ts: string): KnowledgeFact[] {
    const state = createKnowledgeStore(knowledgeFile(workspace)).snapshot()
    return [...state.facts.values()].filter(
      (fact) =>
        fact.source.kind === 'chat' &&
        fact.source.platform === 'slack' &&
        fact.source.channelId === CHANNEL &&
        fact.source.messageId === ts,
    )
  }

  async function recorded(ts: string): Promise<KnowledgeFact[]> {
    return until(
      () => {
        const facts = factsFrom(ts)
        return facts.length > 0 ? facts : undefined
      },
      RECORD_TIMEOUT_MS,
      `a fact sourced as Slack message ${ts}`,
    )
  }

  beforeAll(async () => {
    historyPost = await personPosts(factMessage())
    const port = 20000 + Math.floor(Math.random() * 20000)
    child = spawn(
      process.execPath,
      ['--import', join(APP, 'node_modules/tsx/dist/loader.mjs'), join(APP, 'src/main.ts')],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: join(root, 'home'),
          XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
          LOOPCLAW_MODEL: MODEL,
          ...liveModelEnv(MODEL_ENV),
          LOOPCLAW_PORT: String(port),
          LOOPCLAW_OWNERS: `slack:${OWNER}`,
          LOOPCLAW_WORKSPACE: workspace,
          LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
          LOOPCLAW_SLACK_BOT_TOKEN: BOT_TOKEN,
          LOOPCLAW_SLACK_APP_TOKEN: APP_TOKEN,
          LOOPCLAW_KNOWLEDGE: 'on',
          LOOPCLAW_KNOWLEDGE_SLACK: 'on',
          LOOPCLAW_KNOWLEDGE_SLACK_CHANNELS: CHANNEL,
          // One message closes a window, so the live case does not wait out the idle timer.
          LOOPCLAW_KNOWLEDGE_SLACK_WINDOW_MESSAGES: '1',
          LOOPCLAW_KNOWLEDGE_SLACK_HISTORY: '20',
          LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    const keep = (chunk: Buffer): void => {
      output += chunk.toString()
      if (LOG !== undefined) appendFileSync(LOG, chunk)
    }
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    await until(
      () => (output.includes('control plane listening') ? true : undefined),
      60_000,
      'the instance to start',
    )
  }, PERSON_TIMEOUT_MS + 120_000)

  afterAll(async () => {
    child?.kill('SIGTERM')
    await new Promise((resolve) => setTimeout(resolve, 2000))
    child?.kill('SIGKILL')
    rmSync(root, { recursive: true, force: true })
  })

  it(
    "records a fact from a message posted before the instance started, read from the channel's history",
    { timeout: RECORD_TIMEOUT_MS + 10_000 },
    async () => {
      const facts = await recorded(historyPost!.ts)

      expect(facts[0]!.source).toMatchObject({ kind: 'chat', platform: 'slack', author: OWNER })
    },
  )

  it(
    'records a fact from a message posted while the instance runs',
    { timeout: PERSON_TIMEOUT_MS + RECORD_TIMEOUT_MS },
    async () => {
      const post = await personPosts(factMessage())

      const facts = await recorded(post.ts)

      expect(facts[0]!.source).toMatchObject({ kind: 'chat', platform: 'slack', author: OWNER })
    },
  )
})
