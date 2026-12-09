import type { CostBreakdown, TokenUsage } from 'loopzero-sdk'

import type { DreamCandidate, DreamExclusions, DreamRejection, DreamTheme } from './phases.js'

/** What started a run. */
export type DreamTrigger = 'schedule' | 'manual' | 'command'

/**
 * How a run ended:
 * - `ok`: the model answered and every gate was applied (zero promotions is still `ok`).
 * - `degraded`: the model was absent, failed, timed out or answered out of contract; a fallback
 *   diary entry was written, nothing was promoted, and the same material is read again next run.
 * - `skipped`: nothing new since the last run (see `reason`); no model call was made.
 * - `failed`: reading the sources or the memory, or writing, threw (see `error`).
 */
export type DreamStatus = 'ok' | 'degraded' | 'skipped' | 'failed'

/** A memory a run saved. */
export interface DreamPromotion extends DreamCandidate {
  /** The id the memory store gave it, which `undo` removes. */
  readonly memoryId: string
  /** The saved memories this one made obsolete and the run removed, which `undo` saves again. */
  readonly replaced?: readonly { readonly memoryId: string; readonly text: string }[]
}

/** Everything one run did, as `run` returns it and the state keeps it. */
export interface DreamRunReport {
  readonly id: string
  readonly trigger: DreamTrigger
  /** A preview: the model was asked, nothing was written anywhere. */
  readonly dryRun: boolean
  readonly status: DreamStatus
  /** Why a run was skipped or degraded, in a few words. */
  readonly reason?: string
  /** For `failed`. */
  readonly error?: string
  /** ISO 8601. */
  readonly startedAt: string
  readonly durationMs: number
  /** Traces read from the sources within the lookback window. */
  readonly tracesRead: number
  /** Traces the model was shown. */
  readonly tracesUsed: number
  readonly excluded: DreamExclusions
  readonly themes: readonly DreamTheme[]
  /** Memories proposed by the model. */
  readonly proposed: number
  /** Memories saved (a preview lists what it would save, with an empty `memoryId`). */
  readonly promoted: readonly DreamPromotion[]
  /** Proposals not saved, counted by reason; never their text. */
  readonly rejected: Partial<Record<DreamRejection, number>>
  /** The diary entry written for the run (a preview: the one it would write). */
  readonly diary?: string
  readonly usage?: TokenUsage
  readonly cost?: CostBreakdown
  /** ISO 8601, when `undo` removed what the run saved. */
  readonly undoneAt?: string
}
