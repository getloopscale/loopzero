/**
 * `deep_research`: the agent-facing side of {@link runDeepResearch}. The host passes the three ports
 * and the largest budget it allows; the model may ask for less, never more.
 */
import { Tool, type CustomTool } from 'loopzero-sdk'
import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import type { WebSearchCallback } from 'loopzero-sdk-tools'
import { z } from 'zod'

import { resolveResearchBudget, runDeepResearch } from './deep-research.js'
import type {
  DeepResearchReport,
  ResearchBudget,
  ResearchGenerate,
  ResearchProgress,
  ResearchReadSource,
} from './research-types.js'

export interface CreateDeepResearchToolOptions {
  readonly search: WebSearchCallback
  readonly readSource: ResearchReadSource
  readonly generate: ResearchGenerate
  /** The largest budget one call may use. The model's `max_searches` and `max_sources` only lower it. */
  readonly budget?: ResearchBudget
  /** Runs allowed at once; a call beyond it is refused, not queued. Default 1. */
  readonly maxConcurrentRuns?: number
  /** Called once per finished, failed or cancelled run, for a log line. Never given the report text. */
  readonly onRunEnd?: (outcome: DeepResearchRunOutcome) => void
  readonly onProgress?: (event: ResearchProgress) => void
  /** Overrides the tool name, for a consumer whose registry already uses it. */
  readonly name?: string
}

/** How one run of the tool ended. */
export type DeepResearchRunOutcome =
  | {
      readonly status: 'completed'
      readonly usage: DeepResearchReport['usage']
      readonly sources: number
    }
  | { readonly status: 'failed'; readonly code: string; readonly error: string }

const DESCRIPTION =
  'Research a question on the web and write a report in which every sentence cites the source it came from. ' +
  'It plans sub-questions, searches, reads the pages and keeps only passages that really occur in them. ' +
  'It takes minutes and many model calls: use it for a question that needs several sources, not for one fact. ' +
  'Returns JSON: { ok: true, report, sources, gaps, usage } where report is Markdown with [n] citations, or { ok: false, error, message }.'

/** The `deep_research` tool over the host's ports. */
export function createDeepResearchTool(options: CreateDeepResearchToolOptions): CustomTool {
  const ceiling = resolveResearchBudget(options.budget)
  const maxConcurrentRuns = options.maxConcurrentRuns ?? 1
  if (!Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1) {
    throw new LoopZeroAgentError(
      `deep_research: maxConcurrentRuns must be a positive integer, got ${String(maxConcurrentRuns)}`,
      {
        code: 'DEEP_RESEARCH_CONFIG',
        isRetryable: false,
      },
    )
  }
  const inputSchema = z.object({
    question: z.string().min(1).max(2_000).describe('The research question, stated in full.'),
    max_searches: z
      .number()
      .int()
      .min(1)
      .max(ceiling.maxSearches)
      .optional()
      .describe(`Searches to run, at most ${String(ceiling.maxSearches)}.`),
    max_sources: z
      .number()
      .int()
      .min(1)
      .max(ceiling.maxSources)
      .optional()
      .describe(`Pages to read, at most ${String(ceiling.maxSources)}.`),
  })
  let running = 0

  return Tool.create({
    name: options.name ?? 'deep_research',
    description: DESCRIPTION,
    inputSchema,
    handler: async (raw: unknown, ctx?: { signal?: AbortSignal }): Promise<string> => {
      const input = inputSchema.parse(raw)
      if (running >= maxConcurrentRuns) {
        return refuse(
          'busy',
          `${String(running)} research run(s) already in progress; wait for it to finish`,
        )
      }
      running += 1
      try {
        const report = await runDeepResearch({
          question: input.question,
          search: options.search,
          readSource: options.readSource,
          generate: options.generate,
          budget: {
            ...ceiling,
            ...(input.max_searches === undefined ? {} : { maxSearches: input.max_searches }),
            ...(input.max_sources === undefined ? {} : { maxSources: input.max_sources }),
          },
          ...(ctx?.signal === undefined ? {} : { signal: ctx.signal }),
          ...(options.onProgress === undefined ? {} : { onProgress: options.onProgress }),
        })
        options.onRunEnd?.({
          status: 'completed',
          usage: report.usage,
          sources: report.sources.length,
        })
        return JSON.stringify({
          ok: true,
          report: report.markdown,
          sources: report.sources,
          gaps: report.gaps,
          usage: report.usage,
        })
      } catch (error) {
        if (!(error instanceof LoopZeroAgentError)) throw error
        const code = error.code ?? 'DEEP_RESEARCH_FAILED'
        options.onRunEnd?.({ status: 'failed', code, error: error.name })
        // Reported rather than thrown: the model can narrow the question or tell the person.
        return refuse(code.toLowerCase(), error.message)
      } finally {
        running -= 1
      }
    },
  })
}

function refuse(error: string, message: string): string {
  return JSON.stringify({ ok: false, error, message })
}
