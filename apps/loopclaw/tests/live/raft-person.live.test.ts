import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { liveModelCredentials, liveModelEnv } from './support/live-model.js'

/**
 * OC-159 on the real Raft, with a person on the other side. The LoopClaw entry runs as a process of
 * its own with the Raft channel on, driving the `raft` CLI signed in as an external agent, and each
 * case prints what the person must send to the agent in a direct message.
 *
 * The CLI runs behind `support/raft-cli-recorder.mjs`, which keeps each `message resolve` and
 * `message send` with what Raft answered. A case passes when the instance resolved the person's
 * message (its text came from Raft, through a wake) and then sent an answer carrying the expected
 * code that Raft accepted as sent, with the id Raft gave it. The test reads nothing in Raft itself:
 * a read made with the agent's login counts as the agent having seen the message, and Raft then
 * sends no wake for it.
 *
 * Raft cannot say who wrote a wake, so its sender can never be an owner; the instance runs with
 * LOOPCLAW_DM_POLICY=open and the person is an ordinary sender.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_RAFT_PERSON=1, OPENROUTER_API_KEY, LOOPCLAW_RAFT_CLI_PATH
 * (the CLI, which needs Node 24 or newer), RAFT_PROFILE_DIR and RAFT_PROFILE (a profile from
 * `raft agent login --server https://api.raft.build`), RAFT_EXPECTED_AGENT_ID (that agent's id) and
 * LOOPCLAW_LIVE_RAFT_PEER, the person's Raft handle without the `@`. Nothing else may run a bridge
 * for that agent while it runs. `LOOPCLAW_LIVE_RAFT_LOG` names a file that gets the instance's
 * whole output, for a failure.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1' && process.env.LOOPCLAW_LIVE_RAFT_PERSON === '1'
const CLI = (process.env.LOOPCLAW_RAFT_CLI_PATH ?? '').trim()
const PROFILE = (process.env.RAFT_PROFILE ?? '').trim()
const PROFILE_DIR = (process.env.RAFT_PROFILE_DIR ?? '').trim()
const AGENT_ID = (process.env.RAFT_EXPECTED_AGENT_ID ?? '').trim()
const PEER = (process.env.LOOPCLAW_LIVE_RAFT_PEER ?? '').trim()
const MODEL = (process.env.LOOPCLAW_MODEL ?? 'openrouter/openai/gpt-5-mini').trim()
/** The credential of MODEL: OPENROUTER_API_KEY, or LOOPZERO_AUTH_HOME on an `openai-chatgpt/` model. */
const MODEL_ENV = { ...process.env, LOOPCLAW_MODEL: MODEL }
const APP = join(__dirname, '..', '..')
const LOG = process.env.LOOPCLAW_LIVE_RAFT_LOG
const PERSON_TIMEOUT_MS = 10 * 60_000
const REPLY_TIMEOUT_MS = 120_000

/** One CLI run, as `support/raft-cli-recorder.mjs` kept it. */
interface CliCall {
  readonly at: number
  readonly args: readonly string[]
  readonly stdin: string
  readonly stdout: string
  readonly exit: number
}

const nonce = (): string => `lc${randomBytes(3).toString('hex')}`

describe.skipIf(!LIVE || CLI === '' || PROFILE === '' || PROFILE_DIR === '' || AGENT_ID === '' || PEER === '' || liveModelCredentials(MODEL_ENV) === undefined)(
  'LoopClaw on the real Raft, with a person in a direct message',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-raft-person-'))
    const record = join(root, 'raft-cli.jsonl')
    const target = `dm:@${PEER}`
    let child: ChildProcess | undefined
    let output = ''

    const calls = (): CliCall[] =>
      existsSync(record)
        ? readFileSync(record, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map((line) => JSON.parse(line) as CliCall)
        : []

    async function until<T>(find: () => T | undefined, timeoutMs: number, what: string): Promise<T> {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        const found = find()
        if (found !== undefined) return found
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}\n${output.slice(-2000)}`)
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }

    /**
     * Asks the person to send `text`; waits for the instance to resolve it (a header naming the
     * direct message and the person, then the text) and for the send after it that Raft accepted,
     * carrying `word`. Answers that send's Raft message id.
     */
    async function agentAnswers(text: string, word: string): Promise<string> {
      process.stderr.write(`\n>>> send the Raft agent this direct message: ${text}\n`)
      const resolved = await until(
        () =>
          calls().find(
            (call) =>
              call.args.includes('resolve') &&
              call.exit === 0 &&
              call.stdout.startsWith(`[target=${target} `) &&
              call.stdout.includes(`type=human] @${PEER}`) &&
              call.stdout.includes(text),
          ),
        PERSON_TIMEOUT_MS,
        `the instance to read the person's message "${text}"`,
      )
      const sent = await until(
        () =>
          calls().find(
            (call) =>
              call.at >= resolved.at &&
              call.args.includes('send') &&
              call.args[call.args.indexOf('--target') + 1] === target &&
              call.exit === 0 &&
              call.stdin.includes(word),
          ),
        REPLY_TIMEOUT_MS,
        `an answer carrying ${word} that Raft accepted`,
      )
      const answer = JSON.parse(sent.stdout) as { ok?: boolean; state?: string; messageId?: string }
      expect(answer).toMatchObject({ ok: true, state: 'sent' })
      return answer.messageId ?? ''
    }

    beforeAll(async () => {
      const recorder = join(root, 'raft')
      writeFileSync(
        recorder,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(__dirname, 'support', 'raft-cli-recorder.mjs'))} "$@"\n`,
      )
      chmodSync(recorder, 0o755)
      const port = 20000 + Math.floor(Math.random() * 20000)
      child = spawn(process.execPath, ['--import', join(APP, 'node_modules/tsx/dist/loader.mjs'), join(APP, 'src/main.ts')], {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: join(root, 'home'),
          XDG_CONFIG_HOME: join(root, 'home', 'cfg'),
          LOOPCLAW_MODEL: MODEL,
          ...liveModelEnv(MODEL_ENV),
          LOOPCLAW_PORT: String(port),
          LOOPCLAW_DM_POLICY: 'open',
          // An instance needs an owner, and a Raft sender cannot be one; this owner is on a
          // platform the run does not turn on.
          LOOPCLAW_OWNERS: 'slack:ULIVEOWNER',
          LOOPCLAW_WORKSPACE: mkdtempSync(join(root, 'ws-')),
          LOOPCLAW_STATE_DIR: mkdtempSync(join(root, 'state-')),
          LOOPCLAW_RAFT_ENABLED: '1',
          LOOPCLAW_RAFT_CLI_PATH: recorder,
          RAFT_RECORDER_CLI: CLI,
          RAFT_RECORDER_LOG: record,
          RAFT_PROFILE: PROFILE,
          RAFT_PROFILE_DIR: PROFILE_DIR,
          RAFT_EXPECTED_AGENT_ID: AGENT_ID,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const keep = (chunk: Buffer): void => {
        output += chunk.toString()
        if (LOG !== undefined) appendFileSync(LOG, chunk)
      }
      child.stdout?.on('data', keep)
      child.stderr?.on('data', keep)
      await until(() => (output.includes('control plane listening') ? true : undefined), 60_000, 'the instance to start')
      // The bridge starts after the control plane; give it time to register before asking.
      await new Promise((resolve) => setTimeout(resolve, 8000))
    }, 120_000)

    afterAll(async () => {
      child?.kill('SIGTERM')
      await new Promise((resolve) => setTimeout(resolve, 2000))
      child?.kill('SIGKILL')
      rmSync(root, { recursive: true, force: true })
    })

    it('answers the person who messages the agent, in that direct message', { timeout: PERSON_TIMEOUT_MS + 2 * REPLY_TIMEOUT_MS }, async () => {
      const word = nonce()

      const sent = await agentAnswers(`Repeat this code back to me: ${word}`, word)

      expect(sent).not.toBe('')
    })

    it('keeps the conversation across turns in that direct message', { timeout: 2 * PERSON_TIMEOUT_MS + 3 * REPLY_TIMEOUT_MS }, async () => {
      const word = nonce()
      await agentAnswers(`Remember this code for my next message: ${word}. Reply with the code.`, word)

      const sent = await agentAnswers('What was the code I asked you to remember? Reply with the code only.', word)

      expect(sent).not.toBe('')
    })
  },
)
