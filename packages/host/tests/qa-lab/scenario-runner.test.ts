import { GatewayRunner } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import {
  checkScenarioFile,
  httpScenarioDriver,
  localScenarioDriver,
  parseScenarioFile,
  QaLabError,
  runScenarios,
  type ScenarioFile,
} from '../../src/qa-lab/index.js'
import {
  createSyntheticChannel,
  syntheticChannelRoutes,
  type SyntheticChannel,
} from '../../src/synthetic-channel/index.js'

const TOKEN = 'qa-runner-test-token-0123456789'
const runners: GatewayRunner[] = []

afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.stop()
})

/**
 * A rule-based bot: `ping` answers `pong`, `react` puts 👍 on the message, `quiet` answers nothing,
 * `stream` sends a draft then edits it, and anything else is echoed upper-cased.
 */
async function ruleBot(channel: SyntheticChannel): Promise<void> {
  const runner = new GatewayRunner({
    adapters: [channel.adapter],
    handler: async (event, ctx) => {
      if (event.text === 'quiet') return
      if (event.text === 'react') {
        await channel.adapter.react(event.channel.id, event.id, '👍')
        return
      }
      if (event.text === 'stream') {
        const draft = await ctx.reply('thinking...')
        await channel.adapter.editMessage(draft.messageId!, {
          channel: event.channel,
          text: 'final answer 42',
        })
        return
      }
      await ctx.reply(event.text === 'ping' ? 'pong' : event.text.toUpperCase())
    },
  })
  runners.push(runner)
  await runner.start()
}

const FILE: ScenarioFile = checkScenarioFile({
  version: 1,
  scenarios: [
    {
      id: 'ping-pong',
      title: 'Answers ping',
      steps: [{ send: 'ping' }, { expect: { equals: 'pong', timeoutMs: 2000 } }],
    },
    {
      id: 'group-and-reaction',
      chats: { room: { type: 'group' } },
      sender: 'alice',
      steps: [
        { send: 'react', chat: 'room' },
        { expect: { kind: 'reaction', emoji: '👍', chat: 'room', timeoutMs: 2000 } },
        { send: 'hello there', as: 'bob', chat: 'room' },
        {
          expect: { contains: ['HELLO', 'there'], ignoreCase: true, chat: 'room', timeoutMs: 2000 },
        },
      ],
    },
    {
      id: 'streamed-edit',
      steps: [
        { send: 'stream' },
        {
          expect: {
            kind: 'message',
            matches: '\\b42\\b',
            notContains: 'thinking',
            timeoutMs: 2000,
          },
        },
      ],
    },
    {
      id: 'silence',
      steps: [{ send: 'quiet' }, { expectSilence: { forMs: 150 } }],
    },
  ],
})

describe('runScenarios', () => {
  it('passes every step of every scenario against a bot on the synthetic channel', async () => {
    const channel = createSyntheticChannel()
    await ruleBot(channel)
    const report = await runScenarios(FILE, localScenarioDriver(channel), { runId: 'r1' })
    expect(report.scenarios.map((scenario) => [scenario.id, scenario.ok])).toEqual([
      ['ping-pong', true],
      ['group-and-reaction', true],
      ['streamed-edit', true],
      ['silence', true],
    ])
    expect(report).toMatchObject({ ok: true, passed: 4, failed: 0, runId: 'r1' })
    const ping = report.scenarios[0]!
    expect(ping.steps[1]!.matched).toMatchObject({
      kind: 'sent',
      text: 'pong',
      chatId: 'qa-r1-ping-pong-main',
    })
    expect(ping.transcript.map((entry) => entry.kind)).toContain('inbound')
    expect(JSON.parse(JSON.stringify(report))).toEqual(report)
  })

  it('fails a step that waits past its timeout, naming what it waited for and what the bot did last', async () => {
    const channel = createSyntheticChannel()
    await ruleBot(channel)
    const file = checkScenarioFile({
      version: 1,
      scenarios: [
        {
          id: 'wrong',
          steps: [
            { send: 'ping' },
            { expect: { contains: 'ping-back', timeoutMs: 200 } },
            { send: 'never sent' },
          ],
        },
      ],
    })
    const report = await runScenarios(file, localScenarioDriver(channel))
    expect(report.ok).toBe(false)
    const [scenario] = report.scenarios
    expect(scenario!.steps).toHaveLength(2)
    expect(scenario!.steps[1]!.error).toMatch(
      /waited 200 ms for a message containing "ping-back"; the last was sent "pong"/,
    )
  })

  it('fails silence when the bot speaks, and fails fast on an undelivered message', async () => {
    const channel = createSyntheticChannel()
    const noHandler = await runScenarios(
      checkScenarioFile({
        version: 1,
        scenarios: [
          { id: 'nobody', steps: [{ send: 'hi' }, { expect: { contains: 'x', timeoutMs: 5000 } }] },
        ],
      }),
      localScenarioDriver(channel),
    )
    expect(noHandler.scenarios[0]!.steps[1]!.error).toMatch(/was not delivered \(no_handler\)/)
    expect(noHandler.scenarios[0]!.steps[1]!.durationMs).toBeLessThan(5000)
    await ruleBot(channel)
    const loud = await runScenarios(
      checkScenarioFile({
        version: 1,
        scenarios: [{ id: 'loud', steps: [{ send: 'ping' }, { expectSilence: { forMs: 2000 } }] }],
      }),
      localScenarioDriver(channel),
    )
    expect(loud.scenarios[0]!.steps[1]).toMatchObject({
      ok: false,
      error: expect.stringMatching(/the bot sent a message/),
    })
  })

  it('runs only the chosen scenarios and refuses an unknown id before running any', async () => {
    const channel = createSyntheticChannel()
    await ruleBot(channel)
    const report = await runScenarios(FILE, localScenarioDriver(channel), { only: ['silence'] })
    expect(report.scenarios.map((scenario) => scenario.id)).toEqual(['silence'])
    await expect(
      runScenarios(FILE, localScenarioDriver(channel), { only: ['nope'] }),
    ).rejects.toMatchObject({
      code: 'scenario_not_found',
    })
  })

  it('drives a channel in another process through its HTTP routes', async () => {
    const channel = createSyntheticChannel()
    await ruleBot(channel)
    const routes = syntheticChannelRoutes(channel, {
      authorize: (request) => request.headers.get('authorization') === `Bearer ${TOKEN}`,
    })
    const viaRoutes: typeof fetch = async (input, init) => {
      const answer = await routes(new Request(input as string, init))
      return answer ?? new Response(null, { status: 404 })
    }
    const driver = httpScenarioDriver({
      baseUrl: 'http://bot.test/synthetic/',
      token: TOKEN,
      fetch: viaRoutes,
      maxWaitMs: 100,
    })
    const report = await runScenarios(FILE, driver)
    expect(report.ok).toBe(true)
    const refused = httpScenarioDriver({
      baseUrl: 'http://bot.test/synthetic',
      token: 'not-the-token-at-all',
      fetch: viaRoutes,
    })
    await expect(refused.inject({ chatId: 'c', senderId: 's', text: 'x' })).rejects.toThrow(
      /answered HTTP 401/,
    )
  })
})

describe('the scenario file format', () => {
  const invalid = (value: unknown): string => {
    try {
      checkScenarioFile(value)
    } catch (error) {
      expect(error).toBeInstanceOf(QaLabError)
      return (error as Error).message
    }
    throw new Error('the file was accepted')
  }

  it('names the field of each mistake', () => {
    expect(invalid({ version: 2, scenarios: [] })).toBe('version must be 1')
    expect(
      invalid({ version: 1, scenarios: [{ id: 'a', steps: [{ expect: { contains: 'x' } }] }] }),
    ).toMatch(/scenarios\[0\]\.steps must hold at least one send step/)
    expect(
      invalid({
        version: 1,
        scenarios: [{ id: 'a', steps: [{ send: 'x' }, { expect: { timeoutMs: 0 } }] }],
      }),
    ).toMatch(/scenarios\[0\]\.steps\[1\]\.expect\.timeoutMs must be an integer/)
    expect(
      invalid({ version: 1, scenarios: [{ id: 'a', steps: [{ send: 'x', chat: 'room' }] }] }),
    ).toMatch(/steps\[0\]\.chat must name a declared chat/)
    expect(
      invalid({
        version: 1,
        scenarios: [{ id: 'a', steps: [{ send: 'x' }, { expect: { matches: '(' } }] }],
      }),
    ).toMatch(/matches is not a valid regular expression/)
    expect(
      invalid({ version: 1, scenarios: [{ id: 'a', steps: [{ send: 'x', wait: 1 }] }] }),
    ).toMatch(/steps\[0\]\.wait is not a known field/)
    expect(
      invalid({
        version: 1,
        scenarios: [
          { id: 'a', steps: [{ send: 'x' }] },
          { id: 'a', steps: [{ send: 'y' }] },
        ],
      }),
    ).toMatch(/repeats the id "a"/)
    expect(
      invalid({
        version: 1,
        scenarios: [
          { id: 'a', steps: [{ send: 'x' }, { expect: { kind: 'reaction', contains: 'x' } }] },
        ],
      }),
    ).toMatch(/checks text/)
  })

  it('reports the file name and a JSON syntax error', () => {
    expect(() => parseScenarioFile('qa.json', '{')).toThrow(/^qa\.json: not valid JSON/)
    expect(() => parseScenarioFile('qa.json', '{"version":1}')).toThrow(
      /^qa\.json: scenarios must be a non-empty list/,
    )
  })
})
