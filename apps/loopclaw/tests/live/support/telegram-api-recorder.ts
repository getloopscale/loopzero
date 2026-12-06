import { appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Preloaded into a LoopClaw process (`node --import`), records every Telegram Bot API call the
 * process makes as one JSON line in `LOOPCLAW_LIVE_TELEGRAM_RECORD`: the method, the chat and
 * message it names, the text it carries, and the message id Telegram gave back. Messages that
 * `getUpdates` hands over are recorded as `inbound` lines. The bot token in the URL is never written.
 *
 * grammy, under loopzero-gateway-telegram, calls the API through `node-fetch`, not the global
 * `fetch`, so both are wrapped. A multipart upload (a voice note) records its method only.
 *
 * A live test reads the file to see what a person in a real Telegram chat saw: the reply, each edit
 * made to it while it streamed, and a voice note.
 */
const RECORD = process.env.LOOPCLAW_LIVE_TELEGRAM_RECORD
const BOT_API = /^https:\/\/api\.telegram\.org\/bot[^/]+\/([A-Za-z]+)/

type Line = Record<string, unknown>

function write(line: Line): void {
  if (RECORD !== undefined)
    appendFileSync(RECORD, `${JSON.stringify({ at: Date.now(), ...line })}\n`)
}

/** The fields of a request body worth recording; a multipart body lists its field names only. */
function requestFields(body: unknown): Line {
  if (typeof body === 'string') {
    try {
      const parsed = JSON.parse(body) as Line
      return { chat_id: parsed.chat_id, message_id: parsed.message_id, text: parsed.text }
    } catch {
      return {}
    }
  }
  if (body instanceof FormData) {
    const text = body.get('caption') ?? body.get('text')
    return {
      chat_id: body.get('chat_id'),
      fields: [...body.keys()],
      ...(typeof text === 'string' ? { text } : {}),
    }
  }
  return {}
}

type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

/** `original` with each Bot API call recorded. */
function recording(original: Fetch): Fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const method = BOT_API.exec(url)?.[1]
    const response = await original(input, init)
    if (method === undefined) return response
    const body = (await response
      .clone()
      .json()
      .catch(() => undefined)) as { ok?: boolean; result?: unknown } | undefined
    if (method === 'getUpdates' && Array.isArray(body?.result)) {
      for (const update of body.result as { message?: Line & { from?: Line; chat?: Line } }[]) {
        const message = update.message
        if (message === undefined) continue
        write({
          method: 'inbound',
          from_id: message.from?.id,
          chat_id: message.chat?.id,
          text: message.text,
          voice: message.voice !== undefined,
          audio: message.audio !== undefined,
        })
      }
      return response
    }
    const result = body?.result as Line | undefined
    write({
      method,
      ok: body?.ok,
      ...requestFields(init?.body),
      ...(typeof result === 'object' && result !== null && 'message_id' in result
        ? { result_message_id: result.message_id }
        : {}),
      // Which kind of message Telegram made of an upload: a playable video, or a document to download.
      ...(typeof result === 'object' && result !== null && 'video' in result
        ? { result_video: true }
        : {}),
      ...(typeof result === 'object' && result !== null && 'document' in result
        ? { result_document: true }
        : {}),
      // A multipart upload carries its chat in a stream; the message Telegram returns names it.
      ...(typeof result === 'object' &&
      result !== null &&
      typeof result.chat === 'object' &&
      result.chat !== null
        ? { result_chat_id: (result.chat as Line).id }
        : {}),
    })
    return response
  }
}

if (RECORD !== undefined) {
  globalThis.fetch = recording(globalThis.fetch) as typeof fetch
  // grammy reads `require('node-fetch').default` on every call (its Node shim), so replacing it here is enough.
  const app = createRequire(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'package.json'),
  )
  const grammy = createRequire(
    createRequire(app.resolve('loopzero-gateway-telegram')).resolve('grammy'),
  )
  const nodeFetch = grammy('node-fetch') as { default: Fetch }
  nodeFetch.default = recording(nodeFetch.default)
}
