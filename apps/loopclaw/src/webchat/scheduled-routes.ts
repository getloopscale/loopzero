import { WEBCHAT_SCHEDULED_PATH } from './paths.js'

const NO_STORE = { 'cache-control': 'no-store' }
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** One answer a scheduled job sent to an owner chat. */
export interface ScheduledAnswer {
  /** Unix ms. */
  readonly at: number
  readonly text: string
}

/**
 * `GET /webchat/scheduled?chat=<id>` ahead of `next` (getloopscale/loopzero#53): `{ messages }`, the
 * answers of the jobs scheduled from that chat, for an owner's browser session only. A WebChat chat
 * has no adapter to push to, so its jobs answer into the local inbox and the page reads them here.
 */
export function withScheduled(
  next: (request: Request) => Promise<Response>,
  isOwner: (request: Request) => boolean,
  read: (chatId: string) => readonly ScheduledAnswer[],
): (request: Request) => Promise<Response> {
  return (request) => {
    const url = new URL(request.url)
    if (url.pathname !== WEBCHAT_SCHEDULED_PATH) return next(request)
    if (!isOwner(request))
      return Promise.resolve(
        Response.json(
          { error: 'unauthorized', message: 'Only the owner reads scheduled answers: run loopclaw open.' },
          { status: 401, headers: NO_STORE },
        ),
      )
    if (request.method !== 'GET')
      return Promise.resolve(new Response(null, { status: 405, headers: { allow: 'GET', ...NO_STORE } }))
    const chatId = url.searchParams.get('chat') ?? ''
    if (!CHAT_ID.test(chatId))
      return Promise.resolve(Response.json({ error: 'expected ?chat=<chat id>' }, { status: 400, headers: NO_STORE }))
    const messages = read(chatId).map(({ at, text }) => ({ at, text }))
    return Promise.resolve(Response.json({ messages }, { headers: NO_STORE }))
  }
}
