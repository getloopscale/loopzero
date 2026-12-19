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
export function liveModelCredentials(env: Environment = process.env): LiveModelCredentials | undefined {
  const model = nonBlank(env.LOOPCLAW_MODEL)
  if (model === undefined) return undefined
  if (model.startsWith(SUBSCRIPTION_PREFIX)) {
    const authHome = nonBlank(env.LOOPZERO_AUTH_HOME)
    return authHome === undefined ? undefined : { kind: 'subscription', model, apiKey: KEYLESS_MODEL_KEY, authHome }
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
  throw new Error('LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY for this LOOPCLAW_MODEL')
}

/**
 * Why a check on a profiled instance (`LOOPCLAW_PROFILE`) runs only on a key: the profile points
 * `LOOPZERO_AUTH_HOME` at its own directory and refuses one set from outside, so it cannot read the
 * subscription login.
 */
export const PROFILE_NEEDS_KEY = 'a profiled instance keeps its own LOOPZERO_AUTH_HOME and cannot read a subscription login'

/**
 * For a check that runs only on a key, whatever `LOOPCLAW_MODEL` names: `reason` says why a
 * subscription login cannot serve it, and is part of the error when no key is set.
 */
export function requireLiveModelKey(reason: string, env: Environment = process.env): Extract<LiveModelCredentials, { kind: 'key' }> {
  const model = nonBlank(env.LOOPCLAW_MODEL)
  if (model === undefined) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL')
  for (const keyVariable of KEY_VARIABLES) {
    const apiKey = env[keyVariable]
    if (apiKey) return { kind: 'key', model, apiKey, keyVariable }
  }
  throw new Error(`LOOPCLAW_LIVE=1 needs LOOPZERO_API_KEY or OPENROUTER_API_KEY for this check: ${reason}`)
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
