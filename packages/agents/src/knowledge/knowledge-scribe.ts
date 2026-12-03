/**
 * The knowledge scribe (OC-121): conversations, and batches of documents from the document scribes
 * (`knowledge-document-scribes.ts`), handed to it are read by the knowledge extractor in the
 * background, one after another, so the turn or the inbound message that produced them is never
 * delayed.
 *
 * What it may spend is bounded before any model call: at most `maxRunsPerDay` extractions and
 * `maxCharsPerDay` characters of transcript per UTC day, and at most `maxPending` conversations
 * waiting. A conversation over a bound is not read, and the caller is told why. The scribe can be
 * turned off and on at any time; while off it reads nothing and queues nothing.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import {
  isDocumentExtraction,
  type KnowledgeDocumentExtractionInput,
  type KnowledgeExtractionInput,
  type KnowledgeExtractionResult,
  type KnowledgeExtractor,
} from './knowledge-extractor.js'

/** What became of a conversation handed to {@link KnowledgeScribe.observe}. */
export type ScribeAdmission =
  /** Queued: it will be read. */
  | 'queued'
  /** The scribe is off. */
  | 'disabled'
  /** Today's run or character budget would be exceeded. */
  | 'budget_exhausted'
  /** `maxPending` conversations are already waiting. */
  | 'queue_full'
  /** No message has text: nothing to read. */
  | 'empty'

export interface KnowledgeScribeStatus {
  readonly enabled: boolean
  /** The UTC day the counters below are for, `YYYY-MM-DD`. */
  readonly day: string
  readonly runsToday: number
  readonly maxRunsPerDay: number
  readonly charsToday: number
  readonly maxCharsPerDay: number
  /** Conversations admitted and not yet read. */
  readonly pending: number
  readonly maxPending: number
  /** Since the scribe was created. */
  readonly totals: {
    readonly extracted: number
    readonly failed: number
    readonly facts: number
    readonly commitments: number
    readonly refused: Readonly<Record<Exclude<ScribeAdmission, 'queued'>, number>>
  }
  /** Epoch milliseconds of the last finished extraction, successful or not. */
  readonly lastRunAt?: number
  /** The message of the last failed extraction. */
  readonly lastError?: string
}

export interface CreateKnowledgeScribeOptions {
  readonly extractor: KnowledgeExtractor
  /** Whether the scribe starts on. Default `true`. */
  readonly enabled?: boolean
  /** Extractions (model calls) per UTC day at most. Default 200. */
  readonly maxRunsPerDay?: number
  /** Characters of transcript handed to the extractor per UTC day at most. Default 2 000 000. */
  readonly maxCharsPerDay?: number
  /** Conversations waiting at most. Default 20. */
  readonly maxPending?: number
  /** The clock. Default `Date.now`. */
  readonly now?: () => number
  /** Every finished extraction. */
  readonly onResult?: (result: KnowledgeExtractionResult) => void
  /** Every failed extraction: the error the extractor or the store raised. */
  readonly onError?: (error: unknown, conversationId: string) => void
  /** Every conversation not read, with why. */
  readonly onRefused?: (reason: Exclude<ScribeAdmission, 'queued'>, conversationId: string) => void
}

export interface KnowledgeScribe {
  /**
   * Hand a conversation (a finished turn, a transcript) or a batch of documents (mails, chat
   * channel messages, meeting notes) to the scribe. Returns at once: `queued` when it will be read
   * in the background, or why it will not be. Its characters count against today's budget from the
   * moment it is queued, so the budget holds however many are waiting.
   */
  observe(input: KnowledgeExtractionInput | KnowledgeDocumentExtractionInput): ScribeAdmission
  /** Turn the scribe on or off. Turning it off leaves what is already queued to finish. */
  setEnabled(enabled: boolean): void
  status(): KnowledgeScribeStatus
  /** Settles when every conversation queued so far has been read; for shutdown and tests. */
  idle(): Promise<void>
}

/** A bound that is not a positive integer. */
export class KnowledgeScribeConfigError extends LoopZeroAgentError {
  override readonly name = 'KnowledgeScribeConfigError'

  constructor(field: string, value: unknown) {
    super(`knowledge scribe: ${field} must be a positive integer, got ${String(value)}`, {
      code: 'KNOWLEDGE_SCRIBE_CONFIG',
      isRetryable: false,
    })
  }
}

const DEFAULT_MAX_RUNS_PER_DAY = 200
const DEFAULT_MAX_CHARS_PER_DAY = 2_000_000
const DEFAULT_MAX_PENDING = 20

/** Build a scribe over `options.extractor`. Throws {@link KnowledgeScribeConfigError} for a bad bound. */
export function createKnowledgeScribe(options: CreateKnowledgeScribeOptions): KnowledgeScribe {
  const maxRunsPerDay = positive('maxRunsPerDay', options.maxRunsPerDay ?? DEFAULT_MAX_RUNS_PER_DAY)
  const maxCharsPerDay = positive(
    'maxCharsPerDay',
    options.maxCharsPerDay ?? DEFAULT_MAX_CHARS_PER_DAY,
  )
  const maxPending = positive('maxPending', options.maxPending ?? DEFAULT_MAX_PENDING)
  const now = options.now ?? Date.now
  let enabled = options.enabled ?? true
  let day = dayOf(now())
  let runsToday = 0
  let charsToday = 0
  let pending = 0
  let lastRunAt: number | undefined
  let lastError: string | undefined
  const totals = {
    extracted: 0,
    failed: 0,
    facts: 0,
    commitments: 0,
    refused: { disabled: 0, budget_exhausted: 0, queue_full: 0, empty: 0 },
  }
  let chain: Promise<unknown> = Promise.resolve()

  const rollDay = (): void => {
    const today = dayOf(now())
    if (today !== day) {
      day = today
      runsToday = 0
      charsToday = 0
    }
  }

  const refuse = (
    reason: Exclude<ScribeAdmission, 'queued'>,
    conversationId: string,
  ): ScribeAdmission => {
    totals.refused[reason] += 1
    options.onRefused?.(reason, conversationId)
    return reason
  }

  const read = async (
    input: KnowledgeExtractionInput | KnowledgeDocumentExtractionInput,
  ): Promise<void> => {
    try {
      const result = await options.extractor.extract(input)
      totals.extracted += 1
      totals.facts += result.facts.length
      totals.commitments += result.commitments.length
      options.onResult?.(result)
    } catch (error) {
      totals.failed += 1
      lastError = error instanceof Error ? error.message : String(error)
      options.onError?.(error, input.conversationId)
    } finally {
      pending -= 1
      lastRunAt = now()
    }
  }

  return {
    observe: (input) => {
      rollDay()
      if (!enabled) return refuse('disabled', input.conversationId)
      const texts = isDocumentExtraction(input) ? input.documents : input.messages
      const chars = texts.reduce((sum, item) => sum + item.text.trim().length, 0)
      if (chars === 0) return refuse('empty', input.conversationId)
      if (pending >= maxPending) return refuse('queue_full', input.conversationId)
      if (runsToday + 1 > maxRunsPerDay || charsToday + chars > maxCharsPerDay) {
        return refuse('budget_exhausted', input.conversationId)
      }
      runsToday += 1
      charsToday += chars
      pending += 1
      chain = chain.then(() => read(input))
      return 'queued'
    },
    setEnabled: (value) => {
      enabled = value
    },
    status: () => {
      rollDay()
      return {
        enabled,
        day,
        runsToday,
        maxRunsPerDay,
        charsToday,
        maxCharsPerDay,
        pending,
        maxPending,
        totals: { ...totals, refused: { ...totals.refused } },
        ...(lastRunAt === undefined ? {} : { lastRunAt }),
        ...(lastError === undefined ? {} : { lastError }),
      }
    },
    idle: async () => {
      // A conversation queued while waiting extends the chain; wait until it stops growing.
      for (;;) {
        const seen = chain
        await seen
        if (seen === chain) return
      }
    },
  }
}

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function positive(field: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) throw new KnowledgeScribeConfigError(field, value)
  return value
}
