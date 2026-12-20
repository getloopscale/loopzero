/**
 * Which model the A2A live test runs: `LIVE_MODEL` trimmed, or the default when it is unset, empty
 * or whitespace (B-407, B-415). The live-model CI job sets one `LIVE_MODEL` for every step, and the
 * framework's preflight and live suite resolve it through `.github/actions/live-model/live-model.mjs`. LoopCode reaches
 * loopzero only through published entry points, so the rule is restated here; a root loopzero test
 * (`tests/unit/every-live-step-resolves-the-same-model.test.ts`) pins the two equal, case for case.
 *
 * The default runs on a ChatGPT login (`openai-chatgpt/`) read from `LOOPZERO_AUTH_HOME`.
 *
 * @public Read by that root test, outside this workspace.
 */
export const DEFAULT_LIVE_MODEL = 'openai-chatgpt/gpt-5.6-luna'

const SUBSCRIPTION_PREFIX = 'openai-chatgpt/'

/** The variable that names the directory holding the login's `auth.json`. */
const LOGIN_HOME_VARIABLE = 'LOOPZERO_AUTH_HOME'

export function resolveLiveModel(env: Record<string, string | undefined>): string {
  const configured = (env.LIVE_MODEL ?? '').trim()
  return configured === '' ? DEFAULT_LIVE_MODEL : configured
}

export function isSubscriptionModel(model: string): boolean {
  return model.startsWith(SUBSCRIPTION_PREFIX)
}

/**
 * The variables that hold the credential of the job's model: the login's directory on the
 * subscription route, `keyNames` otherwise.
 */
export function liveCredentialNames(
  env: Record<string, string | undefined>,
  keyNames: readonly string[],
): readonly string[] {
  return isSubscriptionModel(resolveLiveModel(env)) ? [LOGIN_HOME_VARIABLE] : keyNames
}

/**
 * The model id the SDK is given. The SDK reads a bare `google/` prefix as the Google provider, so an
 * OpenRouter key sent with it is refused. When the selected key is the OpenRouter one, the id is
 * prefixed `openrouter/` to route it there.
 */
export function resolveSdkLiveModel(model: string, keyName: string): string {
  return keyName === 'OPENROUTER_API_KEY' && !model.startsWith('openrouter/')
    ? `openrouter/${model}`
    : model
}
