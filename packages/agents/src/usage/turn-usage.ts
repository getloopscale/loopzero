import { usageFromRun, type RunUsageSource } from './usage-from-run.js'

/**
 * What one finished chat turn cost, under the model it ran on. Exactly one of `costUsd` and
 * `costUnpriced` is present: a run the SDK did not price is `costUnpriced`, never a free run.
 */
export interface PricedTurnUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly model: string
  readonly costUsd?: number
  readonly costUnpriced?: true
}

/**
 * The {@link PricedTurnUsage} of one finished run, from {@link usageFromRun}: a finite amount, `0`
 * included, is a price; an absent, `null`, `NaN` or infinite one is unpriced. A token count the run
 * omitted is `0`.
 *
 * @param result - the run's `wait()` result, or the part of it that carries `usage` and `cost`
 * @param model - the model id the record names
 */
export function pricedTurnUsage(result: RunUsageSource, model: string): PricedTurnUsage {
  const { tokens, costUsd, priced } = usageFromRun(result, { model })
  const base = { inputTokens: tokens.input, outputTokens: tokens.output, model }
  return priced ? { ...base, costUsd } : { ...base, costUnpriced: true }
}
