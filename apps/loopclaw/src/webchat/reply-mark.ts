import { hashedSessionScope } from 'loopzero/server/http'

import { WEBCHAT_MARK_PATH } from './paths.js'

const NO_STORE = { 'cache-control': 'no-store' }

/** What a page may name as a chat id: the ids it draws itself, and nothing that reaches a path. */
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** A reply's mark: good, bad, or `none` to clear it. */
export type ReplyMark = 'good' | 'bad' | 'none'

const MARKS: readonly string[] = ['good', 'bad', 'none'] satisfies ReplyMark[]

/**
 * `POST /webchat/reaction` with `{ sessionId, reply, mark }`, behind the gate of a chat post
 * (getloopscale/loopzero#75). `reply` counts the chat's replies from 1. The mark goes to the LoopClaw
 * log, so the owner can find the answers marked bad; it is never sent to the model. 204 when
 * written, 400 for a body that names no chat, no reply or no mark.
 */
export function withReplyMark(
  next: (request: Request) => Promise<Response>,
  auth: (request: Request) => { identity?: string } | Response,
  write: (line: string) => void,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (new URL(request.url).pathname !== WEBCHAT_MARK_PATH) return next(request)
    const allowed = auth(request)
    if (allowed instanceof Response) return allowed
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST', ...NO_STORE } })
    const body = (await request.json().catch(() => undefined)) as
      | { sessionId?: unknown; reply?: unknown; mark?: unknown }
      | undefined
    const { sessionId, reply, mark } = body ?? {}
    if (
      typeof sessionId !== 'string' ||
      !CHAT_ID.test(sessionId) ||
      !Number.isInteger(reply) ||
      (reply as number) < 1 ||
      typeof mark !== 'string' ||
      !MARKS.includes(mark)
    ) {
      return Response.json(
        { error: 'expected { sessionId, reply, mark } with reply counted from 1 and mark good, bad or none' },
        { status: 400, headers: NO_STORE },
      )
    }
    const scope =
      allowed.identity === undefined || allowed.identity === ''
        ? ''
        : await hashedSessionScope(allowed.identity)
    const what = mark === 'none' ? 'unmarked' : `marked ${mark}`
    write(`webchat: reply ${String(reply)} of chat ${scope}${sessionId} ${what}\n`)
    return new Response(null, { status: 204, headers: NO_STORE })
  }
}
