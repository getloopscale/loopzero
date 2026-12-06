import { appendFileSync } from 'node:fs'

/**
 * Preloaded into a LoopClaw process (`node --import`), records every message the process sends
 * through the WhatsApp Cloud API as one JSON line in `LOOPCLAW_LIVE_WHATSAPP_RECORD`: the recipient,
 * the text, the HTTP status and the message id Meta gave back. The access token is never written.
 *
 * The adapter calls the Graph API through the global `fetch`, read when it is built, so replacing it
 * before the instance starts is enough. A live test pairs the id Meta returned with the `delivered`
 * status Meta then posts to the webhook, which only a real phone receiving the message produces.
 */
const RECORD = process.env.LOOPCLAW_LIVE_WHATSAPP_RECORD
const MESSAGES = /^https:\/\/graph\.facebook\.com\/[^/]+\/\d+\/messages$/

if (RECORD !== undefined) {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const response = await original(input, init)
    if (!MESSAGES.test(url) || typeof init?.body !== 'string') return response
    const sent = JSON.parse(init.body) as { to?: string; type?: string; text?: { body?: string } }
    const answer = (await response
      .clone()
      .json()
      .catch(() => undefined)) as { messages?: Array<{ id?: string }> } | undefined
    appendFileSync(
      RECORD,
      `${JSON.stringify({ at: Date.now(), to: sent.to, type: sent.type, text: sent.text?.body, status: response.status, id: answer?.messages?.[0]?.id })}\n`,
    )
    return response
  }) as typeof fetch
}
