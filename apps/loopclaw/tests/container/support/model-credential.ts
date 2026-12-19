import { KEYLESS_MODEL_KEY } from 'loopzero-agents/auth'

import { ACCESS_TOKEN_SHAPE, isSubscriptionModel } from '../../live/support/live-model.js'
import type { Docker } from './docker.js'

/** Where a container finds the subscription login: the job's login directory, mounted read-only. */
export const CONTAINER_AUTH_HOME = '/run/loopzero-auth'

/** The variable a container's onboarding reads the keyless placeholder from on a subscription. */
const KEYLESS_VARIABLE = 'LOOPCLAW_KEYLESS_KEY'

/**
 * How the model's credential reaches a container (B-374). On a key, `OPENROUTER_API_KEY` is passed
 * by name. On a ChatGPT login (`LOOPCLAW_MODEL=openai-chatgpt/<model>`, as the CI job runs), the
 * directory in `LOOPZERO_AUTH_HOME` is mounted read-only and named by `LOOPZERO_AUTH_HOME` inside, and
 * onboarding is given the keyless placeholder the product uses on that route. The job's login holds
 * no refresh token (`.github/actions/chatgpt-login/login.mjs for-job`), so nothing in a container can renew it.
 */
export interface ContainerModel {
  readonly kind: 'key' | 'subscription'
  /** `docker run` arguments that hand the container the model and its credential. */
  readonly runArgs: readonly string[]
  /** `docker run` arguments for a container configured by file: the login's mount, nothing on a key. */
  readonly loginArgs: readonly string[]
  /** The variable `loopclaw onboard --api-key-env` names inside the container. */
  readonly keyVariable: string
  /** The `OPENROUTER_API_KEY` line of a configuration written by hand, or none on a subscription. */
  readonly configLines: readonly string[]
  /** The commands whose captured output carried the credential, by label. */
  leaks(docker: Docker): string[]
}

/** Fails naming what is missing, rather than skipping: LOOPCLAW_CONTAINER=1 means run. */
export function containerModel(env: Readonly<Record<string, string | undefined>> = process.env): ContainerModel {
  const model = (env.LOOPCLAW_MODEL ?? '').trim()
  if (model === '') throw new Error('LOOPCLAW_CONTAINER=1 needs LOOPCLAW_MODEL')
  if (isSubscriptionModel(env)) {
    const authHome = (env.LOOPZERO_AUTH_HOME ?? '').trim()
    if (authHome === '') throw new Error('LOOPCLAW_CONTAINER=1 with LOOPCLAW_MODEL=openai-chatgpt/<model> needs LOOPZERO_AUTH_HOME, the directory holding the login')
    const loginArgs = ['-v', `${authHome}:${CONTAINER_AUTH_HOME}:ro`, '-e', `LOOPZERO_AUTH_HOME=${CONTAINER_AUTH_HOME}`]
    return {
      kind: 'subscription',
      runArgs: ['-e', 'LOOPCLAW_MODEL', ...loginArgs, '-e', `${KEYLESS_VARIABLE}=${KEYLESS_MODEL_KEY}`],
      loginArgs,
      keyVariable: KEYLESS_VARIABLE,
      configLines: [],
      leaks: (docker) => docker.leaksMatching(ACCESS_TOKEN_SHAPE),
    }
  }
  const key = env.OPENROUTER_API_KEY
  if (!key) throw new Error('LOOPCLAW_CONTAINER=1 needs OPENROUTER_API_KEY')
  return {
    kind: 'key',
    runArgs: ['-e', 'LOOPCLAW_MODEL', '-e', 'OPENROUTER_API_KEY'],
    loginArgs: [],
    keyVariable: 'OPENROUTER_API_KEY',
    configLines: [`OPENROUTER_API_KEY="${key}"`],
    leaks: (docker) => docker.leaks(key),
  }
}
