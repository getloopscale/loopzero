import type { CustomTool } from 'loopzero-sdk'
import { createDeepResearchTool, createWebSourceReader, type DeepResearchRunOutcome, type ResearchReadSource } from 'loopzero-agents/tools'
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
