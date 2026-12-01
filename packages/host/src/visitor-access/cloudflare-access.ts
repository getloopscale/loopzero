import { withoutQuery } from '../url-text.js'

import { type CloudflareApiErrorDetail, CloudflareApiError, VisitorAccessError } from './errors.js'

/** One include, require or exclude rule of an Access policy, e.g. `{ email: { email: "a@b.c" } }`. */
export type AccessRule = Readonly<Record<string, unknown>>

/**
 * A reusable Access policy (`/accounts/<id>/access/policies`) as the API returns it. Fields this
 * module does not use are kept as they came, so an update sends them back unchanged.
 */
export interface AccessPolicy {
  readonly id: string
  readonly name: string
  readonly decision: string
  readonly include: readonly AccessRule[]
  readonly [field: string]: unknown
}

/** The body of a policy create or update. */
export interface AccessPolicyBody {
  readonly name: string
  readonly decision: string
  readonly include: readonly AccessRule[]
  readonly [field: string]: unknown
}

/** One policy an Access application uses, as `GET /access/apps/<id>` lists it. */
export interface AccessApplicationPolicy {
  readonly id: string
  readonly precedence?: number
  readonly [field: string]: unknown
}

/** An Access application as the API returns it; every field is kept for the full-body `PUT`. */
export interface AccessApplication {
  readonly id: string
  readonly policies?: readonly AccessApplicationPolicy[]
  readonly [field: string]: unknown
}

export interface CloudflareAccessClient {
  /** Every reusable policy of the account, all pages. */
  listPolicies(): Promise<AccessPolicy[]>
  getPolicy(policyId: string): Promise<AccessPolicy>
  createPolicy(body: AccessPolicyBody): Promise<AccessPolicy>
  updatePolicy(policyId: string, body: AccessPolicyBody): Promise<AccessPolicy>
  deletePolicy(policyId: string): Promise<void>
  getApplication(appId: string): Promise<AccessApplication>
  /** `PUT` replaces the application: pass every field `getApplication` returned. */
  updateApplication(
    appId: string,
    body: Readonly<Record<string, unknown>>,
  ): Promise<AccessApplication>
}

export interface CloudflareAccessClientOptions {
  /** An API token with `Access: Apps and Policies Write` on the account. */
  readonly apiToken: string
  readonly accountId: string
  /** Default: the global `fetch`. */
  readonly fetch?: typeof fetch
  /** Default: `https://api.cloudflare.com/client/v4`. */
  readonly apiBase?: string
  /** Per request. Default 30 000 ms. */
  readonly timeoutMs?: number
}

interface Envelope {
  readonly success: boolean
  readonly result: unknown
  readonly errors: readonly CloudflareApiErrorDetail[]
  readonly result_info?: { readonly page?: number; readonly total_pages?: number }
}

const ID = /^[\w-]{1,128}$/
const PAGE_SIZE = 50
const MAX_PAGES = 100

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function errorDetails(value: unknown): CloudflareApiErrorDetail[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    isRecord(entry) && typeof entry.message === 'string'
      ? [
          {
            code: typeof entry.code === 'number' ? entry.code : 0,
            message: entry.message,
            ...(typeof entry.documentation_url === 'string'
              ? { documentation_url: entry.documentation_url }
              : {}),
          },
        ]
      : [],
  )
}

function asPolicy(value: unknown, operation: string): AccessPolicy {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.decision !== 'string' ||
    !Array.isArray(value.include) ||
    !value.include.every(isRecord)
  ) {
    throw new VisitorAccessError(
      'cloudflare_malformed',
      `Cloudflare answered ${operation} with a result that is not an Access policy`,
    )
  }
  return value as AccessPolicy
}

function asApplication(value: unknown, operation: string): AccessApplication {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    (value.policies !== undefined &&
      !(
        Array.isArray(value.policies) &&
        value.policies.every((policy) => isRecord(policy) && typeof policy.id === 'string')
      ))
  ) {
    throw new VisitorAccessError(
      'cloudflare_malformed',
      `Cloudflare answered ${operation} with a result that is not an Access application`,
    )
  }
  return value as AccessApplication
}

function checkId(label: string, value: string): string {
  if (!ID.test(value)) {
    throw new VisitorAccessError(
      'invalid_option',
      `${label} must be 1 to 128 letters, digits, "_" or "-"`,
    )
  }
  return value
}

/**
 * A small client for the Cloudflare Access API: reusable policies and an application's policy list.
 * Every call sends the token as a bearer header, refuses redirects, times out, and reads the v4
 * envelope: an HTTP error or `success: false` becomes `CloudflareApiError` with the body's
 * `errors`, a network failure `cloudflare_unreachable`, and a body that is not the envelope
 * `cloudflare_malformed`.
 */
export function createCloudflareAccessClient(
  options: CloudflareAccessClientOptions,
): CloudflareAccessClient {
  if (options.apiToken.trim() === '') {
    throw new VisitorAccessError('invalid_option', 'apiToken must not be empty')
  }
  const accountId = checkId('accountId', options.accountId)
  const send = options.fetch ?? fetch
  const base = (options.apiBase ?? 'https://api.cloudflare.com/client/v4').replace(/\/$/, '')
  const timeoutMs = options.timeoutMs ?? 30_000
  const account = `/accounts/${accountId}/access`

  async function call(method: string, path: string, body?: unknown): Promise<Envelope> {
    const operation = `${method} ${withoutQuery(path)}`
    let response: Response
    try {
      response = await send(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${options.apiToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new VisitorAccessError(
        'cloudflare_unreachable',
        `Cloudflare could not be reached for ${operation}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
    const text = await response.text()
    let parsed: unknown
    try {
      parsed = text === '' ? undefined : JSON.parse(text)
    } catch (error) {
      if (!response.ok) throw new CloudflareApiError(operation, response.status, [])
      throw new VisitorAccessError(
        'cloudflare_malformed',
        `Cloudflare answered ${operation} with a body that is not JSON (HTTP ${response.status})`,
        { cause: error },
      )
    }
    const envelope = isRecord(parsed) ? parsed : undefined
    if (!response.ok || envelope?.success === false) {
      throw new CloudflareApiError(operation, response.status, errorDetails(envelope?.errors))
    }
    if (envelope?.success !== true) {
      throw new VisitorAccessError(
        'cloudflare_malformed',
        `Cloudflare answered ${operation} without the API envelope ({"success": true, "result": ...})`,
      )
    }
    return envelope as unknown as Envelope
  }

  return {
    async listPolicies() {
      const policies: AccessPolicy[] = []
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        const envelope = await call('GET', `${account}/policies?page=${page}&per_page=${PAGE_SIZE}`)
        if (!Array.isArray(envelope.result)) {
          throw new VisitorAccessError(
            'cloudflare_malformed',
            `Cloudflare answered GET ${account}/policies with a result that is not a list`,
          )
        }
        policies.push(...envelope.result.map((entry) => asPolicy(entry, `GET ${account}/policies`)))
        const total = envelope.result_info?.total_pages
        const last = total === undefined ? envelope.result.length < PAGE_SIZE : page >= total
        if (last) return policies
      }
      throw new VisitorAccessError(
        'cloudflare_malformed',
        `the account lists more than ${MAX_PAGES * PAGE_SIZE} Access policies; refusing to read further`,
      )
    },
    async getPolicy(policyId) {
      const path = `${account}/policies/${checkId('policyId', policyId)}`
      return asPolicy((await call('GET', path)).result, `GET ${path}`)
    },
    async createPolicy(body) {
      const path = `${account}/policies`
      return asPolicy((await call('POST', path, body)).result, `POST ${path}`)
    },
    async updatePolicy(policyId, body) {
      const path = `${account}/policies/${checkId('policyId', policyId)}`
      return asPolicy((await call('PUT', path, body)).result, `PUT ${path}`)
    },
    async deletePolicy(policyId) {
      await call('DELETE', `${account}/policies/${checkId('policyId', policyId)}`)
    },
    async getApplication(appId) {
      const path = `${account}/apps/${checkId('appId', appId)}`
      return asApplication((await call('GET', path)).result, `GET ${path}`)
    },
    async updateApplication(appId, body) {
      const path = `${account}/apps/${checkId('appId', appId)}`
      return asApplication((await call('PUT', path, body)).result, `PUT ${path}`)
    },
  }
}
