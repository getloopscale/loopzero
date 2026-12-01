import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { cli, type PlacedWorker, startPlacedWorker } from './support/worker-turns.js'

/**
 * Worker turn dispatch end to end on loopback (OC-134): a LoopClaw gateway started from source with
 * `LOOPCLAW_AGENT_WORKERS=main=gpu-box`, a second LoopClaw process paired to it through the real
 * pairing flow (`devices code`, `worker pair`, `devices approve`) and running `worker serve`, and a
 * chat message on the synthetic platform. The answer must come from the worker's own model server,
 * on the worker's own key; the gateway's model server must receive nothing.
 */
const GATEWAY_KEY = 'gateway-provider-key-0123456789abcdef'
const WORKER_KEY = 'worker-proxy-token-fedcba9876543210'

/**
 * The slice of OpenAI's published `ChatCompletionChunk` (openai `resources/chat/completions`) the
 * stub streams; declared here so a change in what the SDK reads shows up as a type error in the stub.
 */
interface ChatCompletionChunk {
  readonly id: string
  readonly object: 'chat.completion.chunk'
  readonly created: number
  readonly model: string
  readonly choices: readonly {
    readonly index: number
    readonly delta: { readonly role?: 'assistant'; readonly content?: string | null }
    readonly finish_reason: 'stop' | 'length' | 'tool_calls' | 'content_filter' | null
  }[]
  readonly usage?: { readonly prompt_tokens: number; readonly completion_tokens: number; readonly total_tokens: number } | null
}

interface RecordedRequest {
  readonly headers: IncomingHttpHeaders
  readonly body: { readonly model?: string; readonly messages?: readonly { readonly role: string; readonly content: unknown }[] }
}

interface ModelServer {
  /** The OpenAI-compatible base URL, ending in `/v1`. */
  readonly url: string
  readonly requests: RecordedRequest[]
  close(): Promise<void>
}

/** A loopback OpenAI-compatible chat-completions server that streams `answer` to every request. */
async function startModelServer(answer: string): Promise<ModelServer> {
  const requests: RecordedRequest[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: Buffer) => (raw += chunk.toString()))
    request.on('end', () => {
      if (request.method !== 'POST' || !(request.url ?? '').endsWith('/chat/completions')) {
        response.writeHead(404).end()
        return
      }
      requests.push({ headers: request.headers, body: JSON.parse(raw) as RecordedRequest['body'] })
      const base = { id: 'stub', object: 'chat.completion.chunk', created: 0, model: 'stub' } as const
      const chunks: ChatCompletionChunk[] = [
        { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 } },
      ]
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

describe('worker turn dispatch between two LoopClaw processes', () => {
  const scratch: string[] = []
  const placed: PlacedWorker[] = []
  const servers: ModelServer[] = []

  afterEach(async () => {
    for (const pair of placed.splice(0)) await pair.stop()
    for (const server of servers.splice(0)) await server.close()
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('a chat turn of an agent placed on a paired worker runs on the worker model, and stops when the device is revoked', { timeout: 180_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-worker-turns-'))
    scratch.push(root)
    const gatewayModel = await startModelServer('answer from the gateway model')
    const workerModel = await startModelServer('answer from the worker model')
    servers.push(gatewayModel, workerModel)
    const pair = await startPlacedWorker({
      root,
      gatewayEnv: {
        LOOPCLAW_MODEL: 'gw/gateway-model',
        LOOPCLAW_PROVIDERS: JSON.stringify([{ name: 'gw', baseUrl: gatewayModel.url, keyEnv: 'GATEWAY_MODEL_KEY' }]),
        GATEWAY_MODEL_KEY: GATEWAY_KEY,
      },
      workerEnv: {
        LOOPCLAW_MODEL: 'local/worker-model',
        LOOPCLAW_PROVIDERS: JSON.stringify([{ name: 'local', baseUrl: workerModel.url, keyEnv: 'WORKER_MODEL_KEY' }]),
        WORKER_MODEL_KEY: WORKER_KEY,
      },
      workerModel: 'local/worker-model',
    })
    placed.push(pair)

    const first = await pair.ask('Say hello from the worker.', 0)
    expect(first.text, `${pair.gateway.output()}\n${pair.worker.output()}`).toContain('answer from the worker model')
    // The worker's model server got the turn, on the worker's own key; the gateway's got nothing.
    expect(workerModel.requests).toHaveLength(1)
    expect(workerModel.requests[0]?.headers.authorization).toBe(`Bearer ${WORKER_KEY}`)
    expect(JSON.stringify(workerModel.requests[0]?.body.messages)).toContain('Say hello from the worker.')
    expect(gatewayModel.requests).toHaveLength(0)
    expect(JSON.stringify(workerModel.requests)).not.toContain(GATEWAY_KEY)
    expect(pair.worker.output()).not.toContain(GATEWAY_KEY)
    expect(readFileSync(join(pair.workerState, 'worker.log'), 'utf8')).toMatch(/turn ended: session=\S+ status=finished/)

    // Revoking the device ends the worker, and the next turn fails without falling back to the gateway's model.
    expect((await cli(['devices', 'revoke', pair.deviceId], pair.owner)).code).toBe(0)
    expect(await pair.worker.exited).toBe(1)
    expect(pair.worker.output()).toContain('the owner revoked gpu-box')
    const second = await pair.ask('Are you still there?', first.last)
    expect(second.text).not.toContain('answer from')
    expect(second.text).not.toBe('')
    expect(gatewayModel.requests).toHaveLength(0)
  })
})
