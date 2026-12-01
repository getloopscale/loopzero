import { existsSync } from 'node:fs'

import {
  authFilePath,
  CODEX_PROVIDER,
  loginWithDevice,
  logout,
  readStoredOAuth,
  type CredentialStoreConfig,
  type DeviceAuthProvider,
  type DeviceDeps,
  type PromptHooks,
} from 'loopzero-agents/auth'

import { LoopClawConfigError } from '../control-plane/errors.js'

/**
 * `loopclaw login` (OC-46): a subscription login, so `LOOPCLAW_MODEL=openai-chatgpt/<model>` runs on
 * a ChatGPT Plus or Pro plan with no API key. The device flow, the token exchange and the write are
 * the framework's (`loginWithDevice` with `CODEX_PROVIDER`); this module picks the provider and the
 * store, and refuses to replace a credential it was not told to replace.
 */

/**
 * The store the SDK's `openai-chatgpt` route reads its login from: `<home>/.loopzero/auth.json`, or
 * `LOOPZERO_AUTH_HOME`, which a LoopClaw profile points at its own directory. The SDK keeps this
 * store private (`providers/builtin/openai-chatgpt.ts`), so its three names are restated here.
 */
export function subscriptionCredentialStore(homeDir: string): CredentialStoreConfig {
  return { home: homeDir, dirName: '.loopzero', fileName: 'auth.json', homeEnvVar: 'LOOPZERO_AUTH_HOME' }
}

/** The providers `loopclaw login` signs in to, by the name the command takes. */
export const SUBSCRIPTION_PROVIDERS: Readonly<Record<string, DeviceAuthProvider>> = { openai: CODEX_PROVIDER }

/** The provider `loopclaw login` uses when none is named. */
export const DEFAULT_SUBSCRIPTION_PROVIDER = 'openai'

type Env = Record<string, string | undefined>

export interface SubscriptionLoginInput {
  readonly provider: string
  readonly homeDir: string
  readonly env: Env
  /** Replace a credential already in the store. */
  readonly overwrite: boolean
  /** Shows the code and the address the person opens on another device. */
  readonly hooks: PromptHooks
  /** Test seam: the HTTP and clock effects of the device flow. */
  readonly deps?: Partial<DeviceDeps>
  /** Test seam: the providers by name; `SUBSCRIPTION_PROVIDERS` by default. */
  readonly providers?: Readonly<Record<string, DeviceAuthProvider>>
}

export interface SubscriptionLoginResult {
  readonly provider: string
  readonly path: string
  readonly accountId?: string
}

/** Run the provider's device login and keep the tokens where the subscription route reads them. Returns no token. */
export async function subscriptionLogin(input: SubscriptionLoginInput): Promise<SubscriptionLoginResult> {
  const providers = input.providers ?? SUBSCRIPTION_PROVIDERS
  const provider = providers[input.provider]
  if (provider === undefined) {
    throw new LoopClawConfigError(
      `loopclaw login: no subscription login for "${input.provider}"; expected one of ${Object.keys(providers).join(', ')}`,
    )
  }
  const method = provider.methods.find((candidate) => candidate.type === 'oauth')
  if (method === undefined) {
    throw new LoopClawConfigError(`loopclaw login: provider "${input.provider}" offers no device login`)
  }
  const store = subscriptionCredentialStore(input.homeDir)
  const target = authFilePath(store, input.env)
  if (!input.overwrite && existsSync(target)) {
    throw new LoopClawConfigError(
      `loopclaw login: a credential already exists at ${target}; run loopclaw logout first, or pass --force to replace it`,
    )
  }
  const result = await loginWithDevice(provider, method, store, input.hooks, {
    env: input.env,
    ...(input.deps === undefined ? {} : { deps: input.deps }),
  })
  return { provider: provider.name, ...result }
}

/** Remove the stored login. `true` when there was one. */
export function subscriptionLogout(homeDir: string, env: Env): { readonly removed: boolean; readonly path: string } {
  const store = subscriptionCredentialStore(homeDir)
  return { removed: logout(store, env), path: authFilePath(store, env) }
}

/** What the store holds, without any token: none, an API key, or a login with its account and expiry. */
export type SubscriptionLoginStatus =
  | { readonly state: 'none'; readonly path: string }
  | { readonly state: 'api-key'; readonly path: string }
  | { readonly state: 'oauth'; readonly path: string; readonly provider: string; readonly accountId?: string; readonly expiresAt: Date }

export function subscriptionLoginStatus(homeDir: string, env: Env): SubscriptionLoginStatus {
  const store = subscriptionCredentialStore(homeDir)
  const path = authFilePath(store, env)
  if (!existsSync(path)) return { state: 'none', path }
  const stored = readStoredOAuth(store, env)
  if (stored === undefined) return { state: 'api-key', path }
  return {
    state: 'oauth',
    path,
    provider: stored.provider,
    ...(stored.account_id === undefined ? {} : { accountId: stored.account_id }),
    expiresAt: new Date(stored.expires),
  }
}
