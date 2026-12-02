import { describe, expect, it } from 'vitest'

import { pricedTurnUsage, type PricedTurnUsage } from './index.js'

describe('pricedTurnUsage', () => {
  it('carries the counts, the model and a finite amount as the price', () => {
    const usage: PricedTurnUsage = pricedTurnUsage(
      { usage: { inputTokens: 12, outputTokens: 3 }, cost: { amountUsd: 0.0042 } },
      'provider/model',
    )
    expect(usage).toEqual({
      inputTokens: 12,
      outputTokens: 3,
      model: 'provider/model',
      costUsd: 0.0042,
    })
  })

  it('treats a zero amount as a price, never as unpriced', () => {
    expect(
      pricedTurnUsage({ usage: { inputTokens: 1, outputTokens: 1 }, cost: { amountUsd: 0 } }, 'm'),
    ).toEqual({
      inputTokens: 1,
      outputTokens: 1,
      model: 'm',
      costUsd: 0,
    })
  })

  it.each([
    ['absent', {}],
    ['null', { amountUsd: null }],
    ['NaN', { amountUsd: Number.NaN }],
    ['infinite', { amountUsd: Number.POSITIVE_INFINITY }],
  ])('marks an %s amount as unpriced, with no cost', (_name, cost) => {
    const usage = pricedTurnUsage({ usage: { inputTokens: 2, outputTokens: 5 }, cost }, 'm')
    expect(usage).toEqual({ inputTokens: 2, outputTokens: 5, model: 'm', costUnpriced: true })
    expect(usage).not.toHaveProperty('costUsd')
  })

  it('counts a token figure the run omitted as zero', () => {
    expect(pricedTurnUsage({}, 'm')).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      model: 'm',
      costUnpriced: true,
    })
  })
})
