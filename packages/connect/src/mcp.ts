import { ConnectionProviderError } from './errors.js'
import { oauthProvider } from './oauth.js'
import { type ConnectionCredentials, type ConnectionProvider, secureUrl } from './provider.js'
import { discoverSignIn, type McpProviderOptions, type SignIn, trimmed } from './sign-in.js'

/**
 * An account at a remote MCP server that says where to sign in, as the MCP specification asks: the server
 * is read for its authorization server, and the app registers itself there unless `client` is given. Only
 * the server's address is needed.
 *
 * Besides the provider's own codes, `connect_error` can be `no_sign_in` (the server publishes none),
 * `client_required` (it takes no new apps, so `client` has to be given), `no_pkce`, `unsafe_address` or
 * `wrong_issuer`.
 */
export function mcpProvider(options: McpProviderOptions): ConnectionProvider {
  const url = secureUrl(options.url, 'url')

  const oauthAt = (signIn: SignIn): ConnectionProvider =>
    oauthProvider({
      ...signIn,
      scopes: signIn.scope === '' ? [] : [signIn.scope],
      mcpUrl: url,
      resource: url,
      authorizationParams: options.authorizationParams ?? {},
      ...(options.fetch && { fetch: options.fetch }),
    })
  const signInOf = (kept: ConnectionCredentials): SignIn => {
    const { accessToken: _access, refreshToken: _refresh, expiresAt: _end, ...rest } = kept
    const { codeVerifier: _verifier, ...signIn } = rest
    return signIn as SignIn
  }

  return {
    async start(start) {
      const signIn = await discoverSignIn(start, options)
      const { url: page, pending } = await oauthAt(signIn).start(start)
      return { url: page, pending: { ...signIn, ...pending } }
    },
    async finish(finish) {
      const signIn = signInOf(finish.pending)
      const from = finish.params.get('iss')
      if (from !== null && trimmed(from) !== trimmed(signIn.issuer)) {
        throw new ConnectionProviderError(finish.provider, 'wrong_issuer')
      }
      return { ...signIn, ...(await oauthAt(signIn).finish(finish)) }
    },
    async refresh(provider, credentials) {
      const signIn = signInOf(credentials)
      return { ...signIn, ...(await oauthAt(signIn).refresh?.(provider, credentials)) }
    },
    async revoke(provider, credentials) {
      await oauthAt(signInOf(credentials)).revoke?.(provider, credentials)
    },
    server: ({ accessToken }) => ({
      type: 'http',
      url,
      headers: { Authorization: `Bearer ${String(accessToken)}` },
    }),
  }
}
