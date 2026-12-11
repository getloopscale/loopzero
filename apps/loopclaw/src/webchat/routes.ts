import { createHostedChat, hashedSessionScope } from 'loopzero/server/http'

import { bearerCheck, MIN_BEARER_TOKEN_LENGTH } from 'loopzero-http/guards'
import type { BrowserAccess } from 'loopzero-host/browser-access'
import { withApprovals } from './approval-routes.js'
import { withComposer } from './composer.js'
import { asWebchatOwner } from './chat-id.js'
import type { WebApprovals } from './web-approvals.js'
import { type ScheduledAnswer, withScheduled } from './scheduled-routes.js'
import type { TalkRoutes } from 'loopzero-host/talk'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { MAX_MESSAGE_BYTES } from '../control-plane/limits.js'
import { TRUSTED_IDENTITY_HEADER } from '../control-plane/trusted-proxy.js'
import type { TurnRunner } from '../control-plane/turn.js'
import { createWebchatRun } from './create-run.js'
import { webchatAssets } from './page.js'
import { RewindTurnError } from '../sessions/chat-sessions.js'
import { WEBCHAT_OVERVIEW_PATH, WEBCHAT_REWIND_PATH, WEBCHAT_ROUTE } from './paths.js'
import { withDictation } from './dictation-route.js'
import { withReplyMark } from './reply-mark.js'

/** A scheduled job as the page lists it: no prompt and no target, which may name a private chat. */
export interface WebchatScheduleSummary {
  readonly id: string
  readonly name?: string
  readonly cron: string
  readonly timezone?: string
}

/** What the page shows beside the chat. Read on each request, so a job added by the agent shows on the next load. */
export interface WebchatOverview {
  readonly model: string
  readonly platforms: readonly string[]
  readonly schedules: readonly WebchatScheduleSummary[]
  /** What the composer offers (#56): the models a message may pick, the `/think` levels, the permission modes. */
  readonly composer?: {
    readonly models: readonly string[]
    readonly efforts: readonly string[]
    /** Each model's context window in tokens, where it is known. */
    readonly contextWindows: Readonly<Record<string, number>>
    /** The permission modes, offered to an owner's browser on an instance with a shell; empty otherwise. */
    readonly permissions: readonly string[]
    /** The mode a chat starts in: `default`, which follows the instance. */
    readonly permission: string
    /** What `default` means on this instance: `full` when `LOOPCLAW_ELEVATED=on`, else `ask`. */
    readonly instancePermission?: string
    /** Whether the composer may dictate (#76): a key reaches the speech endpoint and the caller is the owner. */
    readonly dictation?: boolean
  }
}

export interface WebchatRoutesOptions {
  /** The WebChat token every chat post must carry; at least 32 characters. */
  readonly token: string
  /** Trusted-proxy mode is on: a chat post marked by the listener needs no bearer token. */
  readonly trustedProxy?: boolean
  /** Visitor access (OC-143): says whether a proxy-authenticated identity holds an unexpired grant. Default: every identity is let in. */
  readonly visitorAllowed?: (identity: string) => boolean
  /** The turn runner of one chat: its turns share the chat's session agent, and no other chat's. */
  readonly turnFor: (chatId: string) => TurnRunner
  /**
   * `POST /webchat/rewind`: move one chat back to just before the owner's `beforeUserTurn`-th
   * message (#61). Throws `RewindTurnError` for a message the chat does not have. Default: 404.
   */
  readonly rewind?: (chatId: string, beforeUserTurn: number) => Promise<void>
  /** Where the built page assets are (`build:web` writes them). */
  readonly assetsDir: string | URL
  /** What `GET /webchat/overview` answers. Default: the route answers 404. */
  readonly overview?: () => WebchatOverview | Promise<WebchatOverview>
  /** The models a chat post's composer may pick (#56). Default: none, so a pick is refused. */
  readonly models?: () => readonly string[]
  /** Where a finished turn's usage line goes (B-400 FR-004). Default: nowhere. */
  readonly write?: (line: string) => void
  /** Transcribe a recording for the composer (#76); without it `/webchat/dictation` is not served. */
  readonly dictate?: (audio: Uint8Array, mediaType: string, signal: AbortSignal) => Promise<string>
  /**
   * Browser access (OC-129, OC-153): its routes are served first, and a chat post or the overview is
   * also let in by a live session cookie a paired browser or a Telegram Mini App holds.
   */
  readonly access?: BrowserAccess
  /**
   * Talk mode (OC-100, OC-101): the routes under `/webchat/talk`, behind the same gate as a chat
   * post. Only the capture worklet, static script the browser loads without headers, is let through.
   */
  readonly talk?: { readonly routes: TalkRoutes; readonly path: string }
  /**
   * Added in #54: the shell commands of the owner's WebChat chats waiting for an answer, served on
   * `/webchat/approvals` to an owner's browser session or the control token. Default: 404.
   */
  readonly approvals?: { readonly queue: WebApprovals; readonly controlToken: string | undefined }
  /**
   * What the jobs scheduled from one owner chat answered, oldest first (#53), served on
   * `GET /webchat/scheduled?chat=<id>` to an owner's browser session. Default: 404.
   */
  readonly scheduled?: (chatId: string) => readonly ScheduledAnswer[]
}

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * The `/webchat` routes, mounted by the framework's hosted chat. A chat post is refused 401 before
 * anything is parsed and before any agent exists unless it carries the WebChat token (or, in
 * trusted-proxy mode, the listener's identity header, then 403 for an identity without a grant). A
 * token below the bearer minimum is refused here, at the gate's owner.
 */
export function createWebchatRoutes(
  options: WebchatRoutesOptions,
): (request: Request) => Promise<Response> {
  if (options.token.length < MIN_BEARER_TOKEN_LENGTH) {
    throw new LoopClawConfigError(
      `LOOPCLAW_WEBCHAT_TOKEN must be at least ${MIN_BEARER_TOKEN_LENGTH} characters`,
      {
        variable: 'LOOPCLAW_WEBCHAT_TOKEN',
      },
    )
  }
  const accepts = bearerCheck(options.token)
  const { turnFor, write } = options
  const auth = (request: Request): { identity?: string } | Response => {
    const identity =
      options.trustedProxy === true ? (request.headers.get(TRUSTED_IDENTITY_HEADER) ?? '') : ''
    if (identity === '') {
      if (accepts(request.headers.get('authorization') ?? undefined)) return {}
      if (options.access?.sessionOf(request) !== undefined) return {}
      return new Response(null, {
        status: 401,
        headers: { 'www-authenticate': 'Bearer', ...NO_STORE },
      })
    }
    if (options.visitorAllowed?.(identity) === false) {
      return new Response(null, { status: 403, headers: NO_STORE })
    }
    return { identity }
  }
  const chat = createHostedChat({
    route: WEBCHAT_ROUTE,
    createRun: (message, chatId, signal) =>
      createWebchatRun(turnFor, signal, write)(message, chatId),
    auth,
    assetsDir: options.assetsDir,
    maxBodyBytes: MAX_MESSAGE_BYTES,
    sessionScope: hashedSessionScope,
    assets: webchatAssets(options.assetsDir),
    title: 'LoopClaw',
    missingBundleMessage: 'run the build:web script of the loopclaw package\n',
  })
  const { overview, access, talk, rewind } = options
  // The composer's files, model and effort are taken out of a chat post before the hosted chat reads it (#56).
  const composed = withComposer(
    chat,
    (request) => !(auth(request) instanceof Response),
    options.models ?? (() => []),
  )
  const viewed = overview === undefined ? composed : withOverview(composed, auth, overview)
  const rewound = rewind === undefined ? viewed : withRewind(viewed, auth, rewind, write ?? (() => undefined))
  const marked = withReplyMark(rewound, auth, write ?? (() => undefined))
  const served = options.dictate === undefined ? marked : withDictation(marked, auth, options.dictate)
  const spoken = talk === undefined ? served : withTalk(served, auth, talk)
  // A browser holding an owner's session chats as the owner (#52); a proxy-authenticated visitor never does.
  const ownerSession = (request: Request): boolean =>
    access !== undefined &&
    !(
      options.trustedProxy === true && (request.headers.get(TRUSTED_IDENTITY_HEADER) ?? '') !== ''
    ) &&
    access.sessionOf(request) !== undefined
  const approvals = options.approvals
  const control =
    approvals?.controlToken === undefined ? undefined : bearerCheck(approvals.controlToken)
  const answered =
    options.scheduled === undefined
      ? spoken
      : withScheduled(spoken, ownerSession, options.scheduled)
  const routes =
    approvals === undefined
      ? answered
      : withApprovals(
          answered,
          (request) =>
            ownerSession(request) ||
            control?.(request.headers.get('authorization') ?? undefined) === true,
          approvals.queue,
        )
  if (access === undefined) return routes
  return async (request) =>
    (await access.handle(request)) ?? asWebchatOwner(ownerSession(request), () => routes(request))
}

/** What a page may name as a chat id: the ids it draws itself (`randomId`), and nothing that reaches a path. */
const CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * `POST /webchat/rewind` with `{ sessionId, beforeUserTurn }`, behind the gate of a chat post, the
 * chat id scoped to the caller's identity as a chat post's is (#61). 204 when done, 400 for a body
 * that names no chat or no message, 409 for a message the chat does not have.
 */
function withRewind(
  next: (request: Request) => Promise<Response>,
  auth: (request: Request) => { identity?: string } | Response,
  rewind: (chatId: string, beforeUserTurn: number) => Promise<void>,
  write: (line: string) => void,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (new URL(request.url).pathname !== WEBCHAT_REWIND_PATH) return next(request)
    const allowed = auth(request)
    if (allowed instanceof Response) return allowed
    if (request.method !== 'POST')
      return new Response(null, { status: 405, headers: { allow: 'POST', ...NO_STORE } })
    const body = (await request.json().catch(() => undefined)) as
      | { sessionId?: unknown; beforeUserTurn?: unknown }
      | undefined
    const { sessionId, beforeUserTurn } = body ?? {}
    if (
      typeof sessionId !== 'string' ||
      !CHAT_ID.test(sessionId) ||
      !Number.isInteger(beforeUserTurn) ||
      (beforeUserTurn as number) < 1
    ) {
      return Response.json(
        { error: 'expected { sessionId, beforeUserTurn } with beforeUserTurn counted from 1' },
        { status: 400, headers: NO_STORE },
      )
    }
    const scope =
      allowed.identity === undefined || allowed.identity === ''
        ? ''
        : await hashedSessionScope(allowed.identity)
    try {
      await rewind(`${scope}${sessionId}`, beforeUserTurn as number)
    } catch (error) {
      if (!(error instanceof RewindTurnError)) throw error
      // The page tells the owner the details are in the log.
      write(`loopclaw: webchat rewind refused: ${error.message}`)
      return Response.json({ error: error.message }, { status: 409, headers: NO_STORE })
    }
    return new Response(null, { status: 204, headers: NO_STORE })
  }
}

/** The overview sits behind the gate of a chat post: it names the model and the owner's jobs. */
function withOverview(
  chat: (request: Request) => Promise<Response>,
  auth: (request: Request) => { identity?: string } | Response,
  overview: () => WebchatOverview | Promise<WebchatOverview>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (new URL(request.url).pathname !== WEBCHAT_OVERVIEW_PATH) return chat(request)
    const allowed = auth(request)
    if (allowed instanceof Response) return allowed
    if (request.method !== 'GET')
      return new Response(null, { status: 405, headers: { allow: 'GET', ...NO_STORE } })
    return Response.json(await overview(), { headers: NO_STORE })
  }
}

/**
 * The talk routes behind the chat's gate. Public, as the page's own assets are, because a worklet
 * or worker loads them without headers: the capture worklet, and a GET of the on-device wake
 * detector's worker and pinned engine and model files (OC-101), none of which holds anything of
 * this instance. The description that names the wake words stays behind the gate.
 */
function withTalk(
  next: (request: Request) => Promise<Response>,
  auth: (request: Request) => { identity?: string } | Response,
  talk: { readonly routes: TalkRoutes; readonly path: string },
): (request: Request) => Promise<Response> {
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname !== talk.path && !pathname.startsWith(`${talk.path}/`)) return next(request)
    const isPublic =
      pathname === `${talk.path}/capture-worklet.js` ||
      (request.method === 'GET' && pathname.startsWith(`${talk.path}/wake/`))
    if (!isPublic) {
      const allowed = auth(request)
      if (allowed instanceof Response) return allowed
    }
    return (await talk.routes.handle(request)) ?? next(request)
  }
}
