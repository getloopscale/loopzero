import type {
  GatewayContext,
  MessageEvent,
  OutboundAttachment,
  SendError,
  SendResult,
} from 'loopzero-gateway'
import { describe, expect, it } from 'vitest'

import {
  deliverReply,
  ReplyDeliveryError,
  replyWithAttachments,
  withSendOptions,
} from '../../src/reply-output/index.js'

interface ReplyCall {
  readonly text: string
  readonly options: Parameters<GatewayContext['reply']>[1]
}

/** A reply path that records each call and answers with the next scripted result. */
function replyPath(...results: (SendResult | Error)[]) {
  const calls: ReplyCall[] = []
  const event: Pick<MessageEvent, 'platform'> = { platform: 'telegram' }
  const ctx: Pick<GatewayContext, 'event' | 'reply'> = {
    event: event as MessageEvent,
    reply: async (text, options) => {
      calls.push({ text, options })
      const next = results.shift() ?? { ok: true, messageId: 'm' }
      if (next instanceof Error) throw next
      return next
    },
  }
  return { ctx, calls }
}

const refused = (code: SendError['code']): SendResult => ({
  ok: false,
  error: { code, message: `refused: ${code}` },
})

describe('deliverReply', () => {
  it('sends the text with its format', async () => {
    const { ctx, calls } = replyPath()
    await deliverReply(ctx, { text: 'hi', format: 'plain' })
    expect(calls).toEqual([{ text: 'hi', options: { format: 'plain' } }])
  })

  it('raises a typed error with the platform and its code when the reply is refused', async () => {
    const { ctx } = replyPath(refused('rate_limit'))
    const delivery = deliverReply(ctx, { text: 'hi' })
    await expect(delivery).rejects.toBeInstanceOf(ReplyDeliveryError)
    await expect(delivery).rejects.toMatchObject({
      code: 'reply_not_delivered',
      platform: 'telegram',
      sendErrorCode: 'rate_limit',
      message: 'telegram: reply was not delivered (rate_limit)',
    })
  })

  it('keeps the failed turn as the cause of a refused reply', async () => {
    const turnError = new Error('model down')
    const { ctx } = replyPath(refused('permission_denied'))
    await expect(deliverReply(ctx, { text: 'sorry' }, { error: turnError })).rejects.toMatchObject({
      cause: turnError,
    })
  })

  it('reports both errors when the turn failed and its reply threw', async () => {
    const turnError = new Error('model down')
    const sendError = new Error('socket closed')
    const { ctx } = replyPath(sendError)
    const rejected = await deliverReply(ctx, { text: 'sorry' }, { error: turnError }).catch(
      (error: unknown) => error,
    )
    expect(rejected).toBeInstanceOf(AggregateError)
    expect((rejected as AggregateError).errors).toEqual([turnError, sendError])
  })

  it('passes a throwing reply through as it is when the turn did not fail', async () => {
    const sendError = new Error('socket closed')
    const { ctx } = replyPath(sendError)
    await expect(deliverReply(ctx, { text: 'hi' })).rejects.toBe(sendError)
  })
})

describe('replyWithAttachments', () => {
  const image: OutboundAttachment = {
    kind: 'image',
    mediaType: 'image/png',
    data: new Uint8Array([1]),
  }
  const NOTE = '(The picture is saved in the workspace.)'

  it('sends the text alone when there is nothing attached', async () => {
    const { ctx, calls } = replyPath()
    await replyWithAttachments(ctx, { text: 'hi', attachments: [], unsupportedNote: NOTE })
    expect(calls).toEqual([{ text: 'hi', options: undefined }])
  })

  it('sends the attachments with the text', async () => {
    const { ctx, calls } = replyPath()
    const sent = await replyWithAttachments(ctx, {
      text: 'here',
      options: { format: 'markdown' },
      attachments: [image],
      unsupportedNote: NOTE,
    })
    expect(sent.ok).toBe(true)
    expect(calls).toEqual([{ text: 'here', options: { format: 'markdown', attachments: [image] } }])
  })

  it('sends the attachments again as files where the adapter refuses their kind', async () => {
    const { ctx, calls } = replyPath(refused('attachments_unsupported'))
    const clip: OutboundAttachment = {
      kind: 'audio',
      mediaType: 'audio/mpeg',
      data: new Uint8Array([2]),
      filename: 'track.mp3',
    }
    const sent = await replyWithAttachments(ctx, {
      text: 'here',
      options: { format: 'markdown' },
      attachments: [image, clip],
      unsupportedNote: NOTE,
    })
    expect(sent.ok).toBe(true)
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({
      text: 'here',
      options: {
        format: 'markdown',
        attachments: [
          { kind: 'file', filename: 'image.png', mediaType: 'image/png', data: image.data },
          { kind: 'file', filename: 'track.mp3', mediaType: 'audio/mpeg', data: clip.data },
        ],
      },
    })
  })

  it('sends the text again with the note where the adapter cannot send them as files either', async () => {
    const { ctx, calls } = replyPath(
      refused('attachments_unsupported'),
      refused('attachments_unsupported'),
    )
    const sent = await replyWithAttachments(ctx, {
      text: 'here',
      options: { format: 'markdown' },
      attachments: [image],
      unsupportedNote: NOTE,
    })
    expect(sent.ok).toBe(true)
    expect(calls).toHaveLength(3)
    expect(calls.at(-1)).toEqual({ text: `here\n\n${NOTE}`, options: { format: 'markdown' } })
  })

  it('goes straight to the note when every attachment was already a file', async () => {
    const { ctx, calls } = replyPath(refused('attachments_unsupported'))
    const file: OutboundAttachment = {
      kind: 'file',
      filename: 'report.pdf',
      mediaType: 'application/pdf',
      data: new Uint8Array([3]),
    }
    await replyWithAttachments(ctx, { text: 'here', attachments: [file], unsupportedNote: NOTE })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual({ text: `here\n\n${NOTE}`, options: undefined })
  })

  it('returns any other refusal as it came, without a second send', async () => {
    const { ctx, calls } = replyPath(refused('server_error'))
    const sent = await replyWithAttachments(ctx, {
      text: 'here',
      attachments: [image],
      unsupportedNote: NOTE,
    })
    expect(sent).toEqual(refused('server_error'))
    expect(calls).toHaveLength(1)
  })
})

describe('withSendOptions', () => {
  interface Options {
    readonly signal?: AbortSignal
    readonly model?: string
    readonly queueMode?: 'steer' | 'followup'
  }
  class Agent {
    readonly sent: { message: string; options: Options | undefined }[] = []
    readonly label = 'agent-1'
    send(message: string, options?: Options): Promise<string> {
      this.sent.push({ message, options })
      return Promise.resolve(this.label)
    }
    describe(): string {
      return this.label
    }
  }

  it('adds the extra options to every send, over the caller own', async () => {
    const agent = new Agent()
    const signal = new AbortController().signal
    const bound = withSendOptions(agent, { signal, model: 'fast' })
    await bound.send('hi', { queueMode: 'steer', model: 'slow' })
    expect(agent.sent).toEqual([
      { message: 'hi', options: { queueMode: 'steer', model: 'fast', signal } },
    ])
  })

  it('keeps every other member, with methods bound to the agent', () => {
    const bound = withSendOptions(new Agent(), {})
    const { describe: describeAgent } = bound
    expect(bound.label).toBe('agent-1')
    expect(describeAgent()).toBe('agent-1')
  })
})
