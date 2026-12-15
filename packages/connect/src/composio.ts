import { ConnectionProviderError } from './errors.js'
import { type ConnectionProvider, requestJson, secureUrl } from './provider.js'

export interface ComposioToolkitOptions {
  /** A Composio project key. It stays on this server: the browser and the model never see it. */
  readonly apiKey: string
  /** The toolkit's slug, such as `gmail`. */
  readonly toolkit: string
  /**
   * More fields of Composio's session, such as `{ preload: { tools: 'all' } }`. Its remote shell and
   * notebook are off unless `workbench` says otherwise.
   */
  readonly session?: Readonly<Record<string, unknown>>
  /** Default `https://backend.composio.dev/api/v3.1`. */
  readonly baseUrl?: string
  readonly fetch?: typeof fetch
}

/**
 * An account connected through Composio, which runs the consent and keeps the tokens. Each user gets a
 * session of their own, limited to this toolkit and to the account they connected.
 */
export function composioToolkit(options: ComposioToolkitOptions): ConnectionProvider {
  const { apiKey, toolkit, session = {} } = options
  const baseUrl = secureUrl(options.baseUrl ?? 'https://backend.composio.dev/api/v3.1', 'baseUrl')
  const headers = { 'x-api-key': apiKey }

  const call = (provider: string, method: string, path: string, body?: unknown) =>
    requestJson(provider, options.fetch ?? fetch, `${baseUrl}${path}`, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  const openSession = (provider: string, userId: string, accounts: object) =>
    call(provider, 'POST', '/tool_router/session', {
      workbench: { enable: false },
      ...session,
      ...accounts,
      user_id: userId,
      toolkits: { enable: [toolkit] },
      manage_connections: { enable: false },
    })
  const text = (provider: string, value: unknown): string => {
    if (typeof value !== 'string' || value === '') {
      throw new ConnectionProviderError(provider, 'unexpected_answer')
    }
    return value
  }

  return {
    async start({ provider, userId, redirectUri, state }) {
      const callback = new URL(redirectUri)
      callback.searchParams.set('state', state)
      const opened = await openSession(provider, userId, {})
      const id = encodeURIComponent(text(provider, opened.session_id))
      const link = await call(provider, 'POST', `/tool_router/session/${id}/link`, {
        toolkit,
        callback_url: callback.href,
      })
      return {
        url: secureUrl(text(provider, link.redirect_url), 'redirect_url'),
        pending: { accountId: text(provider, link.connected_account_id) },
      }
    },
    async finish({ provider, userId, params, pending }) {
      const accountId = String(pending.accountId)
      // The redirect passes through the browser, so what it says is checked against what was started,
      // and the state of the account is asked of Composio.
      if (params.get('connected_account_id') !== accountId) {
        throw new ConnectionProviderError(provider, 'account_mismatch')
      }
      const path = `/connected_accounts/${encodeURIComponent(accountId)}`
      const account = await call(provider, 'GET', path)
      if (account.status !== 'ACTIVE') {
        throw new ConnectionProviderError(provider, 'account_not_active')
      }
      const accounts = { connected_accounts: { [toolkit]: [accountId] } }
      const { mcp } = await openSession(provider, userId, accounts)
      const url = text(provider, (mcp as { url?: unknown } | undefined)?.url)
      return { accountId, url: secureUrl(url, 'mcp.url') }
    },
    async revoke(provider, { accountId }) {
      const path = `/connected_accounts/${encodeURIComponent(String(accountId))}`
      await call(provider, 'DELETE', `${path}?revoke_on_delete=true`)
    },
    server: ({ url }) => ({ type: 'http', url: String(url), headers }),
  }
}
