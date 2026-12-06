import type { GatewayContext, OutboundAttachment, SendResult } from 'loopzero-gateway'

import { ReplyDeliveryError } from './errors.js'

/** The reply path of one message, as a gateway handler receives it. */
export type ReplyContext = Pick<GatewayContext, 'event' | 'reply'>

/** One reply's text and the rendering hint it carries. */
export interface ReplyText {
  readonly text: string
  readonly format?: 'plain' | 'markdown' | 'html'
}

/**
 * Send one reply and fail loudly when it does not arrive.
 *
 * - A platform that answers `ok: false` raises {@link ReplyDeliveryError} with its send error code.
 * - When `turnFailure` is given (the turn this reply answers had already failed), that error rides
 *   along: as the `cause` of a refused reply, and beside the send's own error in an
 *   `AggregateError` when `reply` throws. The runner's `on_error` then sees why the person was
 *   answered at all.
 */
export async function deliverReply(
  ctx: ReplyContext,
  reply: ReplyText,
  turnFailure?: { readonly error: unknown },
): Promise<void> {
  let result: SendResult
  try {
    result = await ctx.reply(reply.text, reply.format ? { format: reply.format } : {})
  } catch (error) {
    if (turnFailure === undefined) throw error
    throw new AggregateError(
      [turnFailure.error, error],
      `${ctx.event.platform}: the turn failed and its reply could not be sent`,
    )
  }
  if (!result.ok) {
    throw new ReplyDeliveryError(
      ctx.event.platform,
      result.error?.code ?? 'unknown',
      turnFailure === undefined ? undefined : { cause: turnFailure.error },
    )
  }
}

/** What {@link replyWithAttachments} sends. */
export interface AttachedReply {
  /** The reply's text and send options, as `GatewayContext.reply` takes them. */
  readonly text: string
  readonly options?: Parameters<GatewayContext['reply']>[1]
  /** Files to send with the text; none sends the text as it is. */
  readonly attachments: readonly OutboundAttachment[]
  /**
   * The line added under the text when the platform's adapter cannot send attachments, saying
   * where the files can be found instead.
   */
  readonly unsupportedNote: string
}

/**
 * One reply carrying `attachments` when there are any. An adapter that refuses one of their kinds
 * answers the whole message with `attachments_unsupported`; the same bytes then go again as files,
 * which most platforms take and many play or show in place (a video the adapter has no player kind
 * for, say). Refused again, the text goes alone with `unsupportedNote` under it. Any other refusal
 * is returned as it came.
 */
export async function replyWithAttachments(
  ctx: Pick<GatewayContext, 'reply'>,
  message: AttachedReply,
): Promise<SendResult> {
  const { text, options, attachments } = message
  if (attachments.length === 0) return ctx.reply(text, options)
  const sent = await ctx.reply(text, { ...options, attachments })
  if (sent.ok || sent.error?.code !== 'attachments_unsupported') return sent
  if (attachments.some((attachment) => attachment.kind !== 'file')) {
    const asFiles = await ctx.reply(text, { ...options, attachments: attachments.map(asFile) })
    if (asFiles.ok || asFiles.error?.code !== 'attachments_unsupported') return asFiles
  }
  return ctx.reply(`${text}\n\n${message.unsupportedNote}`, options)
}

/** File extensions a media type's subtype does not spell out. */
const EXTENSIONS: Readonly<Record<string, string>> = { 'audio/mpeg': 'mp3' }

/**
 * `attachment` as a file with the same bytes and media type. A file stays as it is; any other kind
 * keeps its file name, or gets one from its kind and media type (`image/png` makes `image.png`).
 */
function asFile(attachment: OutboundAttachment): OutboundAttachment {
  if (attachment.kind === 'file') return attachment
  const mediaType = attachment.mediaType.toLowerCase().split(';')[0]?.trim() ?? ''
  const subtype = (mediaType.split('/')[1] ?? '').replace(/^x-/, '').split('+')[0] ?? ''
  const extension = EXTENSIONS[mediaType] ?? (subtype === '' ? 'bin' : subtype)
  return {
    kind: 'file',
    filename: attachment.filename ?? `${attachment.kind}.${extension}`,
    mediaType: attachment.mediaType,
    data: attachment.data,
  }
}

/** The options object of an agent's `send`. */
export type SendOptionsOf<A> = A extends { send(message: never, options?: infer O): unknown }
  ? NonNullable<O>
  : never

/**
 * `agent`, with every `send` carrying `extra` on top of the caller's options (`extra` wins). Every
 * other member is the agent's own, with methods bound to it. Typical use: a turn's abort signal, so
 * stopping the turn also aborts the model request that `run.cancel()` alone would leave open, and
 * a per-turn model.
 */
export function withSendOptions<A extends { send(message: never, options?: never): unknown }>(
  agent: A,
  extra: Partial<SendOptionsOf<A>>,
): A {
  return new Proxy(agent, {
    get(target, key) {
      if (key === 'send') {
        // `target` is called as the receiver, so `send` keeps its own `this`.
        const sender = target as unknown as {
          send(message: unknown, options: object): unknown
        }
        return (message: unknown, sendOptions?: object): unknown =>
          sender.send(message, { ...sendOptions, ...extra })
      }
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}
