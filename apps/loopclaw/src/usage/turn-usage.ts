import { formatUsd, type PricedTurnUsage } from 'loopzero-agents/usage'

/** What one finished turn cost: the framework's `PricedTurnUsage`, priced or explicitly unpriced (FR-002). */
export type TurnUsage = PricedTurnUsage

/** Where the turn came from, as the usage line names it. */
export type UsageSurface = 'channel' | 'control' | 'webchat'

function costText(usage: TurnUsage, unpriced: string): string {
  return usage.costUsd === undefined ? unpriced : `$${formatUsd(usage.costUsd)}`
}

/** The one process line a finished turn writes (FR-004); it carries counts and a model id only. */
export function formatUsageLine(surface: UsageSurface, usage: TurnUsage): string {
  const cost = costText(usage, 'unpriced')
  return `loopclaw: usage ${surface} ${usage.model} in=${usage.inputTokens} out=${usage.outputTokens} cost=${cost}`
}

/** The keys a final `done` frame carries for a finished turn (FR-003). */
export function usageFrameFields(usage: TurnUsage): Record<string, unknown> {
  const cost = usage.costUsd === undefined ? { costUnpriced: true } : { costUsd: usage.costUsd }
  return { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, model: usage.model, ...cost }
}
