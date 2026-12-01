/**
 * `loopzero-agents/advisor` — a reviewer that watches a run on the session's own model and gives the
 * agent a short correction when it repeats a failing call or drifts from the request (OC-123).
 * A subpath, not the root: it is opt-in, and every review is an extra model call.
 */
export { AdvisorConfigError, createAdvisor } from './advisor/advisor.js'
export type {
  Advisor,
  AdvisorModel,
  AdvisorModelAnswer,
  AdvisorOptions,
  AdvisorOutcome,
  AdvisorReview,
  AdvisorTotals,
} from './advisor/advisor.js'
export { CORRECTION_MAX_WORDS, buildReviewPrompt, readVerdict } from './advisor/review-prompt.js'
export type {
  AdvisorReviewRequest,
  AdvisorToolStep,
  AdvisorTrigger,
  AdvisorVerdict,
} from './advisor/review-prompt.js'
/**
 * The SDK types a review carries (`AdvisorModelAnswer.usage` / `.cost`, `AdvisorReview.usage` /
 * `.cost`), re-exported so a consumer names them from this entry instead of importing
 * `loopzero-sdk` directly (`tests/unit/every-public-type-crosses-the-barrel.test.ts`).
 */
export type { CostBreakdown, TokenUsage } from 'loopzero-sdk'
