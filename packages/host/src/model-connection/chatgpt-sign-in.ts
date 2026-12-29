import { homedir } from 'node:os'

import {
  type CredentialStoreConfig,
  CODEX_PROVIDER,
  loginWithDevice,
  readStoredOAuth,
} from 'loopzero-agents/auth'
import { resolveCredential } from 'loopzero-sdk/auth'

/** A sign-in in progress, or the reason the last one ended without an account. */
export interface SignIn {
  code?: { url: string; userCode: string }
  problem?: string
  readonly stop: AbortController
}

/** Where the SDK looks for the ChatGPT sign-in, so one made with `loopzero auth login` counts too. */
const store = (): CredentialStoreConfig => ({
  home: homedir(),
  dirName: '.loopzero',
  fileName: 'auth.json',
  homeEnvVar: 'LOOPZERO_AUTH_HOME',
})

export function chatGptSignIn(): ReturnType<typeof readStoredOAuth> {
  const stored = readStoredOAuth(store(), process.env)
  return stored?.provider === CODEX_PROVIDER.name ? stored : undefined
}

export const hasChatGpt = (): boolean => chatGptSignIn() !== undefined

export async function chatGptToken(): Promise<string> {
  const credential = await resolveCredential({
    provider: CODEX_PROVIDER.name,
    store: store(),
    oauth: CODEX_PROVIDER.oauth,
    env: process.env,
  })
  if (credential === undefined) throw new Error('Nobody is signed in to ChatGPT.')
  return credential.apiKey
}

/**
 * Run the device sign-in of `signIn`. Resolves once it has a code to show, or a problem. `onSignedIn`
 * does not run for one that was stopped, or replaced by a newer one.
 */
export async function signInToChatGpt(
  signIn: SignIn,
  onSignedIn: () => Promise<void>,
): Promise<void> {
  const method = CODEX_PROVIDER.methods.find((one) => one.type === 'oauth')
  if (method === undefined) throw new Error('loopzero-agents has no ChatGPT sign-in.')
  const { signal } = signIn.stop
  const stoppable: typeof fetch = (input, init) => fetch(input, { ...init, signal })
  await new Promise<void>((resolve) => {
    const onPrompt = (prompt: { userCode: string; verificationUri: string }): void => {
      signIn.code = { url: prompt.verificationUri, userCode: prompt.userCode }
      resolve()
    }
    const options = { env: process.env, deps: { fetch: stoppable } }
    loginWithDevice(CODEX_PROVIDER, method, store(), { onPrompt }, options)
      .then(() => (signal.aborted ? undefined : onSignedIn()))
      .then(resolve)
      .catch((error: unknown) => {
        // A newer sign-in, or the person, ended this one.
        if (!signal.aborted) {
          delete signIn.code
          signIn.problem = error instanceof Error ? error.message : String(error)
        }
        resolve()
      })
  })
}
