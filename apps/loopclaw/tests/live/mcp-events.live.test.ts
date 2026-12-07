import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

import { afterAll, describe, expect, it } from 'vitest'

import type { TurnAgent } from '../../src/agent-port.js'
import { startMcpEvents } from '../../src/triggers/mcp-events.js'
import type { McpEvents } from '../../src/triggers/mcp-events.js'
import { FakeAdapter, FakeAgent, assistant, finished, waitFor } from '../fakes.js'

/**
 * OC-126 against a real MCP server with the Events extension and webhook delivery, such as
 * `mcp-webhook-events` 0.2.0 on the official Python SDK. LoopClaw's MCP events wiring subscribes
 * with the arguments it was configured with, the server verifies the callback with its challenge,
 * and an event the server publishes reaches the owner's chat as "event received" plus the outcome of
 * one run. An event for other arguments must not arrive.
 *
 * Runs with LOOPCLAW_LIVE=1, LOOPCLAW_LIVE_MCP_EVENTS_URL (the server's Streamable HTTP endpoint),
 * LOOPCLAW_LIVE_MCP_EVENTS_ARGUMENTS (a JSON object such as `{"ticket_id":"T-9"}`) and
 * LOOPCLAW_LIVE_MCP_EVENTS_PUBLISH, a JSON array naming a command that publishes one event: the
 * test appends the value to match (`T-9`, or another one) and a summary, and runs it. The agent is a
 * fake: the run under test is the subscription and the delivery, not a model.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const URL = (process.env.LOOPCLAW_LIVE_MCP_EVENTS_URL ?? '').trim()
const ARGUMENTS = (process.env.LOOPCLAW_LIVE_MCP_EVENTS_ARGUMENTS ?? '').trim()
const PUBLISH = (process.env.LOOPCLAW_LIVE_MCP_EVENTS_PUBLISH ?? '').trim()
const run = promisify(execFile)

describe.skipIf(!LIVE || URL === '' || ARGUMENTS === '' || PUBLISH === '')('LoopClaw MCP events against a real Events extension server', () => {
  let events: McpEvents | undefined
  afterAll(async () => {
    await events?.stop()
  })

  const publish = async (value: string, summary: string): Promise<string> => {
    const [command, ...args] = JSON.parse(PUBLISH) as string[]
    return (await run(command as string, [...args, value, summary])).stdout
  }

  it('delivers the event the subscription matches to the owner chat, and not one for other arguments', { timeout: 60_000 }, async () => {
    const adapter = new FakeAdapter('telegram')
    const prompts: string[] = []
    const lines: string[] = []
    const configured = JSON.parse(ARGUMENTS) as Record<string, unknown>
    events = await startMcpEvents({
      settings: { replyTo: { platform: 'telegram' as never, channelId: '42' }, servers: [{ name: 'tickets', server: { url: URL } }], arguments: configured },
      adapterFor: () => adapter,
      withAgent: async (work) => {
        const agent = new FakeAgent({ frames: [assistant('A ticket changed.'), finished()] })
        const answer = await work(agent as unknown as TurnAgent)
        prompts.push(...agent.sent)
        return answer
      },
      write: (line) => lines.push(line),
    })
    expect(lines).toContain('mcp events: subscribed to tickets')

    const matched = String(Object.values(configured)[0])
    const word = `lc${randomBytes(3).toString('hex')}`
    await publish(`${matched}-other`, `not for us ${word}`)
    await publish(matched, `Customer replied ${word}`)

    await waitFor(() => adapter.sent.length === 2, 30_000, 'the notice and the outcome')
    await events.idle()
    expect(adapter.sent[0]?.text).toBe('event received from tickets')
    expect(adapter.sent[1]?.text).toBe('tickets:\nA ticket changed.')
    expect(prompts.join('\n')).toContain(`Customer replied ${word}`)
    expect(prompts.join('\n')).not.toContain(`not for us ${word}`)
    expect(lines.filter((line) => line.includes('failed'))).toEqual([])
  })
})
