/**
 * The one place the live suite decides which credential the job's model runs on (B-415): the
 * ChatGPT login in `LOOPZERO_AUTH_HOME` on the `openai-chatgpt/` route, where the SDK is given the
 * keyless placeholder, or the first provider key in `LIVE_KEY_NAMES` on any other model. A file that
 * chose its own key could send the subscription model an OpenRouter key, or skip green on a job that
 * holds only the login.
 */
import {
  isSubscriptionModel,
  liveCredentialNames,
  resolveLiveModel,
} from '../../../../.github/actions/live-model/live-model.mjs'
import { KEYLESS_MODEL_KEY } from '../../src/auth/route-credential.js'

import { LIVE_KEY_NAMES } from './require-provider-key.js'

type Env = Record<string, string | undefined>

/** True when the job's model runs on the ChatGPT login (`openai-chatgpt/`), with no provider key. */
export function jobRunsOnLogin(env: Env = process.env): boolean {
  return isSubscriptionModel(resolveLiveModel(env))
}

/** The variables that hold the job model's credential, in the order they are tried. */
export function credentialNames(env: Env = process.env): readonly string[] {
  return liveCredentialNames(env, LIVE_KEY_NAMES)
}

/** True when one of `credentialNames` is set: the live files skip without it. */
export function hasLiveCredential(env: Env = process.env): boolean {
  return credentialNames(env).some((name) => (env[name]?.trim() ?? '') !== '')
}

/** The NAME of the variable the credential comes from, for the log; never its value. */
export function liveCredentialName(env: Env = process.env): string {
  const names = credentialNames(env)
  const name = names.find((n) => (env[n]?.trim() ?? '') !== '')
  if (name === undefined)
    throw new Error(`no credential present: none of ${names.join(', ')} is set`)
  return name
}

/** The key the SDK is given: the keyless placeholder on the subscription route, the provider key otherwise. */
export function liveApiKey(env: Env = process.env): string {
  const name = liveCredentialName(env)
  return jobRunsOnLogin(env) ? KEYLESS_MODEL_KEY : (env[name]?.trim() ?? '')
}
