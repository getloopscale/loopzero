import { generatePkceChallenge } from 'loopzero/server/auth'

import { ConnectionProviderError } from './errors.js'
import {
  type ConnectionCredentials,
  type ConnectionProvider,
  requestJson,
  secureUrl,
} from './provider.js'

export interface OAuthProviderOptions {
  readonly authorizationUrl: string
  readonly tokenUrl: string
  /** RFC 7009. Absent: disconnecting forgets the tokens here and leaves the grant at the provider. */
  readonly revocationUrl?: string
  readonly clientId: string
  /** Absent for a public client, which PKCE protects. */
  readonly clientSecret?: string
  /** How the secret is sent: in the body (the default) or in an `Authorization: Basic` header. */
  readonly clientAuthentication?: 'body' | 'basic'
  readonly scopes?: readonly string[]
  /** The remote MCP server that takes this token. */
  readonly mcpUrl: string
  /** RFC 8707: the audience to ask the token for. MCP servers with their own OAuth expect their URL. */
  readonly resource?: string
  /** More parameters for the consent page, such as Google's `{ access_type: 'offline' }`. */
  readonly authorizationParams?: Readonly<Record<string, string>>
  readonly fetch?: typeof fetch
}

/** An account connected with OAuth 2: authorization code, PKCE, and a refresh token when there is one. */
export function oauthProvider(options: OAuthProviderOptions): ConnectionProvider {
  const { clientId, clientSecret, scopes = [], resource, authorizationParams = {} } = options
  const mcpUrl = secureUrl(options.mcpUrl, 'mcpUrl')
  const tokenUrl = secureUrl(options.tokenUrl, 'tokenUrl')
  const authorizationUrl = secureUrl(options.authorizationUrl, 'authorizationUrl')
  const revocationUrl = options.revocationUrl && secureUrl(options.revocationUrl, 'revocationUrl')
  const audience: Record<string, string> = resource === undefined ? {} : { resource }

  const post = (provider: string, url: string, fields: Record<string, string>) => {
    const headers: Record<string, string> = { accept: 'application/json' }
    const body = new URLSearchParams(fields)
    if (clientSecret !== undefined && options.clientAuthentication === 'basic') {
      const pair = `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`
      headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`
    } else {
      body.set('client_id', clientId)
      if (clientSecret !== undefined) body.set('client_secret', clientSecret)
    }
    return requestJson(provider, options.fetch ?? fetch, url, { method: 'POST', headers, body })
  }
  const tokens = async (
    provider: string,
    fields: Record<string, string>,
    refreshToken?: string,
  ): Promise<ConnectionCredentials> => {
    const answer = await post(provider, tokenUrl, { ...fields, ...audience })
    if (typeof answer.access_token !== 'string' || answer.access_token === '') {
      throw new ConnectionProviderError(provider, 'no_access_token')
    }
    const seconds = Number(answer.expires_in)
    return {
      accessToken: answer.access_token,
      // A provider that does not rotate refresh tokens leaves the field out.
      refreshToken: typeof answer.refresh_token === 'string' ? answer.refresh_token : refreshToken,
      ...(seconds > 0 ? { expiresAt: Date.now() + seconds * 1000 } : {}),
    }
  }

  return {
    async start({ redirectUri, state }) {
      const { codeVerifier, codeChallenge, codeChallengeMethod } = await generatePkceChallenge()
      const url = new URL(authorizationUrl)
      const params = {
        ...authorizationParams,
        ...audience,
        ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {}),
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: codeChallengeMethod,
      }
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
      return { url: url.href, pending: { codeVerifier } }
    },
    finish({ provider, params, redirectUri, pending }) {
      return tokens(provider, {
        grant_type: 'authorization_code',
        code: params.get('code') ?? '',
        redirect_uri: redirectUri,
        code_verifier: String(pending.codeVerifier),
      })
    },
    async refresh(provider, { refreshToken }) {
      if (typeof refreshToken !== 'string') {
        throw new ConnectionProviderError(provider, 'invalid_grant')
      }
      const fields = { grant_type: 'refresh_token', refresh_token: refreshToken }
      return await tokens(provider, fields, refreshToken)
    },
    ...(revocationUrl && {
      async revoke(provider: string, { refreshToken, accessToken }: ConnectionCredentials) {
        await post(provider, revocationUrl, { token: String(refreshToken ?? accessToken) })
      },
    }),
    server: ({ accessToken }) => ({
      type: 'http',
      url: mcpUrl,
      headers: { Authorization: `Bearer ${String(accessToken)}` },
    }),
  }
}
