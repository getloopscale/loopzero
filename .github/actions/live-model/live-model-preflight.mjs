/**
 * One turn on the ChatGPT backend before a live suite runs, printed as one named line: the model's
 * answer, or why the job could not run (B-415, OBJ-9). A missing or expired login, or a backend that
 * refuses it, must read as a red run with a reason, never as a pass.
 *
 *   node .github/actions/live-model/live-model-preflight.mjs   (reads LIVE_MODEL and LOOPZERO_AUTH_HOME)
 *
 * The live jobs run on the owner's ChatGPT login (`.github/actions/chatgpt-login/login.mjs for-job` wrote it to
 * `LOOPZERO_AUTH_HOME`, without its refresh token), through the SDK's `openai-chatgpt/` route, the
 * same route the suites use. The login is read here only for its end time; its token goes no further
 * than the SDK. Every printed line goes through `redact` (`redact-provider-keys.mjs`) on its full
 * text first, so no access-token shape, nor any OpenRouter key shape, reaches the log, even cut in
 * half by a truncation that ran before or after it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readStoredOAuth } from 'loopzero-sdk/auth'

import { DEFAULT_LIVE_MODEL, isSubscriptionModel, resolveLiveModel } from './live-model.mjs'
import { redact } from './redact-provider-keys.mjs'

export const PREFLIGHT_TIMEOUT_MS = 30_000
export const PREFLIGHT_PROMPT = 'Reply with the single word: pong'
export { DEFAULT_LIVE_MODEL }

const RENEWER_WORKFLOW = '.github/workflows/chatgpt-ci-login.yml'
const RESPONSE_LIMIT = 200
/** The placeholder key the SDK's subscription route is given; the login is the credential. */
const KEYLESS_MODEL_KEY = 'local'

/** SDK error codes that mean the backend did not accept the login. */
const LOGIN_CODES = new Set([
  'missing_credential',
  'oauth_sign_in_again',
  'oauth_refresh_token_missing',
  'oauth_token_exchange_failed',
  'auth_failed',
])
/** SDK error codes that mean the backend could not be reached or could not serve the turn now. */
const UNREACHABLE_CODES = new Set([
  'rate_limit',
  'server_error',
  'network',
  'timeout',
  'quota_exceeded',
  'provider_unreachable',
])

/** @param {string} text already redacted */
function oneLine(text) {
  return text.replace(/\r?\n/g, ' ').slice(0, RESPONSE_LIMIT)
}

/**
 * The store `loopzero auth login` writes, rooted at `dir` through `LOOPZERO_AUTH_HOME`.
 * @param {string} dir
 */
function storeAt(dir) {
  return {
    config: {
      home: dir,
      dirName: '.loopzero',
      fileName: 'auth.json',
      homeEnvVar: 'LOOPZERO_AUTH_HOME',
    },
    env: { LOOPZERO_AUTH_HOME: dir },
  }
}

/**
 * Why the login in `authHome` cannot serve the job, or undefined when it can. Reads only its end.
 * @param {string} authHome
 * @param {number} now
 * @returns {string | undefined}
 */
function loginProblem(authHome, now) {
  const { config, env } = storeAt(authHome)
  let stored
  try {
    stored = readStoredOAuth(config, env)
  } catch (error) {
    return `ChatGPT login unreadable: ${error instanceof Error ? error.message : String(error)}`
  }
  if (stored === undefined) {
    return `ChatGPT login absent: ${join(authHome, 'auth.json')} holds none, so the live job could not run`
  }
  if (stored.expires <= now) {
    return `ChatGPT login expired at ${new Date(stored.expires).toISOString()}: ${RENEWER_WORKFLOW} renews it`
  }
  return undefined
}

/**
 * @param {import('./live-model-preflight.d.mts').PreflightAnswer} result
 * @returns {string}
 */
function describeFailure(result) {
  const code = result.code ?? 'unknown'
  const message = result.message ?? 'no message'
  if (LOGIN_CODES.has(code)) return `backend rejected the ChatGPT login (${code}): ${message}`
  if (UNREACHABLE_CODES.has(code)) return `backend could not be reached (${code}): ${message}`
  return `backend refused the request (${code}): ${message}`
}

/**
 * The turn through the SDK, in a scratch directory so no session lands in the checkout. The SDK
 * reads the login from `process.env.LOOPZERO_AUTH_HOME`, which is the `env` the script runs with.
 * @type {import('./live-model-preflight.d.mts').PreflightAsk}
 */
export async function askThroughSdk({ model, prompt }) {
  const { Agent } = await import('loopzero-sdk')
  const cwd = mkdtempSync(join(tmpdir(), 'live-model-preflight-'))
  try {
    const result = await Agent.prompt(prompt, { model, apiKey: KEYLESS_MODEL_KEY, cwd })
    const error = /** @type {{ code?: unknown, message?: unknown } | undefined} */ (result.error)
    return {
      status: result.status,
      text: typeof result.result === 'string' ? result.result : '',
      ...(typeof error?.code === 'string' ? { code: error.code } : {}),
      ...(typeof error?.message === 'string' ? { message: error.message } : {}),
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

/**
 * @template T
 * @param {Promise<T>} work
 * @param {number} timeoutMs
 * @returns {Promise<T>}
 */
function withTimeout(work, timeoutMs) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`no answer within ${String(timeoutMs)} ms`)
      error.name = 'TimeoutError'
      reject(error)
    }, timeoutMs)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

/**
 * @param {{
 *   env: Record<string, string | undefined>,
 *   ask: import('./live-model-preflight.d.mts').PreflightAsk,
 *   log: (line: string) => void,
 *   now?: number,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<0 | 1>}
 */
export async function runPreflight({
  env,
  ask,
  log,
  now = Date.now(),
  timeoutMs = PREFLIGHT_TIMEOUT_MS,
}) {
  /** @param {string} line */
  const say = (line) => log(oneLine(redact(line, '')))
  const model = resolveLiveModel(env)
  if (!isSubscriptionModel(model)) {
    say(
      `LIVE_MODEL ${model} is not an openai-chatgpt/<model> id: the live jobs run on the ChatGPT login`,
    )
    return 1
  }
  const authHome = (env.LOOPZERO_AUTH_HOME ?? '').trim()
  if (authHome === '') {
    say('ChatGPT login absent: LOOPZERO_AUTH_HOME is not set, so the live job could not run')
    return 1
  }
  const problem = loginProblem(authHome, now)
  if (problem !== undefined) {
    say(problem)
    return 1
  }
  let result
  try {
    result = await withTimeout(ask({ model, prompt: PREFLIGHT_PROMPT }), timeoutMs)
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error))
    say(`backend could not be reached: ${err.name}: ${err.message}`)
    return 1
  }
  if (result.status !== 'finished') {
    say(describeFailure(result))
    return 1
  }
  const text = result.text.trim()
  if (text === '') {
    say('backend answered without content')
    return 1
  }
  say(`[live] model response: ${text}`)
  return 0
}

// Only when run as a script: importing this module (the test, the redactor) sends no request.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runPreflight({ env: process.env, ask: askThroughSdk, log: console.log })
  // An SDK turn abandoned at the timeout can hold a socket open; the verdict is already printed.
  process.exit()
}
