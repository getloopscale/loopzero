/**
 * An A2A call reaches a real model through the route the framework serves.
 *
 * `createA2ATool` delegates a message to a remote agent. The unit tests put it in front of a
 * scripted run; this test puts it in front of a route whose answer comes from a real provider, so
 * the bytes the client reads are the bytes a deployed agent writes. It imports `loopzero-agents`
 * the way LoopCode does, through the package's build, never through `src/`.
 *
 * The route handler is a Web `Request -> Response` function, so the tool's `fetchImpl` calls it in
 * process; only the model call leaves the machine.
 *
 * Skips, never fails, when no usable credential is set: a machine without one is not a machine
 * with a defect (`LOOPZERO_LIVE_REQUIRED=1` in `vitest.live.config.ts` turns that into a failure).
 * On an `openai-chatgpt/` model, the default, the credential is the ChatGPT login in
 * `LOOPZERO_AUTH_HOME` and the SDK is given the keyless placeholder; on any other model it is a
 * provider key. Prints the NAME of the variable it used, never a value. When `A2A_LIVE_TRANSCRIPT`
 * names a path, the transcript is written there with every occurrence of the key replaced, because
 * the JSON reporter keeps no console output and the reply has to be readable after the run.
 */
import { writeFileSync } from 'node:fs'

import { createA2ATool } from 'loopzero-agents/a2a'
import { KEYLESS_MODEL_KEY } from 'loopzero-agents/auth'
import {
  createSdkAgentStream,
  generateAgentRoutes,
  type CompiledAgentOptions,
  type StreamEvent,
} from 'loopzero-agents/bridge'
import { afterAll, describe, expect, it } from 'vitest'

import {
  isSubscriptionModel,
  liveCredentialNames,
  resolveLiveModel,
  resolveSdkLiveModel,
} from './live-model.js'

const MODEL = resolveLiveModel(process.env)
const SUBSCRIPTION = isSubscriptionModel(MODEL)
// On the subscription route only the login's directory counts; on any other model, a provider key.
const KEYS = liveCredentialNames(process.env, [
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'LOOPZERO_API_KEY',
])

function selectedKeyName(): string {
  const name = KEYS.find((n) => (process.env[n] ?? '').trim().length > 0)
  if (name === undefined) throw new Error(`no credential present: none of ${KEYS.join(', ')} is set`)
  return name
}

/** The key the SDK is given: the keyless placeholder on the subscription route, where the login is the credential. */
function apiKey(): string {
  const name = selectedKeyName()
  return SUBSCRIPTION ? KEYLESS_MODEL_KEY : (process.env[name] ?? '')
}

const HAS_KEY = KEYS.some((n) => (process.env[n] ?? '').trim().length > 0)
/** An access token (a JWT) of the login, whole or cut: the reply and the transcript must carry none. */
const ACCESS_TOKEN_SHAPE = /eyJ[A-Za-z0-9_-]{10,}/

const transcript: string[] = []

function log(line: string): void {
  transcript.push(line)
  console.log(line)
}

afterAll(() => {
  const path = process.env.A2A_LIVE_TRANSCRIPT
  if (path === undefined || path.length === 0 || !HAS_KEY) return
  const marker = `[REDACTED:${selectedKeyName()}]`
  let redactions = 0
  const lines = transcript.map((line) => {
    // On the subscription route the key is a placeholder, and the token is never in this process's
    // hands as a value, so the token's shape is what is replaced.
    const parts = SUBSCRIPTION ? line.split(ACCESS_TOKEN_SHAPE) : line.split(apiKey())
    redactions += parts.length - 1
    return parts.join(marker)
  })
  writeFileSync(path, `${lines.join('\n')}\n[live] redactions: ${redactions}\n`)
})

/**
 * The route hands `createRun` the request's AbortSignal as a third argument; the SDK stream factory
 * takes `factoryOpts` there instead. Adapt the call: never forward the signal as options, and stop
 * reading the stream once the signal aborts.
 */
function withAbortSignal(
  factory: (message: string, sessionId: string) => AsyncIterable<StreamEvent>,
): (message: string, sessionId: string, signal?: AbortSignal) => AsyncIterable<StreamEvent> {
  return (message, sessionId, signal) => ({
    async *[Symbol.asyncIterator]() {
      for await (const event of factory(message, sessionId)) {
        if (signal?.aborted === true) return
        yield event
      }
    },
  })
}

describe.skipIf(!HAS_KEY)('an A2A call against a route answered by a real model', () => {
  it('test_an_a2a_call_reaches_a_real_model', async () => {
    const compiled: CompiledAgentOptions = {
      model: resolveSdkLiveModel(MODEL, selectedKeyName()),
      systemPrompt: 'Answer in one short sentence.',
      tools: [],
      agents: {},
      stream: true,
    }
    const routes = generateAgentRoutes({
      walkResult: { route: '/api/agents/remote' },
      compiledOptions: compiled,
      createRun: withAbortSignal(createSdkAgentStream(compiled, [], () => apiKey())),
    })
    const chat = routes.find((r) => r.method === 'POST')
    if (chat === undefined) throw new Error('generateAgentRoutes mounted no POST route')

    const tool = createA2ATool({
      url: `https://remote.local${chat.path}`,
      name: 'ask_remote',
      description: 'Ask the remote agent',
      fetchImpl: (url, init) => chat.handler(new Request(url, init)),
    })

    log(`[live] credential used: ${selectedKeyName()}`)
    log(`[live] model: ${MODEL}`)
    const reply = await tool.handler({ message: 'Reply with exactly: A2A READY' })
    if (typeof reply !== 'string') throw new Error('the A2A tool returned content blocks, not text')
    log(`[live] reply: ${reply}`)

    expect(reply.trim().length).toBeGreaterThan(0)
    expect(reply.toUpperCase()).toContain('A2A READY')
    if (SUBSCRIPTION) expect(transcript.some((l) => ACCESS_TOKEN_SHAPE.test(l))).toBe(false)
    else expect(transcript.some((l) => l.includes(apiKey()))).toBe(false)
  }, 180_000)
})
