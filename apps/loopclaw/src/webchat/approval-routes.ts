import type { PersonAnswer } from '../tools/exec-approval.js'
import { WEBCHAT_APPROVALS_PATH } from './paths.js'
import type { WebApprovals } from './web-approvals.js'

const NO_STORE = { 'cache-control': 'no-store' }
const ANSWERS: readonly PersonAnswer[] = ['once', 'always', 'deny']
const ID = /^[0-9a-f-]{36}$/

/**
 * The owner's side of web approvals (getloopscale/loopzero#54), ahead of `next`:
 *
 * - `GET /webchat/approvals`: `{ pending: [{ id, command, expiresAt }] }`;
 * - `POST /webchat/approvals/<id>` with `{"answer": "once" | "always" | "deny"}`: 204, 404 when that
 *   command no longer waits, 400 for another answer.
 *
 * `isOwner` lets in an owner's browser session or the control token, never the WebChat token alone.
 */
export function withApprovals(
  next: (request: Request) => Promise<Response>,
  isOwner: (request: Request) => boolean,
  approvals: WebApprovals,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname !== WEBCHAT_APPROVALS_PATH && !pathname.startsWith(`${WEBCHAT_APPROVALS_PATH}/`))
      return next(request)
    if (!isOwner(request))
      return Response.json(
        { error: 'unauthorized', message: 'Only the owner answers a command: run loopclaw open.' },
        { status: 401, headers: NO_STORE },
      )
    if (pathname === WEBCHAT_APPROVALS_PATH) {
      if (request.method !== 'GET')
        return new Response(null, { status: 405, headers: { allow: 'GET', ...NO_STORE } })
      const pending = approvals
        .pending()
        .map(({ id, command, expiresAt }) => ({ id, command, expiresAt }))
      return Response.json({ pending }, { headers: NO_STORE })
    }
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST', ...NO_STORE } })
    const id = pathname.slice(WEBCHAT_APPROVALS_PATH.length + 1)
    const body = (await request.json().catch(() => undefined)) as { answer?: unknown } | undefined
    const answer = body?.answer
    if (
      !ID.test(id) ||
      typeof answer !== 'string' ||
      !(ANSWERS as readonly string[]).includes(answer)
    )
      return Response.json(
        { error: 'expected {"answer": "once" | "always" | "deny"} for a command id' },
        { status: 400, headers: NO_STORE },
      )
    return approvals.decide(id, answer as PersonAnswer)
      ? new Response(null, { status: 204, headers: NO_STORE })
      : Response.json(
          { error: 'not_found', message: 'That command is no longer waiting.' },
          { status: 404, headers: NO_STORE },
        )
  }
}
