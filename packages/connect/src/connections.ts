import { setTimeout as sleep } from 'node:timers/promises'

import { decrypt, encrypt, generateOAuthState } from 'loopzero/server/auth'

import { ConnectionProviderError, ConnectionRequiredError } from './errors.js'
import type { ConnectionCredentials, ConnectionProvider, ConnectionServer } from './provider.js'
import type { ConnectionStore, StoredConnection } from './store.js'

export interface ConnectionsOptions {
  /** By the name used in the routes, in errors and as the MCP server's name in the agent. */
  readonly providers: Readonly<Record<string, ConnectionProvider>>
  readonly store: ConnectionStore
  /** Encrypts the credentials in the store. At least 32 characters. Changing it disconnects everyone. */
  readonly secret: string
}

export interface ConnectionToolsOptions {
  /** The user this run is for, as the server identified them. Never a value the model or the body chose. */
  readonly userId: string
  /** Default: every provider. */
  readonly providers?: readonly string[]
}

export interface ConnectionStatus {
  readonly provider: string
  readonly connected: boolean
  /** Milliseconds since the epoch. */
  readonly connectedAt?: number
}

export interface Connections {
  /** Every provider, and whether the user connected it. */
  list(userId: string): Promise<ConnectionStatus[]>
  /**
   * The providers' MCP servers with this user's access, for an agent's `mcpServers`. Throws a
   * {@link ConnectionRequiredError} for a provider the user has to connect.
   */
  connectionTools(options: ConnectionToolsOptions): Promise<Record<string, ConnectionServer>>
  /** Forget the user's credentials, and then revoke them at a provider that can. */
  disconnect(userId: string, provider: string): Promise<void>
  /** The page where the user grants access. The routes of `createConnectHandler` call this. */
  start(start: {
    userId: string
    provider: string
    redirectUri: string
    returnTo: string
  }): Promise<string>
  /** Save what the provider granted. `undefined` when `state` is unknown, used, late or someone else's. */
  finish(finish: {
    userId: string
    provider: string
    redirectUri: string
    params: URLSearchParams
  }): Promise<{ returnTo: string; error?: ConnectionProviderError } | undefined>
}

const ATTEMPT_MS = 10 * 60_000
/** A token that ends sooner than this is refreshed, so that it lasts through the run. */
const REFRESH_BEFORE_MS = 5 * 60_000
/** Longer than a request to the provider can take. */
const HOLD_MS = 15_000
const PROVIDER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

/** The accounts users connect, and the tools they give an agent. */
// eslint-disable-next-line max-lines-per-function -- one closure over the providers, the store and the secret
export function defineConnections({ providers, store, secret }: ConnectionsOptions): Connections {
  const byName = new Map(Object.entries(providers))
  for (const name of byName.keys()) {
    if (!PROVIDER_NAME.test(name)) {
      throw new TypeError(`A provider name is lowercase letters, digits, - and _, got "${name}"`)
    }
  }
  if (secret.length < 32) throw new TypeError('secret must have at least 32 characters')

  const providerOf = (name: string): ConnectionProvider => {
    const provider = byName.get(name)
    if (provider === undefined) throw new TypeError(`No provider "${name}" in defineConnections`)
    return provider
  }
  // The user and the provider are sealed with the credentials, so a row copied to another user's key in
  // the database does not open.
  const seal = (userId: string, provider: string, value: ConnectionCredentials) =>
    encrypt({ userId, provider, value }, secret)
  const unseal = async (row: { userId: string; provider: string; sealed: string }) => {
    const opened = await decrypt<{
      userId: string
      provider: string
      value: ConnectionCredentials
    }>(row.sealed, secret)
    const same = opened?.userId === row.userId && opened.provider === row.provider
    return same ? opened.value : undefined
  }

  /** The caller holds the connection. */
  const refresh = async (
    held: StoredConnection,
    credentials: ConnectionCredentials,
  ): Promise<ConnectionCredentials> => {
    const { userId, provider: name, sealed } = held
    const provider = providerOf(name)
    try {
      if (!provider.refresh) throw new ConnectionProviderError(name, 'invalid_grant')
      const next = await provider.refresh(name, credentials)
      await store.replaceSealed(userId, name, sealed, await seal(userId, name, next))
      return next
    } catch (error) {
      if (error instanceof ConnectionProviderError && error.code === 'invalid_grant') {
        await store.deleteConnection(userId, name, sealed)
        throw new ConnectionRequiredError(name, 'expired')
      }
      await store.releaseConnection(userId, name)
      throw error
    }
  }
  const credentialsOf = async (userId: string, name: string): Promise<ConnectionCredentials> => {
    for (;;) {
      const stored = await store.getConnection(userId, name)
      if (stored === undefined) throw new ConnectionRequiredError(name, 'missing')
      const credentials = await unseal(stored)
      if (credentials === undefined) throw new ConnectionRequiredError(name, 'unreadable')
      const { expiresAt = Infinity } = credentials
      if (expiresAt - REFRESH_BEFORE_MS > Date.now()) return credentials

      // A refresh token is often good for one use, so only one caller may spend it.
      const now = Date.now()
      const held = await store.holdConnection(userId, name, now, now + HOLD_MS)
      if (held?.sealed === stored.sealed) return await refresh(held, credentials)
      if (held) await store.releaseConnection(userId, name)
      else await sleep(100)
    }
  }

  return {
    async list(userId) {
      const connected = new Map(
        (await store.listConnections(userId)).map((one) => [one.provider, one.connectedAt]),
      )
      return [...byName.keys()].map((provider) => {
        const connectedAt = connected.get(provider)
        return connectedAt === undefined
          ? { provider, connected: false }
          : { provider, connected: true, connectedAt }
      })
    },
    async connectionTools({ userId, providers: names = [...byName.keys()] }) {
      const servers = names.map(async (name) => {
        const provider = providerOf(name)
        return [name, provider.server(await credentialsOf(userId, name))] as const
      })
      return Object.fromEntries(await Promise.all(servers))
    },
    async disconnect(userId, name) {
      const provider = providerOf(name)
      const stored = await store.getConnection(userId, name)
      if (stored === undefined) return
      await store.deleteConnection(userId, name)
      const credentials = await unseal(stored)
      if (credentials) await provider.revoke?.(name, credentials)
    },
    async start({ userId, provider, redirectUri, returnTo }) {
      const state = generateOAuthState()
      const started = await providerOf(provider).start({ provider, userId, redirectUri, state })
      await store.saveAttempt({
        state,
        userId,
        provider,
        sealed: await seal(userId, provider, started.pending),
        returnTo,
        expiresAt: Date.now() + ATTEMPT_MS,
      })
      return started.url
    },
    async finish({ userId, provider: name, redirectUri, params }) {
      const attempt = await store.takeAttempt(params.get('state') ?? '')
      if (attempt === undefined || attempt.expiresAt < Date.now()) return undefined
      // Someone who sends another person the link back from their own consent would otherwise have
      // that person's agent work on their account.
      if (attempt.userId !== userId || attempt.provider !== name) return undefined
      const pending = await unseal(attempt)
      if (pending === undefined) return undefined

      const { returnTo } = attempt
      try {
        const refused = params.get('error')
        if (refused !== null) throw new ConnectionProviderError(name, refused.slice(0, 64))
        const finished = { provider: name, userId, redirectUri, params, pending }
        const credentials = await providerOf(name).finish(finished)
        const sealed = await seal(userId, name, credentials)
        await store.saveConnection({ userId, provider: name, sealed, connectedAt: Date.now() })
        return { returnTo }
      } catch (error) {
        if (error instanceof ConnectionProviderError) return { returnTo, error }
        throw error
      }
    },
  }
}
