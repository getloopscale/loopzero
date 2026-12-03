import {
  DEFAULT_MEMBER_INVITE_TTL_MS,
  DEFAULT_NODE_INVITE_TTL_MS,
  RemoteAccessError,
  RemoteOwnerActionError,
  type RemoteServer,
} from 'loopzero-remote'

import { RemoteAccessHostError } from './errors.js'
import { assertRemoteWrite, DEFAULT_REMOTE_ROLES, type RemoteRolePolicy } from './policy.js'

export interface RemoteAccessAdminOptions {
  /** The route's path, e.g. `/control/remote`. */
  readonly path: string
  /** Whether the request comes from an owner (the app's master-token check). A refusal is 401. */
  readonly authorize: (request: Request) => boolean
  /**
   * Whether the request was made on this machine. `rebind` and `unlink` answer only then: an owner
   * reaching the app through the tunnel cannot move or delete the identity the tunnel runs on.
   */
  readonly isLocal: (request: Request) => boolean
  readonly roles?: RemoteRolePolicy
  /**
   * The remote role of the member a request came through the tunnel for, or `undefined` for a
   * request that did not come through it. A read-only role (`viewer`) is refused every owner action
   * with 403 `read_only`, even when it holds the owner's token: the role bounds the device.
   */
  readonly remoteRoleOf?: (request: Request) => string | undefined
}

const NO_STORE = { 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 4096
const MEMBER_PATH = /^members\/(m-[0-9a-f]{12})$/

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

/** The status each refused owner action answers with. */
const REFUSAL_STATUS: Readonly<Record<string, number>> = {
  unknown_request: 404,
  unknown_member: 404,
  request_expired: 410,
  code_mismatch: 409,
  too_many_invites: 429,
  closed: 409,
  grant_failed: 500,
}

async function bodyOf(request: Request): Promise<Record<string, unknown> | Response> {
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return json(413, { error: 'too_large' })
  try {
    const parsed: unknown = text === '' ? {} : JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return json(400, { error: 'malformed', message: 'Expected a JSON object.' })
    return parsed as Record<string, unknown>
  } catch {
    return json(400, { error: 'malformed', message: 'Expected a JSON object.' })
  }
}

function refusal(error: unknown): Response {
  if (error instanceof RemoteOwnerActionError)
    return json(REFUSAL_STATUS[error.reason] ?? 400, {
      error: error.reason,
      message: error.message,
    })
  if (error instanceof RemoteAccessError)
    return json(400, { error: error.code, message: error.message })
  throw error
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined

/**
 * The owner's side of remote access over HTTP, for a CLI that holds the app's master token:
 *
 * - `GET <path>`: `{ status, pending, members }`;
 * - `POST <path>/invites` with `{kind, role, label, ttl_ms?}`: a single-use invite link;
 * - `POST <path>/approve` with `{request_id, code}`: admit a device whose screen shows `code`;
 * - `POST <path>/deny` with `{request_id}`;
 * - `DELETE <path>/members/<member id>`: remove a member and close its tunnel;
 * - `POST <path>/rebind` with `{kit}` and `POST <path>/unlink`: from this machine only (403 otherwise).
 */
export function remoteAccessAdminRoute(
  remote: RemoteServer,
  options: RemoteAccessAdminOptions,
): (request: Request) => Promise<Response | undefined> {
  const { path } = options
  const roles = options.roles ?? DEFAULT_REMOTE_ROLES
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname !== path && !pathname.startsWith(`${path}/`)) return undefined
    if (!options.authorize(request))
      return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    const sub = pathname === path ? '' : pathname.slice(path.length + 1)
    const remoteRole = options.remoteRoleOf?.(request)
    if (remoteRole !== undefined && request.method !== 'GET') {
      try {
        assertRemoteWrite(remoteRole, `call ${request.method} ${pathname}`, roles)
      } catch (error) {
        if (!(error instanceof RemoteAccessHostError)) throw error
        return json(403, { error: error.code, message: error.message })
      }
    }
    if (sub === '') {
      if (request.method !== 'GET') return json(405, { error: 'method' }, { allow: 'GET' })
      return json(200, {
        status: remote.status(),
        pending: remote.pending(),
        members: remote.members(),
      })
    }
    const member = MEMBER_PATH.exec(sub)
    if (member !== null) {
      if (request.method !== 'DELETE') return json(405, { error: 'method' }, { allow: 'DELETE' })
      try {
        remote.revoke(member[1])
        return new Response(null, { status: 204, headers: NO_STORE })
      } catch (error) {
        return refusal(error)
      }
    }
    if (!['invites', 'approve', 'deny', 'rebind', 'unlink'].includes(sub))
      return json(404, { error: 'not_found' })
    if (request.method !== 'POST') return json(405, { error: 'method' }, { allow: 'POST' })
    if ((sub === 'rebind' || sub === 'unlink') && !options.isLocal(request))
      return json(403, {
        error: 'local_only',
        message: `${sub} answers only on the machine the app runs on, never through the tunnel.`,
      })
    const body = await bodyOf(request)
    if (body instanceof Response) return body
    try {
      if (sub === 'invites') {
        const kind = body.kind
        const role = text(body.role, 32)
        const label = text(body.label, 64)
        if ((kind !== 'member' && kind !== 'node') || role === undefined || label === undefined)
          return json(400, {
            error: 'malformed',
            message: 'Expected {"kind": "member" | "node", "role", "label", "ttl_ms"?}.',
          })
        if (!Object.hasOwn(roles, role))
          return json(400, {
            error: 'bad_role',
            message: `Role ${role} is not one of: ${Object.keys(roles).join(', ')}.`,
          })
        const ttlMs =
          body.ttl_ms ??
          (kind === 'node' ? DEFAULT_NODE_INVITE_TTL_MS : DEFAULT_MEMBER_INVITE_TTL_MS)
        if (typeof ttlMs !== 'number')
          return json(400, { error: 'malformed', message: 'ttl_ms is a number of milliseconds.' })
        return json(201, remote.createInvite({ kind, role, label, ttlMs }))
      }
      if (sub === 'approve') {
        const requestId = text(body.request_id, 64)
        const code = text(body.code, 16)
        if (requestId === undefined || code === undefined)
          return json(400, { error: 'malformed', message: 'Expected {"request_id", "code"}.' })
        return json(200, { member: await remote.approve(requestId, code) })
      }
      if (sub === 'deny') {
        const requestId = text(body.request_id, 64)
        if (requestId === undefined)
          return json(400, { error: 'malformed', message: 'Expected {"request_id"}.' })
        remote.deny(requestId)
        return new Response(null, { status: 204, headers: NO_STORE })
      }
      if (sub === 'rebind') {
        const kit = text(body.kit, 256)
        if (kit === undefined)
          return json(400, { error: 'malformed', message: 'Expected {"kit": "LZK1-..."}.' })
        return json(200, await remote.rebind(kit))
      }
      return json(200, await remote.unlink())
    } catch (error) {
      return refusal(error)
    }
  }
}
