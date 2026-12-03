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

/** The line `formatUsageLine` writes, anchored so a line that only quotes one is not read as one. */
const USAGE_LINE = /^loopclaw: usage (channel|control|webchat) (\S+) in=(\d+) out=(\d+) cost=(?:\$(\d+(?:\.\d+)?)|unpriced)$/

/** What a usage line says, read back for the operator's usage page; `undefined` for any other line. */
export function parseUsageLine(line: string): {
  readonly surface: UsageSurface
  readonly model: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly costUsd?: number
} | undefined {
  const match = USAGE_LINE.exec(line)
  if (match === null) return undefined
  const [, surface, model, input, output, cost] = match
  return {
    surface: surface as UsageSurface,
    model: model!,
    inputTokens: Number(input),
    outputTokens: Number(output),
    ...(cost === undefined ? {} : { costUsd: Number(cost) }),
  }
}

/** The keys a final `done` frame carries for a finished turn (FR-003). */
export function usageFrameFields(usage: TurnUsage): Record<string, unknown> {
  const cost = usage.costUsd === undefined ? { costUnpriced: true } : { costUsd: usage.costUsd }
  return { usage: { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }, model: usage.model, ...cost }
}
