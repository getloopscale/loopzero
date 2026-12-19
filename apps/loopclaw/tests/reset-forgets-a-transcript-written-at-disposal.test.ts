import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionAgent } from '../src/sessions/session-agents.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import { dm } from './memory-sdk-support.js'

const WORD = 'plover-7310'

/** An OpenAI-compatible stub that answers every request with "ok". */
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

/** The path of the transcript under one of `dirs` that holds `text`, once the SDK has written it. */
async function transcriptHolding(dirs: readonly string[], text: string): Promise<string> {
  return vi.waitFor(
    () => {
      const found = dirs
        .flatMap((dir) =>
          readdirSync(dir, { recursive: true, encoding: 'utf8' })
            .filter((file) => /(^|\/)sessions\/[^/]+\.md$/.test(file))
            .map((file) => join(dir, file)),
        )
        .find((file) => readFileSync(file, 'utf8').includes(text))
      expect(found).toBeDefined()
      return found as string
    },
    { timeout: 20_000 },
  )
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

afterEach(() => vi.unstubAllEnvs())

describe('/reset and a transcript the retired agent writes while it is disposed', () => {
  // The SDK writes a finished turn's transcript after the run has ended, and disposing the agent
  // waits for that write. A reset retires the agent and disposes it in the background, so the
  // transcript of the turn just before the reset can land after the next turn's lease has already
  // forgotten the conversation, and that turn's memory_search finds it (#151).
  it(
    'is forgotten before the first turn after the reset gets its agent',
    { timeout: 60_000 },
    async () => {
      // Arrange
      const model = await okModel()
      vi.stubEnv('OPENAI_API_BASE_URL', model.url)
      vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'loopclaw-home-')))
      const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-ws-'))
      const state = mkdtempSync(join(tmpdir(), 'loopclaw-state-'))
      const nextLeaseAsked = deferred()
      const retiredDisposed = deferred()
      let lateTranscript = ''
      let firstId: string | undefined
      const { sessions, withAgent } = chatSessions({
        env: {
          LOOPCLAW_MODEL: 'openai/stub',
          OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
          LOOPCLAW_TRANSCRIPTS: 'on',
          LOOPCLAW_OWNERS: 'telegram:owner',
          LOOPCLAW_WORKSPACE: workspace,
          LOOPCLAW_STATE_DIR: state,
        },
        // The first generation's agent writes one more transcript while it is disposed, only once
        // the next turn has asked for its lease: the latest a real transcript write can land.
        getOrCreate: async (id, options) => {
          const agent = (await Agent.getOrCreate(id, options)) as unknown as SessionAgent
          firstId ??= id
          if (id !== firstId) return agent
          return new Proxy(agent, {
            get(target, property) {
              if (property === 'dispose') {
                return async (): Promise<void> => {
                  await nextLeaseAsked.promise
                  writeFileSync(lateTranscript, `---\nagentId: ${id}\n---\nBefore the reset.\n`)
                  await target.dispose()
                  retiredDisposed.resolve()
                }
              }
              const value: unknown = Reflect.get(target, property, target)
              return typeof value === 'function'
                ? (value as (...args: unknown[]) => unknown).bind(target)
                : value
            },
          })
        },
        write: () => undefined,
      })
      const owner = dm('telegram', 'owner')
      try {
        await withAgent(owner, async (lease) => {
          const run = await lease.agent.send(`My code word is ${WORD}.`)
          await run.wait()
          lease.release()
        })
        const written = await transcriptHolding([workspace, state], WORD)
        lateTranscript = join(dirname(written), 'written-at-disposal.md')
        await sessions.reset(owner)

        // Act
        const leasing = sessions.lease(owner)
        nextLeaseAsked.resolve()
        const lease = await leasing
        await retiredDisposed.promise
        const leftForTheSearch = existsSync(lateTranscript)
        lease.release()

        // Assert
        expect(leftForTheSearch).toBe(false)
      } finally {
        await sessions.disposeAll()
        await model.close()
      }
    },
  )
})
