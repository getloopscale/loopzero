import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'
import { dm } from './memory-sdk-support.js'

const WORD = 'tern-4412'
const OTHER_WORD = 'heron-9921'
const SEARCH = 'Search your memory for the code word.'

interface ChatMessage {
  readonly role: string
  readonly content?: unknown
}

/**
 * An OpenAI-compatible stub that answers by what it is asked, not by arrival order, since the SDK's
 * post-turn reviewer adds calls of its own: a message that ends asking to search (the reviewer's
 * quotes the turn inside `<turn>` tags) gets a `memory_search` call over every corpus, and once the tool answered (or for anything else) it replies "ok". It keeps each tool
 * result it was sent.
 */
async function searchingModel() {
  const toolResults: string[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (data: Buffer) => (raw += data.toString()))
    request.on('end', () => {
      const messages = (JSON.parse(raw) as { messages?: ChatMessage[] }).messages ?? []
      const last = messages.at(-1)
      const chunk = (delta: Record<string, unknown>, finish: string | null): string =>
        `data: ${JSON.stringify({ id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'stub', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      if (last?.role === 'tool') toolResults.push(String(last.content))
      if (last?.role === 'user' && String(last.content).trim().endsWith(SEARCH)) {
        const call = {
          index: 0,
          id: 'call_0',
          type: 'function',
          function: {
            name: 'memory_search',
            arguments: JSON.stringify({ query: 'code word', corpus: 'all' }),
          },
        }
        response.end(
          chunk({ role: 'assistant', tool_calls: [call] }, null) +
            chunk({}, 'tool_calls') +
            'data: [DONE]\n\n',
        )
        return
      }
      response.end(
        chunk({ role: 'assistant', content: 'ok' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}/v1`,
    toolResults,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/** Resolves once a transcript under one of `dirs` holds `text`: the SDK writes it after the run has ended. */
async function transcribed(dirs: readonly string[], text: string): Promise<void> {
  await vi.waitFor(
    () => {
      const transcripts = dirs.flatMap((dir) =>
        readdirSync(dir, { recursive: true, encoding: 'utf8' })
          .filter((file) => /(^|\/)sessions\/[^/]+\.md$/.test(file))
          .map((file) => readFileSync(join(dir, file), 'utf8')),
      )
      expect(transcripts.some((transcript) => transcript.includes(text))).toBe(true)
    },
    { timeout: 20_000 },
  )
}

afterEach(() => vi.unstubAllEnvs())

describe('/reset and the searchable memory', () => {
  // The SDK writes each finished turn to `sessions/<runId>.md` in the sender's memory partition, and
  // memory_search reads it. A reset kept the conversation out of the history but not out of the search,
  // so a model that searched found the turn the owner had just reset away (live-model run 48969000238).
  it(
    "takes the conversation's earlier turns out of memory_search, corpus all included, and keeps other conversations'",
    { timeout: 60_000 },
    async () => {
      const model = await searchingModel()
      vi.stubEnv('OPENAI_API_BASE_URL', model.url)
      vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'loopclaw-home-')))
      const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-ws-'))
      const state = mkdtempSync(join(tmpdir(), 'loopclaw-state-'))
      const { sessions, withAgent } = chatSessions({
        env: {
          LOOPCLAW_MODEL: 'openai/stub',
          OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
          LOOPCLAW_TRANSCRIPTS: 'on',
          LOOPCLAW_OWNERS: 'telegram:owner,line:owner',
          LOOPCLAW_WORKSPACE: workspace,
          LOOPCLAW_STATE_DIR: state,
        },
        write: () => undefined,
      })
      const turn = async (event: ReturnType<typeof dm>, text: string): Promise<void> => {
        await withAgent(event, async (lease) => {
          const run = await lease.agent.send(text)
          await run.wait()
          lease.release()
        })
      }
      try {
        const owner = dm('telegram', 'owner')
        // The owner's chat on another platform shares the owner's memory partition, and is not reset.
        const elsewhere = dm('line', 'owner')
        await turn(owner, `My code word is ${WORD}.`)
        await turn(elsewhere, `My other code word is ${OTHER_WORD}.`)
        await transcribed([workspace, state], WORD)
        await transcribed([workspace, state], OTHER_WORD)
        // The positive control: before the reset the search finds both turns.
        await turn(owner, `Before the reset. ${SEARCH}`)
        expect(model.toolResults.at(-1)).toContain(WORD)
        expect(model.toolResults.at(-1)).toContain(OTHER_WORD)

        await sessions.reset(owner)
        await turn(owner, SEARCH)

        expect(model.toolResults).toHaveLength(2)
        expect(model.toolResults.at(-1)).not.toContain(WORD)
        // The turn just before the reset too, whose transcript the SDK writes after the run has ended.
        expect(model.toolResults.at(-1)).not.toContain('Before the reset')
        expect(model.toolResults.at(-1)).toContain(OTHER_WORD)
      } finally {
        await sessions.disposeAll()
        await model.close()
      }
    },
  )
})
