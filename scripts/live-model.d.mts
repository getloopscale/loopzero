/**
 * Types for `live-model.mjs`, so the root tests and the `loopzero-agents` live files import it
 * without a suppression. The script stays `.mjs` because the CI step runs the preflight that imports
 * it through plain `node`, with no build in front of it.
 */

/** The model the live jobs run when `LIVE_MODEL` is unset, empty or whitespace. */
export const DEFAULT_LIVE_MODEL: string

/** The SDK route that runs on a ChatGPT login instead of an API key. */
export const SUBSCRIPTION_PREFIX: string

/** The variable that names the directory holding the login's `auth.json`. */
export const LOGIN_HOME_VARIABLE: string

/** `env.LIVE_MODEL` trimmed, or `DEFAULT_LIVE_MODEL` when that leaves nothing. */
export function resolveLiveModel(env: Record<string, string | undefined>): string

/** True when `model` runs on the ChatGPT login (`openai-chatgpt/<model>`). */
export function isSubscriptionModel(model: string): boolean

/** `resolveLiveModel`; a subscription id is kept, any other is prefixed `openrouter/` unless it already is. */
export function resolveSdkLiveModel(env: Record<string, string | undefined>): string

/** `LOOPZERO_AUTH_HOME` alone on the subscription route, `keyNames` otherwise. */
export function liveCredentialNames(
  env: Record<string, string | undefined>,
  keyNames: readonly string[],
): readonly string[]
