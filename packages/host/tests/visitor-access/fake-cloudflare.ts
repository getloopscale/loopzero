/**
 * An in-memory stand-in for the Cloudflare Access API endpoints `loopzero-host/visitor-access`
 * calls, answering with the v4 envelope (`{ success, errors, messages, result, result_info }`) the
 * Cloudflare API documents. It is a `typeof fetch`, so `tsc` checks it against the real signature.
 */
export interface FakeCall {
  readonly method: string
  readonly path: string
  readonly body: unknown
  readonly authorization: string | null
}

interface StoredPolicy {
  id: string
  name: string
  decision: string
  include: Record<string, unknown>[]
  [field: string]: unknown
}

export interface FakeCloudflare {
  readonly fetch: typeof fetch
  readonly calls: FakeCall[]
  readonly policies: Map<string, StoredPolicy>
  readonly app: {
    id: string
    policies: { id: string; precedence: number }[]
    [field: string]: unknown
  }
  /** Make the next request whose `METHOD path` matches answer with this status and error body. */
  failNext(match: RegExp, status: number, errors: { code: number; message: string }[]): void
}

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input
  return input instanceof URL ? input.href : input.url
}

const envelope = (result: unknown, extra: Record<string, unknown> = {}) =>
  Response.json({ success: true, errors: [], messages: [], result, ...extra })

export function fakeCloudflare(accountId: string, appId: string): FakeCloudflare {
  const calls: FakeCall[] = []
  const policies = new Map<string, StoredPolicy>()
  const app = {
    id: appId,
    name: 'Chat',
    domain: 'chat.example.com',
    type: 'self_hosted',
    session_duration: '24h',
    policies: [{ id: 'owner-policy', precedence: 1 }],
  }
  let failure:
    | { match: RegExp; status: number; errors: { code: number; message: string }[] }
    | undefined
  let nextId = 1
  const prefix = `/client/v4/accounts/${accountId}/access`

  function answer(input: Parameters<typeof fetch>[0], init?: RequestInit): Response {
    const url = new URL(urlOf(input))
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
    const authorization = new Headers(init?.headers).get('authorization')
    calls.push({ method, path: url.pathname, body, authorization })
    if (failure?.match.test(`${method} ${url.pathname}`) === true) {
      const { status, errors } = failure
      failure = undefined
      return Response.json({ success: false, errors, messages: [], result: null }, { status })
    }
    const path = url.pathname
    if (path === `${prefix}/policies` && method === 'GET') {
      const page = Number(url.searchParams.get('page') ?? '1')
      const perPage = Number(url.searchParams.get('per_page') ?? '25')
      const all = [...policies.values()]
      return envelope(all.slice((page - 1) * perPage, page * perPage), {
        result_info: {
          page,
          per_page: perPage,
          total_pages: Math.max(1, Math.ceil(all.length / perPage)),
        },
      })
    }
    if (path === `${prefix}/policies` && method === 'POST') {
      const created = {
        ...(body as StoredPolicy),
        id: `policy-${nextId++}`,
        created_at: '2026-12-01T00:00:00Z',
      }
      policies.set(created.id, created)
      return envelope(created)
    }
    const policyMatch = new RegExp(`^${prefix}/policies/([\\w-]+)$`).exec(path)
    if (policyMatch !== null) {
      const id = policyMatch[1]
      const held = policies.get(id)
      if (held === undefined)
        return Response.json(
          {
            success: false,
            errors: [{ code: 12130, message: 'access.api.error.not_found' }],
            messages: [],
            result: null,
          },
          { status: 404 },
        )
      if (method === 'GET') return envelope(held)
      if (method === 'PUT') {
        const updated = { ...(body as StoredPolicy), id, created_at: held.created_at }
        policies.set(id, updated)
        return envelope(updated)
      }
      if (method === 'DELETE') {
        if (app.policies.some((policy) => policy.id === id))
          return Response.json(
            {
              success: false,
              errors: [{ code: 12136, message: 'policy is in use by an application' }],
              messages: [],
              result: null,
            },
            { status: 400 },
          )
        policies.delete(id)
        return envelope({ id })
      }
    }
    if (path === `${prefix}/apps/${appId}`) {
      if (method === 'GET') {
        return envelope({
          ...app,
          policies: app.policies.map((policy) => ({
            ...policy,
            name: policies.get(policy.id)?.name ?? 'Owners',
            decision: 'allow',
          })),
          aud: 'aud-tag',
        })
      }
      if (method === 'PUT') {
        const next = body as typeof app
        Object.assign(app, next)
        app.policies = next.policies
        return envelope(app)
      }
    }
    return Response.json(
      {
        success: false,
        errors: [{ code: 7003, message: 'No route for the URI' }],
        messages: [],
        result: null,
      },
      { status: 404 },
    )
  }
  const fakeFetch: typeof fetch = (input, init) => Promise.resolve(answer(input, init))

  return {
    fetch: fakeFetch,
    calls,
    policies,
    app,
    failNext(match, status, errors) {
      failure = { match, status, errors }
    },
  }
}
