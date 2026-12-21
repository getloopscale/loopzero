/** `loopzero traces list|show <agent>`: the stored runs of an agent in a running app. */
import type { StoredSpan, TraceSummary } from '../../server/agent/trace-store.js'

import { type FeedbackCommandOptions, headersOf } from './feedback.js'

export interface TracesCommandOptions {
  readonly action: 'list' | 'show'
  readonly agent: string
  /** Where the app answers. */
  readonly url: string
  /** For `show`: the trace id of the run. */
  readonly trace?: string
  readonly limit?: string | number
  readonly session?: string
  readonly status?: string
  /** `Name: value`, once or several times: what the agent's policy needs to admit the caller. */
  readonly header?: FeedbackCommandOptions['header']
  readonly json?: boolean
}

async function refusalOf(response: Response, agent: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string }
  } | null
  const reason = body?.error?.message
  if (response.status === 404 && body?.error === undefined) {
    return `No trace route for "${agent}" (404). The agent needs \`export const feedback = {}\`.`
  }
  return `The app answered ${response.status}` + (reason === undefined ? '' : `: ${reason}`)
}

function lineOf(trace: TraceSummary): string {
  const parts = [
    new Date(trace.endedAt).toISOString(),
    trace.traceId,
    trace.status,
    `${trace.durationMs}ms`,
    `${trace.spanCount} spans`,
    trace.model,
    trace.totalTokens === undefined ? undefined : `${trace.totalTokens} tokens`,
    trace.costUsd === undefined ? undefined : `$${trace.costUsd}`,
    trace.sessionId === undefined ? undefined : `session ${trace.sessionId}`,
  ]
  return parts.filter((part) => part !== undefined).join('  ')
}

const SHOWN = ['tool', 'gen_ai.request.model', 'tokens.total', 'cost.usd', 'approvalId']

/** The spans as a tree under `agent.run`, children in the order they were kept. */
function treeOf(spans: readonly StoredSpan[]): string[] {
  const run = spans.find((span) => span.name === 'agent.run')
  const ids = new Set(spans.map((span) => span.spanId))
  const children = new Map<string | undefined, StoredSpan[]>()
  for (const span of [...spans].sort((a, b) => a.startedAt - b.startedAt)) {
    // The run hangs under a request span the store does not keep; it is the root here.
    const parent = span === run || !ids.has(span.parentSpanId ?? '') ? undefined : span.parentSpanId
    children.set(parent, [...(children.get(parent) ?? []), span])
  }
  const lines: string[] = []
  const walk = (parent: string | undefined, depth: number): void => {
    for (const span of children.get(parent) ?? []) {
      const details = SHOWN.flatMap((key) =>
        key in span.attributes ? [`${key}=${String(span.attributes[key])}`] : [],
      )
      const failure = span.status === 'error' ? `  error: ${span.statusMessage ?? ''}` : ''
      const line = `${'  '.repeat(depth)}${span.name}  ${span.endedAt - span.startedAt}ms  ${details.join(' ')}${failure}`
      lines.push(line.trimEnd())
      walk(span.spanId, depth + 1)
    }
  }
  walk(undefined, 0)
  return lines
}

export async function tracesCommand(
  options: TracesCommandOptions,
  request: typeof fetch = fetch,
): Promise<string[]> {
  const { agent, trace } = options
  const base = `/api/agents/${encodeURIComponent(agent)}/traces`
  if (options.action === 'show' && trace === undefined) {
    throw new Error('`loopzero traces show` needs the trace id of the run')
  }
  const show = options.action === 'show' && trace !== undefined
  const url = new URL(show ? `${base}/${encodeURIComponent(trace)}` : base, options.url)
  if (!show) {
    if (options.limit !== undefined) url.searchParams.set('limit', String(options.limit))
    if (options.session !== undefined) url.searchParams.set('sessionId', options.session)
    if (options.status !== undefined) url.searchParams.set('status', options.status)
  }
  const response = await request(url, { headers: headersOf(options.header) })
  if (!response.ok) throw new Error(await refusalOf(response, agent))
  if (show) {
    const body = (await response.json()) as { spans: StoredSpan[] }
    return options.json === true ? [JSON.stringify(body)] : treeOf(body.spans)
  }
  const { traces } = (await response.json()) as { traces: TraceSummary[] }
  if (options.json === true) return [JSON.stringify(traces)]
  return traces.length === 0 ? ['No stored runs.'] : traces.map(lineOf)
}
