import { ConnectionProviderError } from './errors.js'
import {
  type ConnectionCredentials,
  type ConnectionStart,
  isLocal,
  requestJson,
} from './provider.js'

/** An app registered at the server's sign-in. */
export interface McpClient {
  readonly id: string
  /** Absent for a public client, which PKCE protects. */
  readonly secret?: string
}

/** Where to sign in and as which app. Kept with the credentials, so a refresh asks the same place. */
export interface SignIn extends ConnectionCredentials {
  readonly issuer: string
  readonly authorizationUrl: string
  readonly tokenUrl: string
  readonly revocationUrl?: string
  readonly scope: string
  readonly clientId: string
  readonly clientSecret?: string
  readonly clientAuthentication?: 'body' | 'basic'
}

type Document = Record<string, unknown>
const textOf = (value: unknown) => (typeof value === 'string' && value !== '' ? value : undefined)
const listOf = (value: unknown) =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []
/** Without the slash some servers end their address with. */
export const trimmed = (url: string) => (url.endsWith('/') ? url.slice(0, -1) : url)

/** `/.well-known/<name>` goes between the host and the path (RFC 8414, RFC 9728). */
function wellKnown(url: string, name: string): string {
  const { origin, pathname } = new URL(url)
  return `${origin}/.well-known/${name}${pathname === '/' ? '' : pathname}`
}

/** Whether a token for `resource` is one for `url`: the same host, and the same path or one above it. */
function covers(resource: string | undefined, url: string): boolean {
  if (resource === undefined || !URL.canParse(resource)) return false
  const [named, asked] = [new URL(resource), new URL(url)]
  const above = `${trimmed(named.pathname)}/`
  return named.origin === asked.origin && `${trimmed(asked.pathname)}/`.startsWith(above)
}

export interface McpProviderOptions {
  /** The address of the remote MCP server. */
  readonly url: string
  /** The name the person reads on the consent page. */
  readonly clientName: string
  /** For a server that does not register apps by itself, such as GitHub's and Google's. */
  readonly client?: McpClient
  /** Default: what the server asks for. */
  readonly scopes?: readonly string[]
  /** More parameters for the consent page, such as Google's `{ access_type: 'offline' }`. */
  readonly authorizationParams?: Readonly<Record<string, string>>
  readonly fetch?: typeof fetch
}

/** One server being asked, and how. */
interface Asking extends McpProviderOptions {
  /** The key the provider has in `providers`, for errors. */
  readonly provider: string
  readonly fetch: typeof fetch
}

/** An address the server gave. It is on the internet, unless the server itself is on this computer. */
const given = ({ provider, url }: Asking, address: string): string => {
  const safe =
    URL.canParse(address) &&
    (new URL(address).protocol === 'https:'
      ? isLocal(url) || !isLocal(address)
      : isLocal(url) && isLocal(address))
  if (!safe) throw new ConnectionProviderError(provider, 'unsafe_address')
  return address
}

const askJson = (asking: Asking, address: string, init: RequestInit): Promise<Document> =>
  requestJson(asking.provider, asking.fetch, given(asking, address), init)

/** The first of the addresses that answers with a document. */
const firstOf = async (
  asking: Asking,
  addresses: readonly string[],
  fits: (document: Document) => boolean,
): Promise<Document> => {
  for (const address of addresses) {
    const init = { headers: { accept: 'application/json' } }
    const document = await askJson(asking, address, init).catch((error: unknown) => {
      if (error instanceof ConnectionProviderError) return undefined
      throw error
    })
    if (document !== undefined && fits(document)) return document
  }
  throw new ConnectionProviderError(asking.provider, 'no_sign_in')
}
const challengeOf = async ({ provider, url, fetch: fetcher }: Asking): Promise<string> => {
  try {
    const signal = AbortSignal.timeout(10_000)
    const response = await fetcher(url, { signal, headers: { accept: 'text/event-stream' } })
    await response.body?.cancel()
    return response.headers.get('www-authenticate') ?? ''
  } catch (cause) {
    throw new ConnectionProviderError(provider, 'unreachable', { cause })
  }
}
const register = async (
  asking: Asking,
  server: Document,
  redirectUri: string,
): Promise<Pick<SignIn, 'clientId' | 'clientSecret' | 'clientAuthentication'>> => {
  const methods = listOf(server.token_endpoint_auth_methods_supported)
  const method =
    ['none', 'client_secret_post'].find((one) => methods.includes(one)) ?? 'client_secret_basic'
  const authentication = method === 'client_secret_basic' ? 'basic' : 'body'
  if (asking.client) {
    const { id, secret } = asking.client
    const basic =
      secret !== undefined && !methods.includes('client_secret_post') && methods.length > 0
    return {
      clientId: id,
      ...(secret === undefined ? {} : { clientSecret: secret }),
      clientAuthentication: basic ? 'basic' : 'body',
    }
  }
  const address = textOf(server.registration_endpoint)
  if (address === undefined) throw new ConnectionProviderError(asking.provider, 'client_required')
  const answer = await askJson(asking, address, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: asking.clientName,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: method,
    }),
  })
  const clientId = textOf(answer.client_id)
  const clientSecret = textOf(answer.client_secret)
  if (clientId === undefined) throw new ConnectionProviderError(asking.provider, 'client_required')
  return {
    clientId,
    ...(clientSecret === undefined ? {} : { clientSecret }),
    clientAuthentication: authentication,
  }
}
/** Read where the server's accounts sign in, and register the app there unless it has a client. */
export async function discoverSignIn(
  { provider, redirectUri }: Pick<ConnectionStart, 'provider' | 'redirectUri'>,
  options: McpProviderOptions,
): Promise<SignIn> {
  const { url } = options
  const asking: Asking = { fetch, ...options, provider }
  const challenge = await challengeOf(asking)
  const named = /resource_metadata="([^"]+)"/i.exec(challenge)?.[1]
  const places = [named, wellKnown(url, 'oauth-protected-resource')]
  const resource = await firstOf(
    asking,
    [
      ...places.filter((one) => one !== undefined),
      `${new URL(url).origin}/.well-known/oauth-protected-resource`,
    ],
    (document) => covers(textOf(document.resource), url),
  )
  const issuer = listOf(resource.authorization_servers)[0] ?? new URL(url).origin
  given(asking, issuer)
  const server = await firstOf(
    asking,
    [
      wellKnown(issuer, 'oauth-authorization-server'),
      wellKnown(issuer, 'openid-configuration'),
      `${trimmed(issuer)}/.well-known/openid-configuration`,
    ],
    (document) => trimmed(textOf(document.issuer) ?? '') === trimmed(issuer),
  )
  if (!listOf(server.code_challenge_methods_supported).includes('S256')) {
    throw new ConnectionProviderError(provider, 'no_pkce')
  }
  const endpoint = (name: string) => given(asking, textOf(server[name]) ?? '')
  const asked = /(?:^|[\s,])scope="([^"]*)"/i.exec(challenge)?.[1]
  return {
    issuer: textOf(server.issuer) ?? issuer,
    authorizationUrl: endpoint('authorization_endpoint'),
    tokenUrl: endpoint('token_endpoint'),
    ...(textOf(server.revocation_endpoint) === undefined
      ? {}
      : { revocationUrl: endpoint('revocation_endpoint') }),
    scope: options.scopes?.join(' ') ?? asked ?? listOf(resource.scopes_supported).join(' '),
    ...(await register(asking, server, redirectUri)),
  }
}
