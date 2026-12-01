import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import {
  createDeepResearchTool,
  createResearchJobs,
  createResearchJobTools,
  createWebSourceReader,
  type DeepResearchRunOutcome,
  type DeliverPort,
  type ResearchJobEvent,
  type ResearchJobs,
  type ResearchReadSource,
  type ScheduleTarget,
} from 'loopzero-agents/tools'
import type { WebSearchCallback } from 'loopzero-sdk-tools'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { GenerateObject } from '../workflows/triage-workflow.js'
import type { ToolSettings } from './tool-settings.js'

/** The ports `LOOPCLAW_DEEP_RESEARCH=on` gives `deep_research`: the start's web search and a screened page reader. */
export interface DeepResearchSettings {
  readonly search: WebSearchCallback
  readonly readSource: ResearchReadSource
}

/**
 * `LOOPCLAW_DEEP_RESEARCH`: unset or empty is off; `on` needs web search (`LOOPCLAW_SEARCH`,
 * `BRAVE_API_KEY` or `LOOPZERO_SEARCH_API_URL`) and refuses the start without it, since a research
 * run with no search could only answer that it found nothing. Pages are read through the same fetch
 * and DNS screen as `web_fetch`, so a private or loopback host is refused.
 */
export function readDeepResearchSettings(env: Readonly<Record<string, string | undefined>>, tools: ToolSettings): DeepResearchSettings | undefined {
  const value = env.LOOPCLAW_DEEP_RESEARCH
  if (value === undefined || value === '') return undefined
  if (value !== 'on') throw new LoopClawConfigError(`LOOPCLAW_DEEP_RESEARCH must be "on" or unset, not "${value}"`, { variable: 'LOOPCLAW_DEEP_RESEARCH' })
  const search = tools.search.adapter
  if (search === undefined) {
    throw new LoopClawConfigError('LOOPCLAW_DEEP_RESEARCH=on needs web search: set LOOPCLAW_SEARCH, BRAVE_API_KEY or LOOPZERO_SEARCH_API_URL', {
      variable: 'LOOPCLAW_DEEP_RESEARCH',
    })
  }
  return {
    search,
    readSource: createWebSourceReader({ fetchImpl: tools.fetchImpl, ...(tools.lookup === undefined ? {} : { lookup: tools.lookup }) }),
  }
}

/** One log line per run: how it ended and its counts, never the question or the report. */
export function researchRunLine(outcome: DeepResearchRunOutcome): string {
  if (outcome.status === 'failed') return `loopclaw-research: failed ${outcome.code}`
  const { searches, sourcesRead, sourcesFailed, elapsedMs } = outcome.usage
  return `loopclaw-research: completed ${String(outcome.sources)} sources cited, ${String(searches)} searches, ${String(sourcesRead)} read, ${String(sourcesFailed)} unreadable, ${String(elapsedMs)} ms`
}

/**
 * `deep_research` for a `/control` agent, over the JSON-only model call (shell withheld, memory
 * off), or none when research is off or the start has no such call.
 */
export function deepResearchTools(settings: DeepResearchSettings | undefined, generate: GenerateObject | undefined, write: (line: string) => void): CustomTool[] {
  if (settings === undefined || generate === undefined) return []
  return [
    createDeepResearchTool({
      search: settings.search,
      readSource: settings.readSource,
      generate,
      onRunEnd: (outcome) => {
        write(researchRunLine(outcome))
      },
    }),
  ]
}

/** `<workspace>/.loopclaw/research/`: one file per research job, beside the schedule's file. */
export function researchJobsDirectory(workspace: string): string {
  return join(workspace, '.loopclaw', 'research')
}

/**
 * One log line per job event that matters to an operator: queued, started, each progress step,
 * how it ended and whether its report was delivered. Counts and ids only, never the question or
 * the report.
 */
export function researchJobLine(event: ResearchJobEvent): string {
  const id = event.job.id
  switch (event.type) {
    case 'progress': {
      const step = event.progress
      switch (step.type) {
        case 'planned':
          return `loopclaw-research: ${id} planned ${String(step.subQuestions.length)} sub-questions`
        case 'searched':
          return `loopclaw-research: ${id} searched, ${String(step.results)} results`
        case 'search_failed':
          return `loopclaw-research: ${id} a search failed`
        case 'read':
          return `loopclaw-research: ${id} read a source, ${String(step.passages)} passages kept`
        case 'read_failed':
          return `loopclaw-research: ${id} could not read a source`
        case 'writing':
          return `loopclaw-research: ${id} writing the report from ${String(step.passages)} passages`
      }
      break
    }
    case 'failed':
      return `loopclaw-research: ${id} failed ${event.job.error?.code ?? ''}`
    case 'undelivered':
      return `loopclaw-research: ${id} report not delivered: ${event.code}`
    case 'completed':
      return `loopclaw-research: ${id} completed, ${String(event.job.report?.sources.length ?? 0)} sources cited`
    default:
      return `loopclaw-research: ${id} ${event.type}`
  }
  return `loopclaw-research: ${id} ${event.type}`
}

/**
 * The background research jobs of `LOOPCLAW_DEEP_RESEARCH=on`, kept under the workspace, or none
 * when research is off or the start has no JSON-only model call. Opening reads every job file, so
 * a malformed one refuses the start. `deliver` is read per report, so it may reach a channel that
 * connects after the start.
 */
export function openResearchJobs(
  settings: DeepResearchSettings | undefined,
  generate: GenerateObject | undefined,
  workspace: string,
  deliver: DeliverPort,
  write: (line: string) => void,
): ResearchJobs | undefined {
  if (settings === undefined || generate === undefined) return undefined
  return createResearchJobs({
    directory: researchJobsDirectory(workspace),
    search: settings.search,
    readSource: settings.readSource,
    generate,
    deliver,
    onEvent: (event) => {
      write(researchJobLine(event))
    },
    write,
  })
}

/**
 * The `deep_research_*` job tools. In an owner's direct chat (`chat` given) every report goes back
 * to that chat; on a `/control` agent the model may name one of `platforms` (the configured chat
 * platforms and the local inbox) or leave the report to be read later.
 */
export function researchJobTools(jobs: ResearchJobs | undefined, where: { readonly chat: ScheduleTarget } | { readonly platforms: readonly string[] }): CustomTool[] {
  if (jobs === undefined) return []
  return 'chat' in where ? createResearchJobTools({ jobs, target: where.chat }) : createResearchJobTools({ jobs, platforms: where.platforms })
}
