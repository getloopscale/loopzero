import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface LocalBotApi {
  /** The `apiBase` to hand a Telegram adapter. */
  readonly url: string
  /** Every `sendMessage` the bot made, in order. */
  readonly sent: { chatId: number; text: string }[]
  /** Queues a private text message from `fromId` for the bot's next `getUpdates`. */
  push(fromId: number, text: string): void
  close(): Promise<void>
}

/**
 * A Bot API server on loopback that speaks the calls a polling bot makes: `getMe`, `getUpdates`
 * and `sendMessage`, and answers `true` to the rest. It stands where api.telegram.org would, so a
 * test can be the person on the other side of the chat without a Telegram account.
 */
export async function startLocalBotApi(token: string): Promise<LocalBotApi> {
  const sent: LocalBotApi['sent'] = []
  const updates: { update_id: number; message: unknown }[] = []
  let nextUpdate = 1
  let nextMessage = 1
  const now = (): number => Math.floor(Date.now() / 1000)

  const answer = async (method: string, body: Record<string, unknown>): Promise<unknown> => {
    switch (method) {
      case 'getMe':
        return {
          id: 7000,
          is_bot: true,
          first_name: 'Assistant',
          username: 'assistant_bot',
          can_join_groups: true,
          can_read_all_group_messages: false,
          supports_inline_queries: false,
        }
      case 'getUpdates': {
        const offset = Number(body.offset ?? 0)
        const pending = (): typeof updates => updates.filter((update) => update.update_id >= offset)
        // A short long-poll: enough for the bot not to spin, short enough for close() to return.
        for (let waited = 0; waited < 1000 && pending().length === 0; waited += 50) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        return pending()
      }
      case 'sendMessage': {
        const chatId = Number(body.chat_id)
        const text = String(body.text)
        sent.push({ chatId, text })
        return {
          message_id: nextMessage++,
          date: now(),
          chat: { id: chatId, type: 'private' },
          text,
        }
      }
      default:
        return true
    }
  }

  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const method = new RegExp(`^/bot${token}/(\\w+)`).exec(request.url ?? '')?.[1]
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: Record<string, unknown> = {}
      try {
        body = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>)
      } catch {
        // A form-encoded call: none of the three calls read here is sent that way.
      }
      if (method === undefined) {
        response
          .writeHead(404, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ok: false, error_code: 404, description: 'Not Found' }))
        return
      }
      void answer(method, body).then((result) => {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ok: true, result }))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    sent,
    push: (fromId, text) => {
      updates.push({
        update_id: nextUpdate++,
        message: {
          message_id: nextMessage++,
          date: now(),
          chat: { id: fromId, type: 'private', first_name: 'Person' },
          from: { id: fromId, is_bot: false, first_name: 'Person' },
          text,
        },
      })
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
        server.closeAllConnections()
      }),
  }
}
