import { describe, expect, it } from 'vitest'

import { formatUsageFooter, formatUsd, type UsageFooterInput } from '../../src/usage/index.js'

const MODEL = 'openai/gpt-4o-mini'
const priced: UsageFooterInput = {
  inputTokens: 120,
  outputTokens: 30,
  model: MODEL,
  costUsd: 0.00042,
}
const unpriced: UsageFooterInput = { inputTokens: 120, outputTokens: 30, model: MODEL }

describe('formatUsageFooter', () => {
  it('tokens mode shows the token counts', () => {
    expect(formatUsageFooter('tokens', priced)).toBe('— 120 in · 30 out')
  })

  it('cost mode shows the amount', () => {
    expect(formatUsageFooter('cost', priced)).toBe('— $0.00042')
  })

  it('cost mode says an unpriced run is unpriced, never free', () => {
    expect(formatUsageFooter('cost', unpriced)).toBe('— cost unpriced')
  })

  it('full mode shows the tokens, the cost and the model', () => {
    expect(formatUsageFooter('full', priced)).toBe(`— 120 in · 30 out · $0.00042 · ${MODEL}`)
    expect(formatUsageFooter('full', unpriced)).toBe(`— 120 in · 30 out · cost unpriced · ${MODEL}`)
  })

  it.each([0, 4e-7, 12.3456789, 1e21])('prints a cost of %s through formatUsd', (costUsd) => {
    expect(formatUsageFooter('cost', { ...unpriced, costUsd })).toBe(`— $${formatUsd(costUsd)}`)
  })
})
