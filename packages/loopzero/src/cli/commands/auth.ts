/**
 * `loopzero auth login <provider>`, `loopzero auth status` and `loopzero auth logout`.
 *
 * A subscription sign-in, so an agent can run on a plan the person already pays for, with no API
 * key. The device flow, the token exchange and the write belong to the framework packages: `loginWithDevice` with `CODEX_PROVIDER` from `loopzero-agents/auth`,
 * which runs `openaiDeviceLogin` from `loopzero-sdk/auth`. This module picks the provider and the
 * store, prints what the person must do, and refuses to replace a credential it was not told to.
 *
 * The store is the one the SDK's subscription route reads: `LOOPZERO_AUTH_HOME` when set (which
 * `auth.dir` in `loopzero.config.ts` sets when the environment does not), `~/.loopzero` otherwise,
 * with the credential in `auth.json`. Nothing here prints a token.
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'

import {
  authFilePath,
  CODEX_PROVIDER,
  loginWithDevice,
  logout,
  readAuthFile,
  type CredentialStoreConfig,
  type DeviceAuthProvider,
  type DeviceDeps,
} from 'loopzero-agents/auth'

type Env = Record<string, string | undefined>

/** The providers `loopzero auth login` signs in to, by the name the command takes. */
export const AUTH_LOGIN_PROVIDERS: Readonly<Record<string, DeviceAuthProvider>> = Object.freeze({
  openai: CODEX_PROVIDER,
})

/** `loopzero auth login` was given a provider it has no sign-in for. */
export class UnknownAuthProviderError extends Error {
  override readonly name = 'UnknownAuthProviderError'
  readonly provider: string
  readonly supported: readonly string[]

  constructor(provider: string, supported: readonly string[]) {
    super(
      provider.length === 0
        ? `loopzero auth login needs a provider. Supported: ${supported.join(', ')}.`
        : `loopzero auth login: no sign-in for provider "${provider}". Supported: ${supported.join(', ')}.`,
    )
    this.provider = provider
    this.supported = supported
  }
}

/** A credential is already stored where `loopzero auth login` would write. */
export class CredentialAlreadyStoredError extends Error {
  override readonly name = 'CredentialAlreadyStoredError'
  readonly path: string

  constructor(path: string) {
    super(
      `loopzero auth login: a credential is already stored at ${path}. ` +
        'Run `loopzero auth logout` first, or pass --force to replace it.',
    )
    this.path = path
  }
}

/**
 * The credential store the SDK's subscription route reads: `<home>/.loopzero/auth.json`, or
 * `<LOOPZERO_AUTH_HOME>/auth.json`. The SDK keeps its own copy of this config private, so the three
 * names are restated here.
 */
export function authCredentialStore(home: string = homedir()): CredentialStoreConfig {
  return { home, dirName: '.loopzero', fileName: 'auth.json', homeEnvVar: 'LOOPZERO_AUTH_HOME' }
}

interface AuthIo {
  /** The environment the store path is resolved against. Defaults to `process.env`. */
  env?: Env
  /** The home directory the default store sits under. Defaults to `os.homedir()`. */
  home?: string
  /** Receives each line of output. */
  print: (line: string) => void
}

interface AuthLoginOptions extends AuthIo {
  provider: string
  /** Replace a credential already in the store. */
  force?: boolean
  /** Test seam: the providers by name; {@link AUTH_LOGIN_PROVIDERS} by default. */
  providers?: Readonly<Record<string, DeviceAuthProvider>>
  /** Test seam: the HTTP and clock effects of the device flow. */
  deps?: Partial<DeviceDeps>
}

/** Run the provider's device login and store the credential. Returns where it went; never a token. */
export async function authLoginCommand(
  options: AuthLoginOptions,
): Promise<{ provider: string; path: string; accountId?: string }> {
  const providers = options.providers ?? AUTH_LOGIN_PROVIDERS
  // `hasOwn`, not a bare index: `providers['constructor']` is a function every object inherits.
  const provider = Object.hasOwn(providers, options.provider)
    ? providers[options.provider]
    : undefined
  if (provider === undefined) {
    throw new UnknownAuthProviderError(options.provider, Object.keys(providers))
  }
  const method = provider.methods.find((candidate) => candidate.type === 'oauth')
  if (method === undefined) {
    throw new UnknownAuthProviderError(options.provider, Object.keys(providers))
  }
  const env = options.env ?? process.env
  const store = authCredentialStore(options.home)
  const target = authFilePath(store, env)
  if (options.force !== true && existsSync(target)) {
    throw new CredentialAlreadyStoredError(target)
  }

  const { print } = options
  const { path, accountId } = await loginWithDevice(
    provider,
    method,
    store,
    {
      onPrompt: ({ userCode, verificationUri }) => {
        print(`  Open ${verificationUri} and enter the code ${userCode}`)
        print('  Waiting for you to approve the sign-in...')
      },
    },
    { env, ...(options.deps === undefined ? {} : { deps: options.deps }) },
  )
  const account = accountId === undefined ? '' : ` (account ${accountId})`
  print(`  ✓ Signed in to ${options.provider}${account}. Credential stored at ${path}`)
  return accountId === undefined
    ? { provider: options.provider, path }
    : { provider: options.provider, path, accountId }
}

interface AuthStatusOptions extends AuthIo {
  /** The clock the expiry is compared against. Defaults to `Date.now`. */
  now?: () => number
}

/**
 * Print which provider is signed in, the credential kind and when the access token expires.
 * Returns 0 when a credential is stored and 1 when none is, so a script can branch on it.
 */
export function authStatusCommand(options: AuthStatusOptions): 0 | 1 {
  const env = options.env ?? process.env
  const store = authCredentialStore(options.home)
  const path = authFilePath(store, env)
  const stored = readAuthFile(store, env)
  if (stored === undefined) {
    options.print(`  Not signed in. No credential at ${path}`)
    return 1
  }
  if (stored.type !== 'oauth') {
    options.print(`  ${stored.provider ?? 'unknown provider'}: API key stored at ${path}`)
    return 0
  }
  const now = (options.now ?? Date.now)()
  const expiry = new Date(stored.expires).toISOString()
  const state = stored.expires <= now ? `expired at ${expiry}` : `expires at ${expiry}`
  const account = stored.account_id === undefined ? '' : `, account ${stored.account_id}`
  const refresh = stored.refresh === undefined ? ', no refresh token' : ''
  options.print(`  ${stored.provider}: signed in${account}; access token ${state}${refresh}`)
  options.print(`  Store: ${path}`)
  return 0
}

/** Remove the stored credential, saying where it was or that there was none. */
export function authLogoutCommand(options: AuthIo): void {
  const env = options.env ?? process.env
  const store = authCredentialStore(options.home)
  const path = authFilePath(store, env)
  if (logout(store, env)) {
    options.print(`  ✓ Signed out. Removed ${path}`)
    return
  }
  options.print(`  No credential stored at ${path}`)
}
