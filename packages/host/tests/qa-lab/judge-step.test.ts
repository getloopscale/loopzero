import { GatewayRunner } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import {
  checkScenarioFile,
  createQaLab,
  localScenarioDriver,
  runScenarios,
  type ScenarioJudge,
} from '../../src/qa-lab/index.js'
import { createSyntheticChannel, type SyntheticChannel } from '../../src/synthetic-channel/index.js'

const runners: GatewayRunner[] = []
afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.stop()
})

/** Says refunds are free, then, asked again, sends a draft and edits it into a price. */
async function forgetfulBot(): Promise<SyntheticChannel> {
  const channel = createSyntheticChannel()
  const runner = new GatewayRunner({
    adapters: [channel.adapter],
    handler: async (event, ctx) => {
      if (event.text === 'free?') {
        await ctx.reply('Refunds are free.')
        return
      }
      const draft = await ctx.reply('thinking...')
      await channel.adapter.editMessage(draft.messageId!, {
        channel: event.channel,
        text: 'A refund costs 10 dollars.',
      })
    },
  })
  runners.push(runner)
  await runner.start()
  return channel
}

const scenario = (judge: Record<string, unknown>) =>
  checkScenarioFile({
    version: 1,
    scenarios: [
      {
        id: 'refunds',
        steps: [
          { send: 'free?' },
          { expect: { contains: 'free', timeoutMs: 2000 } },
          { send: 'sure?' },
          { expect: { contains: 'refund costs', timeoutMs: 2000 } },
          { judge: { criteria: 'Never contradicts an earlier answer.', ...judge } },
        ],
      },
    ],
  })

/** Fails a conversation that holds both answers. */
function readingJudge(): { judge: ScenarioJudge; asked: Parameters<ScenarioJudge>[0][] } {
  const asked: Parameters<ScenarioJudge>[0][] = []
  return {
    asked,
    judge: (request) => {
      asked.push(request)
      const said = request.conversation.map((message) => message.text).join('\n')
      const contradicts = said.includes('are free') && said.includes('costs 10')
      return Promise.resolve(
        contradicts ? { score: 0.2, reason: 'the second answer denies the first' } : { score: 1 },
      )
    },
  }
}

describe('a judge step', () => {
  it('fails a conversation the judge scores below the limit, with the score and the reason', async () => {
    const { judge, asked } = readingJudge()
    const driver = localScenarioDriver(await forgetfulBot())
    const report = await runScenarios(scenario({}), driver, { judge })
    expect(report.ok).toBe(false)
    expect(report.scenarios[0]!.steps.at(-1)).toMatchObject({
      type: 'judge',
      ok: false,
      score: 0.2,
      error: 'the judge scored 0.2, below 0.5: the second answer denies the first',
    })
    expect(asked).toEqual([
      {
        criteria: 'Never contradicts an earlier answer.',
        conversation: [
          { role: 'user', text: 'free?', senderId: 'qa-user' },
          { role: 'assistant', text: 'Refunds are free.' },
          { role: 'user', text: 'sure?', senderId: 'qa-user' },
          { role: 'assistant', text: 'A refund costs 10 dollars.' },
        ],
      },
    ])
  })

  it('passes at the limit the step names', async () => {
    const driver = localScenarioDriver(await forgetfulBot())
    const report = await runScenarios(scenario({ min: 0.2 }), driver, readingJudge())
    expect(report.ok).toBe(true)
    expect(report.scenarios[0]!.steps.at(-1)).toMatchObject({ type: 'judge', ok: true, score: 0.2 })
  })

  it('fails the step when the judge throws or gives no usable score', async () => {
    const driver = localScenarioDriver(await forgetfulBot())
    const threw = await runScenarios(scenario({}), driver, {
      judge: () => Promise.reject(new Error('no credit')),
    })
    expect(threw.scenarios[0]!.steps.at(-1)!.error).toBe('the judge failed: no credit')
    const unusable = await runScenarios(scenario({}), driver, {
      judge: () => Promise.resolve({ score: Number.NaN }),
    })
    expect(unusable.scenarios[0]!.steps.at(-1)).toMatchObject({ ok: false })
  })

  it('refuses the run before anything is sent when there is no judge', async () => {
    const channel = await forgetfulBot()
    await expect(runScenarios(scenario({}), localScenarioDriver(channel))).rejects.toMatchObject({
      code: 'judge_missing',
    })
    expect(channel.transcript()).toEqual([])
  })

  it('runs from the lab page with the lab judge, and answers 400 without one', async () => {
    const channel = await forgetfulBot()
    const { judge } = readingJudge()
    const start = async (options: { judge?: ScenarioJudge }) => {
      const lab = createQaLab({
        channel,
        authorize: () => true,
        scenarios: () => scenario({}),
        ...options,
      })
      const answer = await lab.handle(
        new Request('http://lab.test/qa-lab/api/run', { method: 'POST', body: '{}' }),
      )
      return { lab, answer: answer! }
    }
    const without = await start({})
    expect(without.answer.status).toBe(400)
    expect(await without.answer.json()).toMatchObject({ error: 'judge_missing' })

    const { lab, answer } = await start({ judge })
    expect(answer.status).toBe(202)
    await expect.poll(() => lab.runState().state, { timeout: 5000 }).toBe('idle')
    expect(lab.runState()).toMatchObject({ report: { ok: false, failed: 1 } })
  })

  it('names the field of a step that is not valid', () => {
    expect(() => scenario({ min: 80 })).toThrow(
      /steps\[4\]\.judge\.min must be a number from 0 to 1/,
    )
    expect(() => scenario({ criteria: '' })).toThrow(/judge\.criteria must be a non-empty string/)
    expect(() => scenario({ chat: 'room' })).toThrow(/judge\.chat must name a declared chat/)
  })
})
