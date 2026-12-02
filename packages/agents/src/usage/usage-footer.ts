import { formatUsd } from './usage-from-run.js'

/** What a reply's usage footer shows: the token counts, the cost, or both with the model. */
export type UsageFooterMode = 'tokens' | 'cost' | 'full'

/**
 * One finished turn's usage, as a footer prints it. `costUsd` absent means the run was unpriced,
 * which the footer says rather than printing a free run.
 */
export interface UsageFooterInput {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly model: string
  readonly costUsd?: number
}

/**
 * The line a chat reply carries under its text for one finished turn:
 * `— 120 in · 30 out` (`tokens`), `— $0.00042` or `— cost unpriced` (`cost`), and
 * `— 120 in · 30 out · $0.00042 · <model>` (`full`). Amounts print through {@link formatUsd}.
 */
export function formatUsageFooter(mode: UsageFooterMode, usage: UsageFooterInput): string {
  const tokens = `${usage.inputTokens} in · ${usage.outputTokens} out`
  const cost = usage.costUsd === undefined ? 'cost unpriced' : `$${formatUsd(usage.costUsd)}`
  if (mode === 'tokens') return `— ${tokens}`
  if (mode === 'cost') return `— ${cost}`
  return `— ${tokens} · ${cost} · ${usage.model}`
}
