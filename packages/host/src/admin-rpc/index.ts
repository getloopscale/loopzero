import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'

import { HostError } from '../host-error.js'
import { readJsonBody } from '../http-body.js'

/**
 * The error codes a method answers with, and the HTTP status each maps to. The names and statuses
 * follow OpenClaw's admin HTTP RPC (`INVALID_REQUEST` 400, `APPROVAL_NOT_FOUND` 404, `NOT_LINKED`
 * and `NOT_PAIRED` 409, `UNAVAILABLE` 503, `AGENT_TIMEOUT` 504); `NOT_FOUND` (404) is LoopZero's.
 * Any other code is 500.
 */
export const ADMIN_RPC_STATUS: Readonly<Record<string, number>> = {
  INVALID_REQUEST: 400,
  NOT_FOUND: 404,
  APPROVAL_NOT_FOUND: 404,
  NOT_LINKED: 409,
  NOT_PAIRED: 409,
  UNAVAILABLE: 503,
  AGENT_TIMEOUT: 504,
}

/** A method's refusal, sent to the caller as `{ ok: false, error: { code, message, details? } }`. */
export class AdminRpcError extends HostError {
  readonly details: Readonly<Record<string, unknown>> | undefined

  constructor(
    code: string,
    message: string,
    options?: { details?: Readonly<Record<string, unknown>>; cause?: unknown },
  ) {
    super(code, message, options)
    this.name = 'AdminRpcError'
    this.details = options?.details
  }
}

/** One method: gets the request's `params` (or `undefined`) and returns the payload. */
export type AdminRpcMethod = (params: unknown) => unknown

export interface AdminRpcOptions {
  /** The bearer token every request must carry. At least 16 characters. */
  readonly token: string
  /** The methods by name. `commands.list` is answered by the endpoint and cannot be given. */
  readonly methods: Readonly<Record<string, AdminRpcMethod>>
  /** The endpoint's path. Default: `/api/v1/admin/rpc`. */
  readonly path?: string
  /** The largest request body, in bytes; more is 413. Default: 1 MiB. */
  readonly maxBodyBytes?: number
  /** Told of every error a method throws that is not an `AdminRpcError`. Its message is not sent. */
  readonly onError?: (error: unknown, method: string) => void
}

const NO_STORE = { 'cache-control': 'no-store' }
const METHOD_PART = /^[A-Za-z][A-Za-z0-9]*$/
const MAX_METHOD_LENGTH = 128
/** `health`, `cron.list`, `device.pair.approve`: dot-separated words, each starting with a letter. */
const isMethodName = (name: string): boolean =>
  name.length <= MAX_METHOD_LENGTH && name.split('.').every((part) => METHOD_PART.test(part))
const MIN_TOKEN_LENGTH = 16
const LIST_METHOD = 'commands.list'

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })
const transportError = (
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = {},
): Response => json(status, { ok: false, error: { type, message } }, headers)
const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

/**
 * An authenticated HTTP endpoint for administrative methods, shaped as OpenClaw's admin HTTP RPC:
 * `POST <path>` with `Authorization: Bearer <token>` and `{ "id"?, "method", "params"? }`; the answer
 * is `{ id, ok: true, payload }` or `{ id, ok: false, error: { code, message, details? } }`, with
 * the HTTP status from `ADMIN_RPC_STATUS`. Only the methods given are callable; `commands.list`
 * lists them. Failures before a method runs use `{ ok: false, error: { type, message } }`: 401
 * without the token, 405 for another verb, 413 over `maxBodyBytes`, 400 for a body that is not a
 * JSON object with a method name.
 *
 * Returns a handler that answers `path` and `undefined` for every other path.
 */
export function createAdminRpc(
  options: AdminRpcOptions,
): (request: Request) => Promise<Response | undefined> {
  if (typeof options.token !== 'string' || options.token.length < MIN_TOKEN_LENGTH)
    throw new AdminRpcError(
      'INVALID_OPTION',
      `createAdminRpc: token must hold at least ${MIN_TOKEN_LENGTH} characters`,
    )
  for (const name of Object.keys(options.methods)) {
    if (!isMethodName(name))
      throw new AdminRpcError('INVALID_OPTION', `createAdminRpc: "${name}" is not a method name`)
    if (name === LIST_METHOD)
      throw new AdminRpcError(
        'INVALID_OPTION',
        `createAdminRpc: ${LIST_METHOD} is answered by the endpoint`,
      )
  }
  const path = options.path ?? '/api/v1/admin/rpc'
  const maxBodyBytes = options.maxBodyBytes ?? 1_048_576
  const expected = digest(options.token)
  const names = [LIST_METHOD, ...Object.keys(options.methods)]

  const authorized = (request: Request): boolean => {
    const header = request.headers.get('authorization') ?? ''
    return (
      header.startsWith('Bearer ') &&
      timingSafeEqual(digest(header.slice('Bearer '.length)), expected)
    )
  }

  return async (request) => {
    if (new URL(request.url).pathname !== path) return undefined
    if (!authorized(request))
      return transportError(401, 'unauthorized', 'a valid bearer token is required', {
        'www-authenticate': 'Bearer',
      })
    if (request.method.toUpperCase() !== 'POST')
      return transportError(405, 'method_not_allowed', 'Method Not Allowed', { allow: 'POST' })
    const body = await readJsonBody(request, maxBodyBytes)
    if (!body.ok) {
      if (body.reason === 'too_large')
        return transportError(413, 'invalid_request', `request body exceeds ${maxBodyBytes} bytes`)
      return transportError(
        400,
        'invalid_request',
        body.reason === 'empty' ? 'request body must be JSON' : 'request body must be valid JSON',
      )
    }
    const value = body.value
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      return transportError(400, 'invalid_request', 'request body must be an object')
    const record = value as Record<string, unknown>
    const method = typeof record.method === 'string' ? record.method.trim() : ''
    if (method === '')
      return transportError(400, 'invalid_request', 'method must be a non-empty string')
    const id =
      typeof record.id === 'string' && record.id.trim() !== '' ? record.id.trim() : randomUUID()
    const params = Object.hasOwn(record, 'params') ? record.params : undefined
    if (method === LIST_METHOD) return json(200, { id, ok: true, payload: { methods: names } })
    const handler = Object.hasOwn(options.methods, method) ? options.methods[method] : undefined
    if (handler === undefined)
      return json(400, {
        id,
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: `admin HTTP RPC method is not supported: ${method}`,
        },
      })
    try {
      const payload = await handler(params)
      return json(200, { id, ok: true, payload: payload ?? null })
    } catch (error) {
      if (error instanceof AdminRpcError) {
        return json(ADMIN_RPC_STATUS[error.code] ?? 500, {
          id,
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            ...(error.details === undefined ? {} : { details: error.details }),
          },
        })
      }
      options.onError?.(error, method)
      return json(503, {
        id,
        ok: false,
        error: { code: 'UNAVAILABLE', message: 'the method failed before returning a response' },
      })
    }
  }
}

/** The object `params` must be for a method that takes named fields; `INVALID_REQUEST` otherwise. */
export function adminRpcParams(
  params: unknown,
  allowed: readonly string[],
): Readonly<Record<string, unknown>> {
  if (params === undefined || params === null) return {}
  if (typeof params !== 'object' || Array.isArray(params))
    throw new AdminRpcError('INVALID_REQUEST', 'params must be an object')
  for (const key of Object.keys(params))
    if (!allowed.includes(key))
      throw new AdminRpcError(
        'INVALID_REQUEST',
        `params.${key} is not accepted ${allowed.length === 0 ? '(this method takes none)' : '(expected ' + allowed.join(', ') + ')'}`,
      )
  return params as Readonly<Record<string, unknown>>
}

/** `params[key]` as a non-empty string; `INVALID_REQUEST` naming the key otherwise. */
export function adminRpcString(params: Readonly<Record<string, unknown>>, key: string): string {
  const value = params[key]
  if (typeof value !== 'string' || value.trim() === '')
    throw new AdminRpcError('INVALID_REQUEST', `params.${key} must be a non-empty string`)
  return value
}
