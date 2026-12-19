import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { KEYLESS_MODEL_KEY } from 'loopzero-agents/auth'

/**
 * The model credentials a live check runs on, read from the environment in one place. Two shapes:
 *
 * - a key: `LOOPZERO_API_KEY` or `OPENROUTER_API_KEY` (the first non-blank one wins, as in the product);
 * - a subscription login: `LOOPCLAW_MODEL=openai-chatgpt/<model>` with `LOOPZERO_AUTH_HOME`, the
 *   directory holding the `auth.json` that `loopclaw login openai` wrote. Only the directory is
 *   passed on; nothing here reads the login itself.
 */
export type LiveModelCredentials =
  | {
      readonly kind: 'key'
      readonly model: string
      /** The key, handed to `loopClawAgentOptions({ apiKey })`. */
      readonly apiKey: string
      /** The variable the key came from. */
      readonly keyVariable: 'LOOPZERO_API_KEY' | 'OPENROUTER_API_KEY'
    }
  | {
      readonly kind: 'subscription'
      readonly model: string
      /** The placeholder the product itself gives the SDK on a subscription route. */
      readonly apiKey: string
      readonly authHome: string
    }

type Environment = Readonly<Record<string, string | undefined>>

const SUBSCRIPTION_PREFIX = 'openai-chatgpt/'
const KEY_VARIABLES = ['LOOPZERO_API_KEY', 'OPENROUTER_API_KEY'] as const

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** True when `LOOPCLAW_MODEL` names a ChatGPT subscription route. */
export function isSubscriptionModel(env: Environment = process.env): boolean {
  return nonBlank(env.LOOPCLAW_MODEL)?.startsWith(SUBSCRIPTION_PREFIX) === true
}

/** The credentials, or undefined when the model or its credential is missing. */
export function liveModelCredentials(
  env: Environment = process.env,
): LiveModelCredentials | undefined {
  const model = nonBlank(env.LOOPCLAW_MODEL)
  if (model === undefined) return undefined
  if (model.startsWith(SUBSCRIPTION_PREFIX)) {
    const authHome = nonBlank(env.LOOPZERO_AUTH_HOME)
    return authHome === undefined
      ? undefined
      : { kind: 'subscription', model, apiKey: KEYLESS_MODEL_KEY, authHome }
  }
  for (const keyVariable of KEY_VARIABLES) {
    const apiKey = env[keyVariable]
    if (apiKey) return { kind: 'key', model, apiKey, keyVariable }
  }
  return undefined
}

/**
 * Fails a live check that was asked to run without a model, where skipping would read as a pass. The
 * message names what is missing for the model that was asked for.
 */
export function requireLiveModel(env: Environment = process.env): LiveModelCredentials {
  const credentials = liveModelCredentials(env)
  if (credentials !== undefined) return credentials
  if (nonBlank(env.LOOPCLAW_MODEL) === undefined) {
    throw new Error(
      'LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and a credential: LOOPZERO_API_KEY or OPENROUTER_API_KEY, or LOOPCLAW_MODEL=openai-chatgpt/<model> with LOOPZERO_AUTH_HOME',
    )
  }
  if (isSubscriptionModel(env)) {
    throw new Error(
      'LOOPCLAW_LIVE=1 with LOOPCLAW_MODEL=openai-chatgpt/<model> needs LOOPZERO_AUTH_HOME, the directory holding the login of `loopclaw login openai`',
    )
  }
  throw new Error(
    'LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY for this LOOPCLAW_MODEL',
  )
}

/**
 * Why a check on a profiled instance (`LOOPCLAW_PROFILE`) runs only on a key: the profile points
 * `LOOPZERO_AUTH_HOME` at its own directory and refuses one set from outside, so it cannot read the
 * subscription login.
 */
export const PROFILE_NEEDS_KEY =
  'a profiled instance keeps its own LOOPZERO_AUTH_HOME and cannot read a subscription login'

/**
 * For a check that runs only on a key, whatever `LOOPCLAW_MODEL` names: `reason` says why a
 * subscription login cannot serve it, and is part of the error when no key is set.
 */
export function requireLiveModelKey(
  reason: string,
  env: Environment = process.env,
): Extract<LiveModelCredentials, { kind: 'key' }> {
  const model = nonBlank(env.LOOPCLAW_MODEL)
  if (model === undefined) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  for (const keyVariable of KEY_VARIABLES) {
    const apiKey = env[keyVariable]
    if (apiKey) return { kind: 'key', model, apiKey, keyVariable }
  }
  throw new Error(
    `LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY for this check: ${reason}`,
  )
}

type KeyVariable = (typeof KEY_VARIABLES)[number]

/**
 * Why a check that needs a provider key skips on this run, or undefined when it runs. It skips only
 * when the run is on a subscription login (`LOOPCLAW_MODEL=openai-chatgpt/<model>`) and none of
 * `variables` is set: the live jobs run on the login and hold no key. A key-based run without its
 * key is never skipped here, so it reaches `requireLiveModelKey` and fails by name. `reason` says
 * why the login cannot serve the check.
 */
export function keyCheckSkipReason(
  reason: string,
  env: Environment = process.env,
  variables: readonly KeyVariable[] = KEY_VARIABLES,
): string | undefined {
  if (!isSubscriptionModel(env)) return undefined
  if (variables.some((name) => nonBlank(env[name]) !== undefined)) return undefined
  return `this check needs ${variables.join(' or ')} (${reason}), and this run is on a ChatGPT login (${nonBlank(env.LOOPCLAW_MODEL)!}) with none set`
}

/**
 * For a live file's `describe.skipIf`: true when `LOOPCLAW_LIVE=1` and `keyCheckSkipReason` names a
 * reason, which is printed once with the file's name so the skip is visible in the job's log.
 */
export function skipKeyCheck(
  file: string,
  reason: string,
  env: Environment = process.env,
  variables: readonly KeyVariable[] = KEY_VARIABLES,
): boolean {
  if (env.LOOPCLAW_LIVE !== '1') return false
  const why = keyCheckSkipReason(reason, env, variables)
  if (why === undefined) return false
  console.warn(`${file} skipped: ${why}`)
  return true
}

/**
 * For a check that needs something no ChatGPT login has, whatever variable is set (a priority tier,
 * a provider's second model): true on a live run on the login, printing the file and the need once.
 * A key-based run answers false, so the check still runs and fails as it did.
 */
export function skipOnSubscription(
  file: string,
  need: string,
  env: Environment = process.env,
): boolean {
  if (env.LOOPCLAW_LIVE !== '1' || !isSubscriptionModel(env)) return false
  console.warn(
    `${file} skipped: this check needs ${need}, and this run is on a ChatGPT login (${nonBlank(env.LOOPCLAW_MODEL)!})`,
  )
  return true
}

/**
 * The credential variables to hand a spawned instance or `chatSessions({ env })`: the key variables
 * that are set, or `LOOPZERO_AUTH_HOME` on a subscription model, so an instance given a fresh `HOME`
 * still finds the login. Never throws; an unset or empty variable is left out.
 */
export function liveModelEnv(env: Environment = process.env): Record<string, string> {
  if (isSubscriptionModel(env)) {
    const authHome = nonBlank(env.LOOPZERO_AUTH_HOME)
    return authHome === undefined ? {} : { LOOPZERO_AUTH_HOME: authHome }
  }
  const forwarded: Record<string, string> = {}
  for (const name of KEY_VARIABLES) {
    const value = env[name]
    if (value) forwarded[name] = value
  }
  return forwarded
}

/** The key values a check asserts never reach an output; empty on a subscription login. */
export function liveModelSecrets(env: Environment = process.env): string[] {
  if (isSubscriptionModel(env)) return []
  return KEY_VARIABLES.flatMap((name) => {
    const value = env[name]
    return value ? [value] : []
  })
}

/** A JWT, whole or cut, as the subscription login's access token is: what a check asserts never reaches an output. */
export const ACCESS_TOKEN_SHAPE = /eyJ[A-Za-z0-9_-]{10,}/

/**
 * Copy the subscription login from `LOOPZERO_AUTH_HOME` into `authHome`, the directory a profiled
 * instance reads it from (`<home>/.loopzero/profiles/<profile>`), with the modes the SDK requires.
 * Refuses a login that still holds its refresh token: a copy that renewed it would spend it for every
 * other holder, the owner's own login included. `.github/actions/chatgpt-login/login.mjs for-job` strips it.
 * Nothing here prints the login; a file that is not JSON is named without its content.
 */
export function copySubscriptionLogin(authHome: string, env: Environment = process.env): void {
  const source = nonBlank(env.LOOPZERO_AUTH_HOME)
  if (source === undefined) throw new Error('copySubscriptionLogin needs LOOPZERO_AUTH_HOME')
  const from = join(source, 'auth.json')
  const raw = readFileSync(from, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(`${from} is not a JSON login`)
  }
  const refresh =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as { refresh?: unknown }).refresh
      : undefined
  if (typeof refresh === 'string' && refresh !== '') {
    throw new Error(
      `${from} holds a refresh token; run node .github/actions/chatgpt-login/login.mjs for-job on its directory first, so no copy can renew it`,
    )
  }
  mkdirSync(authHome, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(authHome, 0o700)
  writeFileSync(join(authHome, 'auth.json'), raw, { mode: 0o600 })
}
