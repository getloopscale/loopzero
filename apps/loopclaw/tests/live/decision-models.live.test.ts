import { evaluateLiquidDecisions, evaluateNativeDecisions } from 'loopzero-sdk/decision'
import type { DecisionQuestion, NativeDecisionProvider } from 'loopzero-sdk/decision'
import { describe, expect, it } from 'vitest'

/**
 * OC-118: the decision models, through the loopzero-sdk release LoopClaw installs. Each provider
 * answers a yes/no, a choice and a score about one support ticket in one request, the way
 * OpenClaw's decision extensions ask them.
 *
 * Runs with LOOPCLAW_LIVE=1; each provider's block also needs its key (`LIQUID_API_KEY`,
 * `CELERIS_API_KEY`, `LEVANTO_API_KEY`, `NACE_API_KEY`, `SUBQ_API_KEY`) and skips without it.
 * Every run is billed by the provider. Fastino is left out: it issues a key only after paid credit.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

const TICKET = {
  subject: 'Charged twice',
  body: 'I was charged twice this month and nobody has answered my emails for a week. Please refund one of the payments.',
}

const QUESTIONS = [
  { kind: 'boolean', question: 'The customer is asking for a refund.', context: TICKET },
  {
    kind: 'choice',
    question: 'Which team should handle this ticket?',
    context: TICKET,
    options: {
      billing: 'Payments, invoices and refunds.',
      technical: 'Bugs and outages.',
      sales: 'Upgrades and quotes.',
    },
  },
  {
    kind: 'score',
    question: 'How frustrated is the customer, from 0 (calm) to 2 (angry)?',
    context: TICKET,
    min: 0,
    max: 2,
    integer: true,
  },
] as const satisfies readonly DecisionQuestion[]

type Outcome = { ok: true; result: { value: unknown } } | { ok: false; error: unknown }

function expectTicketAnswered(outcomes: readonly Outcome[]): void {
  expect(outcomes.map((outcome) => (outcome.ok ? 'ok' : String(outcome.error)))).toEqual(['ok', 'ok', 'ok'])
  const [refund, team] = outcomes
  expect(refund?.ok && refund.result.value).toBe(true)
  expect(team?.ok && team.result.value).toBe('billing')
}

function hasKey(variable: string): boolean {
  return (process.env[variable] ?? '').trim() !== ''
}

describe.skipIf(!LIVE || !hasKey('LIQUID_API_KEY'))('Liquid AI decisions through the published SDK', () => {
  it('answers a refund, a team and a frustration score about one ticket on liquid', { timeout: 120_000 }, async () => {
    expectTicketAnswered(await evaluateLiquidDecisions(QUESTIONS, { model: 'd1.2' }))
  })
})

const NATIVE: readonly NativeDecisionProvider[] = ['celeris', 'levanto', 'nace', 'subq']

for (const provider of NATIVE) {
  describe.skipIf(!LIVE || !hasKey(`${provider.toUpperCase()}_API_KEY`))(`${provider} decisions through the published SDK`, () => {
    it(`answers a refund, a team and a frustration score about one ticket on ${provider}`, { timeout: 120_000 }, async () => {
      expectTicketAnswered(await evaluateNativeDecisions(QUESTIONS, { provider }))
    })
  })
}
