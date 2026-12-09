/**
 * M27 (ADR-0041) — channel webhook routes: `POST /api/agents/<name>/channels/<platform>/webhook`.
 *
 * Auto-generates a per-platform inbound webhook endpoint that VALIDATES the platform signature
 * (reusing the existing webhook `VerifyFn` providers — Slack/Telegram/Discord — never a hand-rolled
 * scheme) and hands the parsed payload to an injected `onMessage` seam. The seam is where an app
 * wires the SDK gateway package (`loopzero-gateway-*`) that translates the payload into an agent
 * turn — LoopZero provides the route + signature gate, NOT the gateway's parsing (G2 / it does not
 * reimplement the gateway).
 */
import type { JobBackend, JobSettle } from '../jobs/job-backend.js'
import type { SubscribeFn } from '../webhook/providers/whatsapp.js'
import type { ChallengeFn, VerifyFn } from '../webhook/webhook-types.js'

const CHANNEL_PATH = /^\/api\/agents\/([^/]+)\/channels\/([^/]+)\/webhook$/

/** Parsed `{ agent, platform }` from a channel webhook path, or `null` when it doesn't match. */
export function parseChannelPath(urlPath: string): { agent: string; platform: string } | null {
  const match = CHANNEL_PATH.exec(urlPath)
  if (!match) return null
  return { agent: decodeURIComponent(match[1]), platform: decodeURIComponent(match[2]) }
}

/** True when `urlPath` targets a channel webhook (dev/prod routing branches on this). */
export function isChannelPath(urlPath: string): boolean {
  return CHANNEL_PATH.test(urlPath)
}

/** The inbound message handed to the app after signature validation passes. */
export interface ChannelMessage {
  agent: string
  platform: string
  /** The parsed JSON payload from the platform (the gateway translates this to an agent turn). */
  payload: unknown
}

export interface ChannelWebhookConfig {
  /** Per-platform signature validators (e.g. `{ slack: slack({...}), telegram: telegram({...}) }`). */
  validators: Record<string, VerifyFn>
  /**
   * Per-platform responders for the GET a platform sends to VERIFY the endpoint before it will
   * subscribe it (e.g. `{ whatsapp: whatsappSubscribe({ verifyToken }) }`).
   *
   * Separate from `validators` because it answers a different question at a different moment: a
   * validator authenticates a delivery, this authenticates a subscription request, and a platform
   * may need one, both, or neither. Per-platform rather than a bare `verifyToken` on this config,
   * because the query parameters are Meta's — shared with Instagram and Messenger, not universal —
   * and putting them here would bake one platform's shape into the seam (#556).
   *
   * A platform with no entry answers 405 on a GET: the route exists and does not do that.
   */
  subscribe?: Record<string, SubscribeFn>
  /**
   * Per-platform readers for the handshake a platform sends as a signed POST instead of a GET (e.g.
   * `{ slack: slackChallenge() }` for Slack's `url_verification`). When one finds a challenge in a
   * delivery whose signature checked out, the challenge is echoed as `text/plain` and `onMessage`
   * does not run: a handshake is not a message.
   */
  challenge?: Record<string, ChallengeFn>
  /**
   * Handoff seam — wire the SDK gateway / agent here. Invoked only after signature validation, and
   * awaited before the 200: a slow handler makes the platform wait, and a process that stops while
   * it runs loses the message. Pass exactly one of `onMessage` and `enqueue`.
   */
  onMessage?: (message: ChannelMessage) => void | Promise<void>
  /**
   * Accept and enqueue: write a job holding the `ChannelMessage` and answer 200 only once it is
   * stored, so the platform is acknowledged fast and a process that stops right after loses
   * nothing. A delivery that cannot be stored answers 503, which platforms deliver again.
   */
  enqueue?: ChannelEnqueue
}

/** Where `handleChannelWebhook` writes a delivery when it accepts and enqueues. */
export interface ChannelEnqueue {
  /** The job store. `PostgresJobBackend` keeps the job through a restart. */
  backend: JobBackend
  /** The job that handles the message; its input is the `ChannelMessage`. */
  job: string
  /**
   * The platform's id for this delivery (Slack `event_id`, Telegram `update_id`). It becomes the
   * idempotency key, kept for `keepKeyForSeconds` after the job finished, so a redelivery is one
   * job. Return `undefined` when the payload has none; the delivery is then queued each time.
   */
  eventId: (message: ChannelMessage) => string | undefined
  /** The conversation, so its messages run one at a time (see `concurrencyKey` on enqueue). */
  concurrencyKey?: (message: ChannelMessage) => string | undefined
  /** How long a finished delivery's id is kept (default one day, longer than platforms retry). */
  keepKeyForSeconds?: number
  /**
   * Wait this long after a conversation's latest message before answering, so messages sent in a
   * row are answered together (see `settle` on enqueue). Applies to a message with a
   * `concurrencyKey`; one without is queued as is.
   */
  settle?: JobSettle
}

const DEFAULT_KEEP_EVENT_SECONDS = 24 * 60 * 60

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * Answer the platform's endpoint-verification GET.
 *
 * `text/plain` and the bare challenge are not a style choice: Meta compares the response body to
 * the challenge it sent, so a JSON envelope fails verification while looking like a success.
 *
 * 405 rather than 404 for a platform with a validator and no responder — the platform IS
 * configured, and answering "not found" would send the reader looking for a validator that is
 * already there.
 */
async function handleSubscribe(
  request: Request,
  platform: string,
  config: ChannelWebhookConfig,
): Promise<Response> {
  const subscribe = config.subscribe?.[platform]
  if (subscribe === undefined) {
    return jsonError(
      405,
      'SUBSCRIBE_UNSUPPORTED',
      `Platform '${platform}' declared no subscribe handshake. Add one to \`subscribe\` (e.g. whatsappSubscribe({ verifyToken })).`,
    )
  }

  const result = await subscribe(request)
  if (!result.ok) {
    return jsonError(401, 'INVALID_SUBSCRIBE', `Subscribe handshake failed: ${result.reason}`)
  }

  return new Response(result.challenge, {
    status: 200,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

/**
 * Handle one channel webhook request. `target` is either the request path (parsed as
 * `/api/agents/<name>/channels/<platform>/webhook`) or an explicit `{ agent, platform }` for an app
 * that serves the webhook on its own route. Returns:
 *   404 UNKNOWN_PLATFORM — no validator configured for `<platform>`
 *   400 BAD_REQUEST      — path is not a channel webhook, or the body is not JSON
 *   401 INVALID_SIGNATURE — the platform signature check failed (negative case)
 *   405 SUBSCRIBE_UNSUPPORTED — a GET on a platform that declared no `subscribe` responder
 *   200 `<challenge>`    — subscribe handshake accepted (text/plain, per Meta's requirement), or a
 *                          signed POST handshake a `challenge` reader recognised (Slack)
 *   200 { ok: true }     — validated + handed to `onMessage`, or stored as a job by `enqueue`
 *   503 ENQUEUE_FAILED   — `enqueue` could not store the job; the platform delivers again
 */
export async function handleChannelWebhook(
  request: Request,
  target: string | { readonly agent: string; readonly platform: string },
  config: ChannelWebhookConfig,
): Promise<Response> {
  if ((config.onMessage === undefined) === (config.enqueue === undefined)) {
    throw new Error(
      'handleChannelWebhook: pass either onMessage or enqueue, exactly one of them, to say what ' +
        'happens to a delivery whose signature checked out.',
    )
  }
  const parsed = typeof target === 'string' ? parseChannelPath(target) : target
  if (parsed === null) {
    return jsonError(
      400,
      'BAD_REQUEST',
      'Path must be /api/agents/<name>/channels/<platform>/webhook.',
    )
  }
  if (!Object.hasOwn(config.validators, parsed.platform)) {
    return jsonError(
      404,
      'UNKNOWN_PLATFORM',
      `No validator configured for platform '${parsed.platform}'.`,
    )
  }

  // The handshake is answered BEFORE the delivery path, and only for GET. It carries no body and no
  // signature — the token in the query IS the credential — so running it through the validator
  // would reject every real verification attempt.
  if (request.method === 'GET') return await handleSubscribe(request, parsed.platform, config)

  const verify = config.validators[parsed.platform]

  // Validate the signature against a CLONE so the body stays readable for the payload parse.
  const verifyResult = await verify(request.clone())
  if (!verifyResult.ok) {
    return jsonError(
      401,
      'INVALID_SIGNATURE',
      `Signature validation failed: ${verifyResult.reason}`,
    )
  }

  let payload: unknown
  try {
    payload = await request.json()
  } catch {
    return jsonError(400, 'BAD_REQUEST', 'Request body must be JSON.')
  }

  const challenge = config.challenge?.[parsed.platform]?.(payload) ?? null
  if (challenge !== null) {
    return new Response(challenge, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  const message: ChannelMessage = { agent: parsed.agent, platform: parsed.platform, payload }
  if (config.enqueue !== undefined) {
    const stored = await enqueueDelivery(config.enqueue, message)
    if (!stored.ok) {
      return jsonError(503, 'ENQUEUE_FAILED', `The delivery could not be queued: ${stored.reason}`)
    }
  } else {
    await config.onMessage?.(message)
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

/** Write the delivery as a job; a failure is returned, not thrown, so the route can answer 503. */
async function enqueueDelivery(
  target: ChannelEnqueue,
  message: ChannelMessage,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const eventId = target.eventId(message)
  const concurrencyKey = target.concurrencyKey?.(message)
  try {
    await target.backend.enqueue({
      name: target.job,
      input: message,
      idempotencyKey: eventId === undefined ? undefined : `${message.platform}:${eventId}`,
      keepKeyForSeconds:
        eventId === undefined
          ? undefined
          : (target.keepKeyForSeconds ?? DEFAULT_KEEP_EVENT_SECONDS),
      concurrencyKey,
      settle: concurrencyKey === undefined ? undefined : target.settle,
    })
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
