import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { liveModelCredentials, liveModelEnv } from './support/live-model.js'

/**
 * OC-3 on the real Slack, with a person on the other side. The LoopClaw entry runs as a process of
 * its own on the bot and app tokens (Socket Mode), the person is made the owner, and each case
 * prints what the person must send to the bot in a direct message. What happened is read back from
 * Slack's Web API with the bot token, not from LoopClaw: the person's message, then the bot's answer
 * after it in that conversation.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_SLACK_PERSON=1, LOOPCLAW_SLACK_BOT_TOKEN,
 * LOOPCLAW_SLACK_APP_TOKEN, OPENROUTER_API_KEY and LOOPCLAW_LIVE_SLACK_OWNER, the Slack user id of
 * the person, who must be in the bot's workspace. The bot token needs `im:write` and `im:history`.
 * Nothing else may hold the app's Socket Mode connection while it runs.
 * `LOOPCLAW_LIVE_SLACK_LOG` names a file that gets the instance's whole output, for a failure.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_SLACK_PERSON === '1'
const BOT_TOKEN = (process.env.LOOPCLAW_SLACK_BOT_TOKEN ?? '').trim()
const APP_TOKEN = (process.env.LOOPCLAW_SLACK_APP_TOKEN ?? '').trim()
const OWNER = (process.env.LOOPCLAW_LIVE_SLACK_OWNER ?? '').trim()
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/openai/gpt-5-mini').trim()
/** The credential of MODEL: OPENROUTER_API_KEY, or LOOPZERO_AUTH_HOME on an `openai-chatgpt/` model. */
const MODEL_ENV = { ...process.env, LOOPCLAW_MODEL: MODEL }
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_SLACK_LOG
/** How long a case waits for the person to send the message it asked for. */
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 120_000

interface SlackMessage {
  readonly ts: string
  readonly text?: string
  readonly user?: string
  readonly bot_id?: string
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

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

describe.skipIf(!LIVE || BOT_TOKEN === '' || APP_TOKEN === '' || OWNER === '' || liveModelCredentials(MODEL_ENV) === undefined)(
  'LoopClaw on the real Slack, with a person in a direct message',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-slack-person-'))
    let child: ChildProcess | undefined
    let output = ''
    let botUser = ''
    let dmChannel = ''

    async function until<T>(
      find: () => Promise<T | undefined>,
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

    /** The direct message's messages newer than `after`, oldest first. */
    async function messagesAfter(after: string): Promise<SlackMessage[]> {
      const page = await slack<{ messages: SlackMessage[] }>('conversations.history', {
        channel: dmChannel,
        oldest: after,
        limit: 50,
      })
      return [...page.messages].sort((a, b) => Number(a.ts) - Number(b.ts))
    }

    /** Asks the person to send `text` and waits for it to land in the direct message, from the owner. */
    async function personSends(text: string, after: string): Promise<SlackMessage> {
      process.stderr.write(`\n>>> send the bot this direct message on Slack: ${text}\n`)
      return until(
        async () =>
          (await messagesAfter(after)).find(
            (message) => message.user === OWNER && (message.text ?? '').includes(text),
          ),
        PERSON_TIMEOUT_MS,
        `the person's message "${text}"`,
      )
    }

    const fromBot = (message: SlackMessage): boolean =>
      message.user === botUser || message.bot_id !== undefined

    beforeAll(async () => {
      botUser = (await slack<{ user_id: string }>('auth.test', {})).user_id
      dmChannel = (await slack<{ channel: { id: string } }>('conversations.open', { users: OWNER }))
        .channel.id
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
            LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
            LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
            LOOPCLAW_SLACK_BOT_TOKEN: BOT_TOKEN,
            LOOPCLAW_SLACK_APP_TOKEN: APP_TOKEN,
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
        async () => (output.includes('control plane listening') ? true : undefined),
        60_000,
        'the instance to start',
      )
      // The Socket Mode connection opens after the control plane; give it time before asking.
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }, 120_000)

    afterAll(async () => {
      child?.kill('SIGTERM')
      await new Promise((resolve) => setTimeout(resolve, 2000))
      child?.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    })

    const now = (): string => (Date.now() / 1000).toFixed(6)

    it(
      'answers the owner who messages the bot directly',
      { timeout: PERSON_TIMEOUT_MS + REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        const sent = await personSends(`Repeat this code back to me: ${word}`, now())

        const reply = await until(
          async () =>
            (await messagesAfter(sent.ts)).find(
              (message) => fromBot(message) && (message.text ?? '').includes(word),
            ),
          REPLY_TIMEOUT_MS,
          'the reply',
        )
        expect(fromBot(reply)).toBe(true)
        expect(reply.text).toContain(word)
      },
    )

    it(
      'keeps the conversation across turns in that direct message',
      { timeout: 2 * PERSON_TIMEOUT_MS + 2 * REPLY_TIMEOUT_MS },
      async () => {
        const word = nonce()
        const first = await personSends(
          `Remember this code for my next message: ${word}. Reply only with OK.`,
          now(),
        )
        const answered = await until(
          async () => (await messagesAfter(first.ts)).find(fromBot),
          REPLY_TIMEOUT_MS,
          'the first reply',
        )

        const second = await personSends(
          'What was the code I asked you to remember? Reply with the code only.',
          answered.ts,
        )
        const reply = await until(
          async () =>
            (await messagesAfter(second.ts)).find(
              (message) => fromBot(message) && (message.text ?? '').includes(word),
            ),
          REPLY_TIMEOUT_MS,
          'the reply with the remembered code',
        )
        expect(reply.text).toContain(word)
      },
    )
  },
)
