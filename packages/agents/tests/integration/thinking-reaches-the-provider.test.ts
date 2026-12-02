/**
 * A thinking level an agent asks for must reach the request the provider receives.
 *
 * The real SDK runs the agent, and a loopback OpenAI-compatible server plays the provider and keeps
 * every request body. `.reasoningEffort()` is the control: it goes through `model.params`, which the
 * SDK reads, so the harness is shown to see a reasoning effort when one is sent. `.thinking()` is the
 * case under test (getloopscale/loopzero#21): the bridge used to forward it as
 * `Agent.create({ thinking })`, a key the SDK's options do not declare, so it never reached the
 * provider.
 *
 * The SDK writes the effort as `reasoning: { effort }` for this OpenAI-compatible route (observed on
 * loopzero-sdk 0.1.2 against the loopback server below).
 */
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { AgentBuilder } from '../../src/bridge/agent-builder.js'
import { compileAgentDefinition } from '../../src/bridge/define-agent.js'
import { createSdkAgentStream } from '../../src/bridge/sdk-adapter.js'

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 's', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

async function startProvider() {
  const requests: Array<Record<string, unknown>> = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (data: Buffer) => (raw += data.toString()))
    request.on('end', () => {
      requests.push(JSON.parse(raw) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(
        chunk({ role: 'assistant', content: 'ok' }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
      )
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${String(port)}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

// A builder that already has its model, so `.build()` type-checks after `configure` returns it.
const stubModelled = (url: string) => AgentBuilder.create().model({ id: 'lmstudio/stub', url })
type StubBuilder = ReturnType<typeof stubModelled>

async function firstRequest(configure: (builder: StubBuilder) => StubBuilder) {
  const provider = await startProvider()
  cleanups.push(provider.close)
  const definition = configure(stubModelled(provider.url)).build()
  const compiled = compileAgentDefinition(definition)
  const run = createSdkAgentStream(compiled, compiled.tools, 'stub-key')
  // A fresh session id each run: the SDK keeps an opened session by id.
  const events: unknown[] = []
  for await (const event of run('hello', `thinking-${randomUUID()}`)) events.push(event)
  const [request] = provider.requests
  if (request === undefined)
    throw new Error(`the provider received no request; events: ${JSON.stringify(events)}`)
  return request
}

describe('a requested thinking level in the provider request', () => {
  it('carries the effort when asked through reasoningEffort (control)', async () => {
    const request = await firstRequest((builder) => builder.reasoningEffort('high'))
    expect(request).toMatchObject({ reasoning: { effort: 'high' } })
  })

  it('carries the effort when asked through thinking', async () => {
    const request = await firstRequest((builder) => builder.thinking('high'))
    expect(request).toMatchObject({ reasoning: { effort: 'high' } })
  })

  it("carries no effort for thinking 'off'", async () => {
    const request = await firstRequest((builder) => builder.thinking('off'))
    expect(request).not.toHaveProperty('reasoning')
    expect(request).not.toHaveProperty('reasoning_effort')
  })
})
