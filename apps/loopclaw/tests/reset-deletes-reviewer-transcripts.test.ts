import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'
import { dm } from './memory-sdk-support.js'

const WORD = 'tern-4412'

/** An OpenAI-compatible stub that answers every request, the memory reviewer's included, with "ok". */
async function okModel() {
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
        `data: ${JSON.stringify({ id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(
        chunk({ role: 'assistant', content: 'ok' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** The file loopzero-sdk 0.5.1 wrote for the reviewer of `agentId` (`writeSessionSummary`). */
const reviewerTranscript = (agentId: string): string =>
  [
    '---',
    'runId: run-1',
    `agentId: ${agentId}-review-1`,
    'at: 2026-12-12T10:00:00.000Z',
    'status: finished',
    '---',
    '',
    '## User',
    '',
    `My code word is ${WORD}.`,
    '',
    '## Assistant',
    '',
    'ok',
    '',
  ].join('\n')

afterEach(() => vi.unstubAllEnvs())

describe('/reset and the memory reviewer', () => {
  // Up to loopzero-sdk 0.5.1 the post-turn memory reviewer ran as its own agent (`<agentId>-review-<n>`)
  // with no memory settings, so its transcript, which quotes the reviewed turn, landed in the SDK's
  // default `<workspace>/.loopzero/memory/sessions/` instead of the sender's partition. A workspace
  // used by such a LoopClaw still holds those files, and a reset has to delete them (#90).
  it(
    "deletes the reviewer's transcripts an earlier LoopClaw left of the reset conversation",
    { timeout: 60_000 },
    async () => {
      const model = await okModel()
      vi.stubEnv('OPENAI_API_BASE_URL', model.url)
      vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'loopclaw-home-')))
      const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-ws-'))
      const { sessions, withAgent } = chatSessions({
        env: {
          LOOPCLAW_MODEL: 'openai/stub',
          OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
          LOOPCLAW_TRANSCRIPTS: 'on',
          LOOPCLAW_OWNERS: 'telegram:owner',
          LOOPCLAW_WORKSPACE: workspace,
          LOOPCLAW_STATE_DIR: mkdtempSync(join(tmpdir(), 'loopclaw-state-')),
        },
        write: () => undefined,
      })
      const turn = async (text: string): Promise<string> => {
        let agentId = ''
        await withAgent(dm('telegram', 'owner'), async (lease) => {
          // The port hides the id; the agent behind it is the SDK's, which has one.
          agentId = (lease.agent as typeof lease.agent & { agentId: string }).agentId
          const run = await lease.agent.send(text)
          await run.wait()
          lease.release()
        })
        return agentId
      }
      const reviewerSessions = join(workspace, '.loopzero', 'memory', 'sessions')
      const transcriptsHolding = (word: string): string[] =>
        (existsSync(reviewerSessions) ? readdirSync(reviewerSessions) : [])
          .map((name) => readFileSync(join(reviewerSessions, name), 'utf8'))
          .filter((text) => text.includes(word))
      try {
        const agentId = await turn(`My code word is ${WORD}.`)
        mkdirSync(reviewerSessions, { recursive: true })
        writeFileSync(join(reviewerSessions, 'run-old.md'), reviewerTranscript(agentId))
        const other = reviewerTranscript('loopclaw-telegram-dm-someone-else-g0')
        writeFileSync(join(reviewerSessions, 'run-other.md'), other)

        await sessions.reset(dm('telegram', 'owner'))
        await turn('A new conversation.')

        expect(transcriptsHolding(WORD)).toEqual([other])
      } finally {
        await sessions.disposeAll()
        await model.close()
      }
    },
  )
})
