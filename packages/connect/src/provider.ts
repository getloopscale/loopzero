import { ConnectionProviderError } from './errors.js'

/** What a provider keeps about one user. Encrypted before it reaches the store. */
export interface ConnectionCredentials {
  readonly [field: string]: string | number | undefined
  /** When the access ends, in milliseconds since the epoch. Absent: it does not. */
  readonly expiresAt?: number
}

/** A remote MCP server with one user's access, in the shape agents take in `mcpServers`. */
export interface ConnectionServer {
  readonly type: 'http'
  readonly url: string
  readonly headers: Record<string, string>
}

export interface ConnectionStart {
  /** The key this provider has in `providers`. */
  readonly provider: string
  readonly userId: string
  /** Where the provider sends the browser back to. */
  readonly redirectUri: string
  /** Comes back in the `state` parameter of the redirect. */
  readonly state: string
}

export interface ConnectionFinish extends Omit<ConnectionStart, 'state'> {
  /** The query of the redirect. */
  readonly params: URLSearchParams
  /** What `start` returned. */
  readonly pending: ConnectionCredentials
}

/**
 * A service users connect an account of. {@link mcpProvider}, {@link oauthProvider} and
 * {@link composioToolkit} make them.
 */
export interface ConnectionProvider {
  /** The page to send the user to, and what `finish` will need. */
  start(start: ConnectionStart): Promise<{ url: string; pending: ConnectionCredentials }>
  finish(finish: ConnectionFinish): Promise<ConnectionCredentials>
  /** Exchange credentials about to end for new ones. Absent: the user connects again. */
  refresh?(provider: string, credentials: ConnectionCredentials): Promise<ConnectionCredentials>
  /** Tell the provider the access is no longer wanted. */
  revoke?(provider: string, credentials: ConnectionCredentials): Promise<void>
  server(credentials: ConnectionCredentials): ConnectionServer
}

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]'])

export const isLocal = (url: string): boolean => LOCAL.has(new URL(url).hostname)

/** Credentials travel to this address, so it is HTTPS unless it is this computer. */
export function secureUrl(value: string, field: string): string {
  const url = new URL(value)
  if (url.protocol !== 'https:' && !isLocal(value)) {
    throw new TypeError(`${field} must be an https URL, got "${value}"`)
  }
  return value
}

/** Longer than this and the request is given up. Shorter than the lease a refresh holds. */
const TIMEOUT_MS = 10_000

function errorCode(body: unknown): string | undefined {
  const { error } = (body ?? {}) as { error?: unknown }
  return typeof error === 'string' && /^[\w.-]{1,64}$/.test(error) ? error : undefined
}

/** The JSON body of an answer, or a {@link ConnectionProviderError}. */
export async function requestJson(
  provider: string,
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Record<string, unknown>> {
  let response: Response
  let body: unknown
  try {
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    // A redirect would carry the secret in this request to an address nobody configured.
    response = await fetcher(url, { ...init, signal, redirect: 'error' })
    const text = await response.text()
    body = text.startsWith('{') ? JSON.parse(text) : undefined
  } catch (cause) {
    throw new ConnectionProviderError(provider, 'unreachable', { cause })
  }
  // GitHub answers 200 with an `error` field.
  const code = errorCode(body)
  if (!response.ok || code !== undefined) {
    throw new ConnectionProviderError(provider, code ?? `http_${String(response.status)}`)
  }
  return (body ?? {}) as Record<string, unknown>
}
