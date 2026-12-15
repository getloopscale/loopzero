import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, vi } from 'vitest'

interface ModelRequest {
  messages: { role: string; content: unknown }[]
}

/**
 * A model server for the judge, and for an agent that has no other. It answers with `verdict(request)`,
 * where `request` is the text of the messages.
 */
export function startModelServer(verdict: (request: string) => string): void {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const { messages } = JSON.parse(Buffer.concat(chunks).toString()) as ModelRequest
      const content = verdict(JSON.stringify(messages))
      const choice = { index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }
      const chunk = { id: 's', object: 'chat.completion.chunk', created: 0, model: 'm' }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({ ...chunk, choices: [choice] })}\n\ndata: [DONE]\n\n`)
    })
  })
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    vi.stubEnv('OPENAI_API_KEY', judgeOptions.judgeApiKey)
    vi.stubEnv('OPENAI_API_BASE_URL', `http://127.0.0.1:${String(port)}/v1`)
  })
  afterAll(() => {
    server.close()
    vi.unstubAllEnvs()
  })
}

export const judgeOptions = {
  judgeModel: 'openai/gpt-5.2-mini',
  judgeApiKey: `sk-${'x'.repeat(20)}`,
  maxTurns: 3,
}
