import { useCallback, useEffect, useState } from 'react'

/**
 * How the operator pages reach the instance: the admin RPC endpoint and the browser-access admin
 * route, both behind the control token (`LOOPCLAW_CONTROL_TOKEN`). `src/control-plane/` spells the
 * same paths for the server, tied by a test. A browser that holds an owner's session (paired, signed
 * in by `loopclaw open`, or a Telegram Mini App) reaches both under `/webchat/operator/` with its
 * cookie instead, and the server adds the token (`src/webchat/owner-operator.ts`, #55).
 */
export const OPERATOR_RPC = '/api/v1/admin/rpc'
export const OPERATOR_BROWSERS = '/control/browsers'
export const OWNER_OPERATOR_RPC = '/webchat/operator/rpc'
export const OWNER_OPERATOR_BROWSERS = '/webchat/operator/browsers'

/** The owner's browser session, standing in for the control token. */
export const OWNER_SESSION: unique symbol = Symbol('the owner browser session')

/** What an operator call is made with: the control token the owner typed, or the owner's browser session. */
export type OperatorCredential = string | typeof OWNER_SESSION

/** The path to call and the headers that authorize it, for `credential`. */
function reach(
  credential: OperatorCredential,
  tokenPath: string,
  sessionPath: string,
): { path: string; headers: Record<string, string> } {
  return credential === OWNER_SESSION
    ? { path: sessionPath, headers: {} }
    : { path: tokenPath, headers: { authorization: `Bearer ${credential}` } }
}
/** The Web Push service worker the instance serves (`src/control-plane/web-push.ts` spells it, tied by a test). */
export const PUSH_WORKER = '/webchat/push-worker.js'
/** `/webchat` itself, which the worker's `Service-Worker-Allowed` header permits. */
export const PUSH_SCOPE = '/webchat'

const KEY = 'loopclaw.operator.token'
let inMemory: string | undefined

/** The control token for the tab's life: `sessionStorage`, or memory where storage is refused. */
export function readOperatorToken(): string | undefined {
  try {
    return sessionStorage.getItem(KEY) ?? inMemory
  } catch {
    // Storage refused: the in-memory copy is all there is.
    return inMemory
  }
}

export function writeOperatorToken(token: string | undefined): void {
  inMemory = token
  try {
    if (token === undefined) sessionStorage.removeItem(KEY)
    else sessionStorage.setItem(KEY, token)
  } catch {
    // Storage refused: the token lives in memory until the page closes.
  }
}

/** What a call answered: the payload, or why there is none. */
export type OperatorResult<T> =
  | { readonly ok: true; readonly payload: T }
  | {
      readonly ok: false
      /** `unauthorized`: the token was refused; `off`: the route is not served; `refused`: the method said no. */
      readonly kind: 'unauthorized' | 'off' | 'refused'
      readonly message: string
    }

type ErrorBody = { error?: { message?: unknown } | string; message?: unknown } | undefined

function errorMessage(response: Response, body: ErrorBody): string {
  const error = body?.error
  if (typeof error === 'object' && typeof error.message === 'string') return error.message
  if (typeof body?.message === 'string') return body.message
  return `${response.status} ${response.statusText}`.trim()
}

/** Classify a response that is not a success the same way for both routes. */
async function failure(response: Response): Promise<OperatorResult<never>> {
  if (response.status === 401)
    return { ok: false, kind: 'unauthorized', message: 'The control token was refused.' }
  const body = (await response.json().catch(() => undefined)) as ErrorBody
  // A route that is on names its refusal; a 404 that names nothing is a path nobody serves.
  if (
    response.status === 404 &&
    typeof body?.error !== 'object' &&
    typeof body?.message !== 'string'
  )
    return { ok: false, kind: 'off', message: 'The instance does not serve this route.' }
  return { ok: false, kind: 'refused', message: errorMessage(response, body) }
}

/** Call one admin RPC method with the control token or the owner's session. */
export async function callOperator<T>(
  token: OperatorCredential,
  method: string,
  params?: unknown,
): Promise<OperatorResult<T>> {
  const { path, headers } = reach(token, OPERATOR_RPC, OWNER_OPERATOR_RPC)
  const response = await fetch(path, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(params === undefined ? { method } : { method, params }),
  })
  if (!response.ok) return failure(response)
  const body = (await response.json()) as { ok: boolean; payload?: T }
  return { ok: true, payload: body.payload as T }
}

/** Call the browser-access admin route (`GET`, `POST .../approve`, `DELETE .../<id>`) with the control token. */
export async function callBrowsers<T>(
  token: OperatorCredential,
  request: {
    readonly method: 'GET' | 'POST' | 'DELETE'
    readonly suffix?: string
    readonly body?: unknown
  },
): Promise<OperatorResult<T>> {
  const { path, headers } = reach(token, OPERATOR_BROWSERS, OWNER_OPERATOR_BROWSERS)
  const response = await fetch(`${path}${request.suffix ?? ''}`, {
    method: request.method,
    headers: {
      ...headers,
      ...(request.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
  })
  if (!response.ok) {
    // This route is served only while browser access is on; off, the path is not this route's.
    if (response.status === 404 && request.method === 'GET')
      return { ok: false, kind: 'off', message: 'Browser pairing is off.' }
    return failure(response)
  }
  return { ok: true, payload: (response.status === 204 ? null : await response.json()) as T }
}

/** Added in #54: the shell commands waiting for the owner's answer (`src/webchat/approval-routes.ts`). */
export const WEBCHAT_APPROVALS = '/webchat/approvals'

/** A command waiting for the owner's answer. */
export interface WaitingCommand {
  readonly id: string
  readonly command: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** List the commands waiting for an answer, with the owner's session or the control token. */
export async function readWaitingCommands(
  credential: OperatorCredential,
): Promise<OperatorResult<{ pending: WaitingCommand[] }>> {
  const { path, headers } = reach(credential, WEBCHAT_APPROVALS, WEBCHAT_APPROVALS)
  const response = await fetch(path, { headers })
  if (!response.ok) return failure(response)
  return { ok: true, payload: (await response.json()) as { pending: WaitingCommand[] } }
}

/** Answer a waiting command: run it once, always, or refuse it. */
export async function answerWaitingCommand(
  credential: OperatorCredential,
  id: string,
  answer: 'once' | 'always' | 'deny',
): Promise<OperatorResult<null>> {
  const { path, headers } = reach(credential, WEBCHAT_APPROVALS, WEBCHAT_APPROVALS)
  const response = await fetch(`${path}/${encodeURIComponent(id)}`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ answer }),
  })
  return response.ok ? { ok: true, payload: null } : failure(response)
}

/** What the jobs scheduled from one owner chat answered (`src/webchat/scheduled-routes.ts`, #53). */
export const WEBCHAT_SCHEDULED = '/webchat/scheduled'

/** One answer a scheduled job sent to this chat. */
export interface ScheduledAnswer {
  /** Unix ms. */
  readonly at: number
  readonly text: string
}

/** Read the answers of the jobs scheduled from `chatId`, with the owner's session. */
export async function readScheduledAnswers(chatId: string): Promise<OperatorResult<{ messages: ScheduledAnswer[] }>> {
  const response = await fetch(`${WEBCHAT_SCHEDULED}?chat=${encodeURIComponent(chatId)}`)
  if (!response.ok) return failure(response)
  return { ok: true, payload: (await response.json()) as { messages: ScheduledAnswer[] } }
}

/** A read the page shows: loading, its result, and a way to read it again. */
export interface OperatorRead<T> {
  readonly result: OperatorResult<T> | undefined
  readonly reload: () => void
}

/**
 * Read `load` when the page opens, again on `reload`, and every `everyMs` while the page is open.
 * A network failure reads as a refusal naming it, so the page says what went wrong.
 */
export function useOperatorRead<T>(
  load: () => Promise<OperatorResult<T>>,
  everyMs?: number,
): OperatorRead<T> {
  const [result, setResult] = useState<OperatorResult<T>>()
  const [round, setRound] = useState(0)
  const reload = useCallback(() => setRound((n) => n + 1), [])
  useEffect(() => {
    let live = true
    const read = (): void => {
      load()
        .then((next) => {
          if (live) setResult(next)
        })
        .catch((error: unknown) => {
          if (live)
            setResult({
              ok: false,
              kind: 'refused',
              message: error instanceof Error ? error.message : String(error),
            })
        })
    }
    read()
    const timer = everyMs === undefined ? undefined : setInterval(read, everyMs)
    return () => {
      live = false
      if (timer !== undefined) clearInterval(timer)
    }
  }, [load, everyMs, round])
  return { result, reload }
}
