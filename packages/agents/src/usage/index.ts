/**
 * `loopzero-agents/usage` — M84: the runtime-neutral half of cost tracking.
 *
 * The acceptance criterion of the milestone, stated as a package boundary: a terminal product that
 * depends ONLY on `loopzero-agents` can record and query usage without adding `loopzero`.
 *
 * The HTTP wiring — `trackAgentRun`, spans named `http.request`, keying by `requestId` — stays in
 * `loopzero/server/cost`, and re-exports these for one major so nothing breaks (Top-risk 1).
 */
export { InMemoryUsageStorage } from './in-memory-usage.js'
// The tool-facing half: what a handler running INSIDE the loop can ask about the run it is part of.
// It lands on this subpath and not the main barrel because it belongs to the same subject — real
// provider-reported usage — and because the barrel is a measured 36.5 KB against a 37.5 KB ceiling.
export { readRunUsage } from './run-usage.js'
export { formatUsd, usageFromRun } from './usage-from-run.js'
// The footer a chat reply carries for its turn; it prints amounts through `formatUsd`.
export { formatUsageFooter } from './usage-footer.js'
export type { UsageFooterInput, UsageFooterMode } from './usage-footer.js'
// One chat turn's usage under its model, priced or explicitly unpriced; what a turn outcome carries.
export { pricedTurnUsage } from './turn-usage.js'
export type { PricedTurnUsage } from './turn-usage.js'
export type { RunUsageSource, UsageFromRunContext } from './usage-from-run.js'
export type { RunUsageSnapshot } from './run-usage.js'
export type {
  ToolUsageRecord,
  UsageQuery,
  UsageRecord,
  UsageResult,
  UsageStorageAdapter,
} from './usage-types.js'
