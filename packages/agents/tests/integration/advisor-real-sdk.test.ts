/**
 * OC-123 — the advisor against the real SDK agent loop, with the model played by a loopback
 * OpenAI-compatible server. Proves the three hook seams the advisor relies on line up in a real run:
 * `pre_user_send` (with its empty run id), `on_session_start`, and `transform_tool_result`, whose
 * return the SDK sends to the model on the next step.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent, type CustomTool, type HookApprovalGate } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { createAdvisor, type AdvisorReview } from '../../src/advisor-entry.js'

type Reply = { text: string } | { toolCall: { name: string; args: Record<string, unknown> } }

function chunk(delta: Record<string, unknown>, finish: string | null): string {
  return `data: ${JSON.stringify({ id: 's', object: 'chat.completion.chunk', created: 0, model: 's', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

function streamOf(reply: Reply, index: number): string {
  if ('text' in reply)
    return (
      chunk({ role: 'assistant', content: reply.text }, null) +
      chunk({}, 'stop') +
      'data: [DONE]\n\n'
    )
  const call = {
    index: 0,
    id: `call_${String(index)}`,
    type: 'function',
    function: { name: reply.toolCall.name, arguments: JSON.stringify(reply.toolCall.args) },
  }
  return (
    chunk({ role: 'assistant', tool_calls: [call] }, null) +
    chunk({}, 'tool_calls') +
    'data: [DONE]\n\n'
  )
}

async function startModel(replies: readonly Reply[]) {
  const requests: Array<{ messages: Array<{ role: string; content: unknown }> }> = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', (data: Buffer) => (raw += data.toString()))
    request.on('end', () => {
      requests.push(JSON.parse(raw) as (typeof requests)[number])
      const reply = replies[Math.min(requests.length - 1, replies.length - 1)]!
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(streamOf(reply, requests.length))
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

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const denyAllHooks: HookApprovalGate = { approve: () => false }

describe('advisor in a real SDK run', () => {
  it("a tool call failing twice gets the reviewer's correction appended to the result the model reads next", async () => {
    // Arrange
    const readFile = { name: 'read_file', args: { path: 'missing.txt' } }
    const model = await startModel([
      { toolCall: readFile },
      { toolCall: readFile },
      { text: 'done' },
    ])
    cleanups.push(model.close)
    const dir = mkdtempSync(join(tmpdir(), 'advisor-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const tool: CustomTool = {
      name: 'read_file',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      handler: async () => {
        throw new Error('ENOENT: no such file')
      },
    }
    const prompts: string[] = []
    const reviews: AdvisorReview[] = []
    const advisor = createAdvisor({
      review: async (prompt) => (
        prompts.push(prompt),
        { text: 'CORRECTION: The file is missing; list the folder first.' }
      ),
      onReview: (review) => reviews.push(review),
    })
    const agent = await Agent.create({
      model: { id: 'stub/m', url: model.url },
      apiKey: 'sk-or-0123456789abcdef',
      withheldBuiltinTools: ['shell'],
      memory: { enabled: false },
      tools: [tool],
      plugins: [advisor.plugin],
      local: { cwd: dir, sessionDir: join(dir, 'sessions'), hooks: denyAllHooks },
    } as never)
    cleanups.push(async () => (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.())

    // Act
    const outcome = await (await agent.send('summarise missing.txt')).wait()

    // Assert
    expect(outcome.status).toBe('finished')
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('summarise missing.txt')
    expect(reviews).toEqual([
      expect.objectContaining({
        trigger: 'repeated_failure',
        outcome: 'correction',
        delivered: true,
      }),
    ])
    const lastToolMessage = model.requests[2]!.messages.filter(
      (message) => message.role === 'tool',
    ).at(-1)
    expect(JSON.stringify(lastToolMessage?.content)).toContain('[advisor]')
    expect(JSON.stringify(lastToolMessage?.content)).toContain('list the folder first')
    const firstToolMessage = model.requests[1]!.messages.filter(
      (message) => message.role === 'tool',
    ).at(-1)
    expect(JSON.stringify(firstToolMessage?.content)).not.toContain('[advisor]')
  }, 20_000)
})
