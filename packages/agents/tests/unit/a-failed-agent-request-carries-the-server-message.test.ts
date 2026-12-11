/**
 * A failed agent request carries the reason the server gave.
 *
 * getloopscale/loopzero#64: the scaffolded page showed only "Agent request to /api/agents/chat
 * failed: 500", although the response body said which variable was missing.
 */
import { describe, expect, it, vi } from 'vitest'

import { HttpTransport } from '../../src/client/http-transport.js'

const SEND = {
  trigger: 'submit-message' as const,
  chatId: 'c1',
  messageId: undefined,
  messages: [{ id: 'u1', role: 'user' as const, parts: [{ type: 'text' as const, text: 'hi' }] }],
  abortSignal: undefined,
}

function transportAnswering(response: Response): HttpTransport {
  const impl = vi.fn(async () => response)
  return new HttpTransport({ api: '/api/agents/chat', fetch: impl as unknown as typeof fetch })
}

describe('a failed agent request', () => {
  it('includes the message of the JSON error envelope', async () => {
    const transport = transportAnswering(
      Response.json(
        { error: { code: 'INTERNAL', message: 'Set OPENROUTER_API_KEY in .env.' } },
        { status: 500 },
      ),
    )

    await expect(transport.sendMessages(SEND)).rejects.toThrow(
      /failed: 500.*Set OPENROUTER_API_KEY in \.env\./,
    )
  })

  it('keeps the status line when the body is not the envelope', async () => {
    const transport = transportAnswering(new Response('<html>bad gateway</html>', { status: 502 }))

    const error = await transport.sendMessages(SEND).then(
      () => undefined,
      (e: unknown) => e as Error,
    )

    expect(error?.message).toMatch(/failed: 502/)
    expect(error?.message).not.toContain('<html>')
  })
})
