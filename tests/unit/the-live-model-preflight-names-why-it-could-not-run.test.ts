import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { writeCredential } from 'loopzero-sdk/auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_LIVE_MODEL,
  PREFLIGHT_PROMPT,
  PREFLIGHT_TIMEOUT_MS,
  runPreflight,
  type PreflightAnswer,
  type PreflightAsk,
} from '../../.github/actions/live-model/live-model-preflight.mjs'
import { MIN_KEY_FRAGMENT, redact } from '../../.github/actions/live-model/redact-provider-keys.mjs'

/**
 * The live jobs' first step sends one turn to the ChatGPT backend on the job's login and prints why
 * it could not run, so a missing or expired login, or a backend that refuses it, reads as a named
 * red line in the CI log and never as a pass (B-415, OBJ-9). The login is a real file in a temp
 * store; the turn is an injected `ask`, so no case reaches a network.
 */
const NOW = Date.UTC(2026, 11, 19, 12)
const DAY_MS = 24 * 60 * 60 * 1000
const PREFLIGHT = resolve(__dirname, '../../.github/actions/live-model/live-model-preflight.mjs')
/** A JWT-shaped access token: header, payload and signature, base64url. */
const ACCESS_TOKEN = [
  { alg: 'RS256' },
  { sub: 'under-test', exp: 4102444800 },
  'signature-under-test',
]
  .map((part) =>
    Buffer.from(typeof part === 'string' ? part : JSON.stringify(part)).toString('base64url'),
  )
  .join('.')

let authHome: string

beforeEach(() => {
  authHome = mkdtempSync(join(tmpdir(), 'live-model-preflight-'))
})
afterEach(() => {
  rmSync(authHome, { recursive: true, force: true })
})

function storeLogin(expires: number): void {
  writeCredential(
    { type: 'oauth', provider: 'openai', access: ACCESS_TOKEN, expires, account_id: 'account' },
    {
      home: authHome,
      dirName: '.loopzero',
      fileName: 'auth.json',
      homeEnvVar: 'LOOPZERO_AUTH_HOME',
    },
    { LOOPZERO_AUTH_HOME: authHome },
  )
}

function harness(
  ask: PreflightAsk,
  env: Record<string, string | undefined> = { LOOPZERO_AUTH_HOME: authHome },
  timeoutMs?: number,
) {
  const lines: string[] = []
  const spy = vi.fn(ask)
  const run = runPreflight({
    env,
    ask: spy,
    log: (line: string) => lines.push(line),
    now: NOW,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
  return { lines, ask: spy, run }
}

function answer(text: string): PreflightAsk {
  return () => Promise.resolve({ status: 'finished', text } satisfies PreflightAnswer)
}

function failure(code: string, message: string): PreflightAsk {
  return () =>
    Promise.resolve({ status: 'error', text: '', code, message } satisfies PreflightAnswer)
}

describe('runPreflight', () => {
  beforeEach(() => {
    storeLogin(NOW + 5 * DAY_MS)
  })

  it('prints the model response and returns 0 on a finished turn', async () => {
    const { lines, run } = harness(answer('pong'))
    expect(await run).toBe(0)
    expect(lines).toEqual(['[live] model response: pong'])
  })

  it('asks the job model the one preflight prompt with the 30 s default', async () => {
    const { ask, run } = harness(answer('pong'), { LOOPZERO_AUTH_HOME: authHome, LIVE_MODEL: '  ' })
    expect(await run).toBe(0)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[0]?.[0]).toMatchObject({
      model: DEFAULT_LIVE_MODEL,
      prompt: PREFLIGHT_PROMPT,
    })
    expect(DEFAULT_LIVE_MODEL).toBe('openai-chatgpt/gpt-5.6-luna')
    expect(PREFLIGHT_PROMPT).toBe('Reply with the single word: pong')
    expect(PREFLIGHT_TIMEOUT_MS).toBe(30000)
  })

  it('refuses a model that is not on the ChatGPT route and never asks', async () => {
    const { lines, ask, run } = harness(answer('pong'), {
      LOOPZERO_AUTH_HOME: authHome,
      LIVE_MODEL: 'openai/gpt-5-mini',
    })
    expect(await run).toBe(1)
    expect(ask).toHaveBeenCalledTimes(0)
    expect(lines).toEqual([
      'LIVE_MODEL openai/gpt-5-mini is not an openai-chatgpt/<model> id: the live jobs run on the ChatGPT login',
    ])
  })

  it.each([{}, { LOOPZERO_AUTH_HOME: '   ' }])(
    'names an absent login and never asks when LOOPZERO_AUTH_HOME is %j',
    async (env) => {
      const { lines, ask, run } = harness(answer('pong'), env)
      expect(await run).toBe(1)
      expect(ask).toHaveBeenCalledTimes(0)
      expect(lines).toEqual([
        'ChatGPT login absent: LOOPZERO_AUTH_HOME is not set, so the live job could not run',
      ])
    },
  )

  it('names a login directory with no auth.json as absent', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'live-model-preflight-empty-'))
    try {
      const { lines, ask, run } = harness(answer('pong'), { LOOPZERO_AUTH_HOME: empty })
      expect(await run).toBe(1)
      expect(ask).toHaveBeenCalledTimes(0)
      expect(lines).toEqual([
        `ChatGPT login absent: ${join(empty, 'auth.json')} holds none, so the live job could not run`,
      ])
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })

  it('names an unreadable login with the store reason, without its token', async () => {
    chmodSync(join(authHome, 'auth.json'), 0o644)
    const { lines, ask, run } = harness(answer('pong'))
    expect(await run).toBe(1)
    expect(ask).toHaveBeenCalledTimes(0)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^ChatGPT login unreadable: .*readable by other users/)
    expect(lines[0]).not.toContain('eyJ')
  })

  it('names an expired login with its end and never asks', async () => {
    storeLogin(NOW - 1)
    const { lines, ask, run } = harness(answer('pong'))
    expect(await run).toBe(1)
    expect(ask).toHaveBeenCalledTimes(0)
    expect(lines).toEqual([
      `ChatGPT login expired at ${new Date(NOW - 1).toISOString()}: .github/workflows/chatgpt-ci-login.yml renews it`,
    ])
  })

  it.each([
    ['oauth_sign_in_again', 'the ChatGPT backend rejected the stored sign-in'],
    ['oauth_refresh_token_missing', 'expired and has no refresh token'],
    ['auth_failed', 'HTTP 401'],
  ])('names %s as the backend rejecting the login', async (code, message) => {
    const { lines, run } = harness(failure(code, message))
    expect(await run).toBe(1)
    expect(lines).toEqual([`backend rejected the ChatGPT login (${code}): ${message}`])
  })

  it.each([
    'rate_limit',
    'server_error',
    'network',
    'timeout',
    'quota_exceeded',
    'provider_unreachable',
  ])('names %s as could-not-be-reached', async (code) => {
    const { lines, run } = harness(failure(code, 'HTTP 503'))
    expect(await run).toBe(1)
    expect(lines).toEqual([`backend could not be reached (${code}): HTTP 503`])
  })

  it('names any other failure as a refused request with its code', async () => {
    const message =
      "openai-chatgpt API error: model_unavailable (HTTP 400): The 'gpt-5.5' model is not supported"
    const { lines, run } = harness(failure('model_unavailable', message))
    expect(await run).toBe(1)
    expect(lines).toEqual([`backend refused the request (model_unavailable): ${message}`])
  })

  it('names a failure without a code as unknown', async () => {
    const { lines, run } = harness(() => Promise.resolve({ status: 'error', text: '' }))
    expect(await run).toBe(1)
    expect(lines).toEqual(['backend refused the request (unknown): no message'])
  })

  it('names a thrown error as could-not-be-reached', async () => {
    const { lines, run } = harness(() => Promise.reject(new TypeError('fetch failed')))
    expect(await run).toBe(1)
    expect(lines).toEqual(['backend could not be reached: TypeError: fetch failed'])
  })

  it('names a turn that outlives the timeout as could-not-be-reached', async () => {
    const { lines, run } = harness(
      () => new Promise<PreflightAnswer>(() => undefined),
      undefined,
      20,
    )
    expect(await run).toBe(1)
    expect(lines).toEqual(['backend could not be reached: TimeoutError: no answer within 20 ms'])
  })

  // The backend was reached and answered, so the line must not read as an outage (review F-dom-2).
  it.each(['', '   ', '\n\t'])(
    'names a finished turn with blank text %j as answered without content',
    async (text) => {
      const { lines, run } = harness(answer(text))
      expect(await run).toBe(1)
      expect(lines).toEqual(['backend answered without content'])
    },
  )

  it('never prints an access token a failure message carries', async () => {
    const { lines, run } = harness(failure('auth_failed', `bad bearer ${ACCESS_TOKEN} end`))
    expect(await run).toBe(1)
    expect(lines).toEqual(['backend rejected the ChatGPT login (auth_failed): bad bearer *** end'])
  })

  it('redacts an access token before truncating the model response', async () => {
    const { lines, run } = harness(answer('x'.repeat(150) + ACCESS_TOKEN))
    expect(await run).toBe(0)
    expect(lines).toEqual([`[live] model response: ${'x'.repeat(150)}***`])
  })

  it('prints a multi-line answer on one line cut at 200 characters', async () => {
    const { lines, run } = harness(answer(`first\r\nsecond\n${'y'.repeat(300)}`))
    expect(await run).toBe(0)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toBe(`[live] model response: first second ${'y'.repeat(300)}`.slice(0, 200))
  })

  it('redacts an OpenRouter key shape a model answer echoes', async () => {
    const { lines, run } = harness(answer(`key sk-or-v1-${'a'.repeat(64)} end`))
    expect(await run).toBe(0)
    expect(lines).toEqual(['[live] model response: key *** end'])
  })
})

/**
 * A configured key must never stop the prefix-shape redaction from reaching another key. Measured
 * by the surface-closure audit (F-9fe94e30, case C-25): the configured key's own `sk-or-v1-` is a
 * run of 8 or more of its characters, so redacting that run first removed the prefix the shape
 * needs and the other key's 64 hex digits reached the log whole.
 */
describe('redact', () => {
  const HEX64 = '0123456789abcdef'.repeat(4)
  const configured = 'sk-or-v1-' + HEX64
  const other = 'sk-or-v1-' + 'f7e6d5c4b3a29180'.repeat(4)

  it('redacts the prefix and every hex digit of another key while a key is configured', () => {
    expect(redact(`other ${other}`, configured)).toBe('other ***')
  })

  it('redacts another key that directly follows a fragment of the configured key', () => {
    const output = redact(`${configured.slice(-20)}${other} end`, configured)
    expect(output).not.toMatch(/[0-9a-f]{8,}/i)
    expect(output).toMatch(/^\*+ end$/)
  })

  it('redacts a prefix-less run of exactly MIN_KEY_FRAGMENT characters of the key', () => {
    const run = configured.slice(20, 20 + MIN_KEY_FRAGMENT)
    expect(MIN_KEY_FRAGMENT).toBe(8)
    expect(redact(`id ${run} end`, configured)).toBe('id *** end')
    expect(redact(`id ${run.slice(1)} end`, configured)).toBe(`id ${run.slice(1)} end`)
  })

  // loop-code-review #77: a log line upper-cased by a tool kept a prefix-less run of the key whole.
  it('redacts a run of the configured key whatever its letter case', () => {
    const run = configured.slice(20, 50)
    expect(redact(`x ${run.toUpperCase()} y`, configured)).toBe('x *** y')
    expect(redact('a Q9Z2 b', 'q9z2')).toBe('a *** b')
  })

  it('redacts a configured key shorter than MIN_KEY_FRAGMENT only when it appears whole', () => {
    expect(redact('a q9z2 b q9z', 'q9z2')).toBe('a *** b q9z')
  })

  it('still redacts a run of the configured key with no prefix next to another key', () => {
    expect(redact(`tail ${configured.slice(-12)} and ${other}`, configured)).toBe(
      'tail *** and ***',
    )
  })

  // The ChatGPT login's access token is a JWT: every segment of it, and a head cut anywhere, starts
  // with the `eyJ` of a base64url JSON object.
  it.each([
    ['a whole access token', `bearer ${ACCESS_TOKEN} end`, 'bearer *** end'],
    ['a head cut inside the payload', `cut ${ACCESS_TOKEN.slice(0, 50)}`, 'cut ***'],
    ['a payload without its header', `p ${ACCESS_TOKEN.split('.')[1] ?? ''} q`, 'p *** q'],
    ['a token inside JSON', `{"access":"${ACCESS_TOKEN}"}`, '{"access":"***"}'],
  ])('redacts %s with no key configured', (_name, text, expected) => {
    expect(redact(text, '')).toBe(expected)
  })

  it('leaves ordinary text that only contains the letters eyJ untouched', () => {
    expect(redact('heyJude and eyJ.', '')).toBe('heyJude and eyJ.')
  })
})

/**
 * The workflow runs the preflight as `node .github/actions/live-model/live-model-preflight.mjs`, through the module's
 * `isMain` entry, which no in-process case reaches. If that guard stopped matching, the step would
 * import the module, print nothing and exit 0 (review F-tests-2). The paths below reach no network.
 */
describe('live-model-preflight.mjs as a process', () => {
  it('exits 1 and names the absent login when run with no LOOPZERO_AUTH_HOME', () => {
    const result = spawnSync(process.execPath, [PREFLIGHT], { env: {}, encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(
      'ChatGPT login absent: LOOPZERO_AUTH_HOME is not set, so the live job could not run\n',
    )
    expect(result.status).toBe(1)
  })

  it('exits 1 and names an expired login without printing its token', () => {
    storeLogin(Date.now() - DAY_MS)
    const result = spawnSync(process.execPath, [PREFLIGHT], {
      env: { LOOPZERO_AUTH_HOME: authHome },
      encoding: 'utf8',
    })
    expect(result.stderr).toBe('')
    expect(result.stdout).toMatch(/^ChatGPT login expired at \d{4}-\d\d-\d\dT[\d:.]+Z: /)
    expect(result.stdout).not.toContain('eyJ')
    expect(result.status).toBe(1)
  })

  it('exits 1 and names a file that is not a login', () => {
    writeFileSync(join(authHome, 'auth.json'), 'not json', { mode: 0o600 })
    const result = spawnSync(process.execPath, [PREFLIGHT], {
      env: { LOOPZERO_AUTH_HOME: authHome },
      encoding: 'utf8',
    })
    expect(result.stderr).toBe('')
    expect(result.stdout).toMatch(/^ChatGPT login unreadable: .*not valid JSON/)
    expect(result.status).toBe(1)
  })
})
