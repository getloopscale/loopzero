/**
 * The one rule for which model the live jobs run (B-415, CX-3): `LIVE_MODEL` trimmed, or
 * `DEFAULT_LIVE_MODEL` when it is unset, empty or whitespace. The preflight and the
 * `loopzero-agents` live files read it from here, so the job's single `LIVE_MODEL` is one model in
 * every step. LoopCode restates it beside its own live test, and a root test pins the two equal.
 *
 * The default runs on the owner's ChatGPT login (`openai-chatgpt/`), not on an OpenRouter key: the
 * key's monthly limit ran out on 2026-12-19. gpt-5.4 and gpt-5.5 answer `model_not_found` on that
 * account; gpt-5.6-luna answers (measured 2026-12-19).
 */

export const DEFAULT_LIVE_MODEL = 'openai-chatgpt/gpt-5.6-luna'

/** The SDK route that runs on a ChatGPT login read from `LOOPZERO_AUTH_HOME`, with no API key. */
export const SUBSCRIPTION_PREFIX = 'openai-chatgpt/'

/** The variable that names the directory holding the login's `auth.json`. */
export const LOGIN_HOME_VARIABLE = 'LOOPZERO_AUTH_HOME'

/**
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function resolveLiveModel(env) {
  const configured = (env.LIVE_MODEL ?? '').trim()
  return configured === '' ? DEFAULT_LIVE_MODEL : configured
}

/**
 * @param {string} model
 * @returns {boolean}
 */
export function isSubscriptionModel(model) {
  return model.startsWith(SUBSCRIPTION_PREFIX)
}

/**
 * The model id the SDK is given. A subscription id is kept: the SDK routes it to the ChatGPT
 * backend. Any other `LIVE_MODEL` is an OpenRouter API id (`google/gemini-3.1-flash-lite`, for one),
 * and the SDK reads a bare `google/` prefix as the Google provider, which refuses the OpenRouter key
 * with HTTP 400, so it gets the explicit `openrouter/` prefix. An id that already carries it is kept.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function resolveSdkLiveModel(env) {
  const model = resolveLiveModel(env)
  return isSubscriptionModel(model) || model.startsWith('openrouter/')
    ? model
    : `openrouter/${model}`
}

/**
 * The variables that hold the credential of the job's model: the login's directory on the
 * subscription route, `keyNames` otherwise. The live-suite guards require one of them to be set.
 *
 * @param {Record<string, string | undefined>} env
 * @param {readonly string[]} keyNames
 * @returns {readonly string[]}
 */
export function liveCredentialNames(env, keyNames) {
  return isSubscriptionModel(resolveLiveModel(env)) ? [LOGIN_HOME_VARIABLE] : keyNames
}
