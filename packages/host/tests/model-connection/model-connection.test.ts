import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { writeCredential } from 'loopzero-agents/auth'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createModelConnection, type ModelConnection } from '../../src/model-connection/index.js'

const root = mkdtempSync(join(tmpdir(), 'model-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const GOOD = `sk-or-v1-${'a'.repeat(64)}`
/** A key that ran out: only the free models answer to it. */
const SPENT = `sk-or-v1-${'c'.repeat(64)}`
const WRONG = `sk-or-v1-${'b'.repeat(64)}`

/** OpenRouter as far as one answer goes: it knows one key. */
let provider: Server
let data: string
let connection: ModelConnection

/** The connection as a server that has just started makes it. */
function restart() {
  Reflect.deleteProperty(globalThis, Symbol.for('loopzero.model-connection'))
  for (const name of ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) {
    vi.stubEnv(name, undefined)
  }
  connection = createModelConnection({ dir: data })
}

beforeEach(async () => {
  provider = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += String(part)
    const free = body.includes('"openrouter/free"')
    if (request.headers.authorization === `Bearer ${SPENT}` && !free) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ error: { message: 'Key limit exceeded (monthly limit).', code: 403 } }),
      )
      return
    }
    if (request.headers.authorization !== `Bearer ${free ? SPENT : GOOD}`) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { message: 'User not found.', code: 401 } }))
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    response.end(`${chunk({ content: 'ok' }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`)
  })
  await new Promise<void>((done) => provider.listen(0, '127.0.0.1', done))
  data = mkdtempSync(join(root, 'data-'))
  vi.stubEnv('LOOPZERO_AUTH_HOME', join(data, 'signin'))
  vi.stubEnv(
    'OPENROUTER_API_BASE_URL',
    `http://127.0.0.1:${(provider.address() as AddressInfo).port}`,
  )
  restart()
})
afterEach(() => {
  provider.close()
  vi.unstubAllGlobals()
})

it('has no model until the owner connects one', async () => {
  expect(await connection.current()).toBeUndefined()
  expect(await connection.view()).toEqual({ models: [], chatgpt: false })
})

it('keeps a key that works across a restart, and never shows it', async () => {
  expect(await connection.saveKey(` ${GOOD} `)).toBeUndefined()
  restart()
  expect(await connection.current()).toMatch(/^openrouter\//)
  expect(process.env.OPENROUTER_API_KEY).toBe(GOOD)
  expect(JSON.stringify(await connection.view())).not.toContain(GOOD)
  expect(statSync(join(data, 'model', 'key.json')).mode & 0o777).toBe(0o600)
})

it.each([
  ['the provider refuses', WRONG, 'auth_failed'],
  ['is from nobody it knows', 'hello', 'not_a_key'],
])('keeps no key that %s', async (_why, key, code) => {
  const refusal = await connection.saveKey(key)
  expect(refusal?.code).toBe(code)
  expect(refusal?.message).not.toContain(key)
  restart()
  expect(await connection.current()).toBeUndefined()
})

it('runs a key with no credit on the free models, and says why a paid one is refused', async () => {
  expect(await connection.saveKey(SPENT)).toBeUndefined()
  expect(await connection.current()).toBe('openrouter/openrouter/free')
  const paid = (await connection.view()).models.find((one) => !one.id.endsWith('/free'))
  expect((await connection.choose(paid?.id ?? ''))?.code).toBe('no_credit')
  expect(await connection.current()).toBe('openrouter/openrouter/free')
})

it('runs on the ChatGPT sign-in that is there, and a pasted key does not replace it', async () => {
  const signIn = { home: data, dirName: 'signin', fileName: 'auth.json' }
  writeCredential(
    { type: 'oauth', provider: 'openai', access: 'a', refresh: 'r', expires: 1 },
    signIn,
  )
  expect(await connection.current()).toBe('openai-chatgpt/gpt-6-luna')
  await connection.saveKey(GOOD)
  expect(await connection.current()).toMatch(/^openrouter\//)
  expect(readFileSync(join(data, 'signin', 'auth.json'), 'utf8')).toContain('"oauth"')
  expect((await connection.view()).chatgpt).toBe(true)
})

it('goes back to what is connected when the chosen model lost its account', async () => {
  await connection.saveKey(GOOD)
  rmSync(join(data, 'model'), { recursive: true })
  restart()
  expect(await connection.current()).toBeUndefined()
})

it('shows the code of a ChatGPT sign-in and drops it when the owner gives up', async () => {
  let asked: AbortSignal | null | undefined
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    if (String(input).endsWith('/usercode')) {
      return Response.json({ device_auth_id: 'd', user_code: 'ABCD-1234', interval: 1 })
    }
    asked = init?.signal
    return new Response('', { status: 403 })
  })
  await connection.startChatGptSignIn()
  expect((await connection.view()).signIn).toEqual({
    url: 'https://auth.openai.com/codex/device',
    userCode: 'ABCD-1234',
  })
  connection.stopChatGptSignIn()
  expect((await connection.view()).signIn).toBeUndefined()
  await vi.waitFor(() => expect(asked?.aborted).toBe(true), { timeout: 3000 })
})

it('uses the fallback model only while what it runs on is connected', async () => {
  const fallbackModel = () => 'openrouter/openai/gpt-5.4'
  const app = createModelConnection({ dir: data, fallbackModel })
  expect(await app.current()).toBeUndefined()
  vi.stubEnv('OPENROUTER_API_KEY', GOOD)
  expect(await app.current()).toBe('openrouter/openai/gpt-5.4')
})

it('lets a confined program ask the model and nothing else, without the key', async () => {
  await connection.saveKey(GOOD)
  const { key, provider: named, rules } = connection.confinedAccess('openrouter/openai/gpt-5.4')
  expect([named, key]).toEqual(['openrouter', 'sk-or-loopzero-openrouter'])
  const [rule] = rules
  expect(rule?.host).toBe('openrouter.ai')
  expect(await rule?.value()).toBe(GOOD)
  const ask = {
    method: 'POST',
    path: '/api/v1/chat/completions',
    bodyStart: Buffer.alloc(0),
  }
  expect(rule?.permit?.(ask)).toBe(true)
  expect(rule?.permit?.({ ...ask, path: '/api/v1/keys' })).toBe(false)
  expect(rule?.permit?.({ ...ask, method: 'GET' })).toBe(false)
  expect(() => connection.confinedAccess('ollama/llama3')).toThrow(/No confined access/)
})
