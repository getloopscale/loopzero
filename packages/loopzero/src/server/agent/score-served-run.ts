/** Runs the scorers an agent declares on the runs it serves, once each answer is out. */

import { createLogger } from '../observability/logger.js'

import { type AgentFeedback, recordFeedback, type RunScorer, type ScoredRun } from './feedback.js'
import { getTraceStore, type TraceStore } from './trace-store.js'

interface ServedChunk {
  readonly type?: string
  readonly delta?: string
  readonly toolCallId?: string
  readonly toolName?: string
  readonly input?: unknown
  readonly output?: unknown
  readonly errorText?: string
}

export interface ServedRunToScore {
  readonly feedback: AgentFeedback | undefined
  readonly agentName: string
  /** The message that started the run. */
  readonly input: string
  readonly traceId: string
  /**
   * Whether the trace store keeps the question and answer of this run for a later score. False for
   * a continuation, which carries no question.
   */
  readonly keepRun?: boolean
  /** The run span, which the kept record belongs to; without it the store keeps no record. */
  readonly runSpanId?: string
}

const log = createLogger({ context: { scope: 'loopzero:run-scorer' } })

type Call = ScoredRun['toolCalls'][number]

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value ?? null)
}

/** Gathers what a scorer reads from the chunks of a run. */
class RunTranscript {
  private readonly calls = new Map<string, Call>()
  /** The text since the last tool call, and the last text before it that was not empty. */
  private text = ''
  private earlier = ''
  private finished = false
  private failed = false

  add(chunk: ServedChunk): void {
    const id = chunk.toolCallId ?? ''
    const call = this.calls.get(id)
    if (chunk.type === 'text-delta') this.text += chunk.delta ?? ''
    else if (chunk.type === 'finish') this.finished = true
    else if (chunk.type === 'error') this.failed = true
    else if (chunk.type === 'tool-input-available') {
      this.earlier = this.text.trim() === '' ? this.earlier : this.text
      this.text = ''
      const input = (chunk.input ?? {}) as Record<string, unknown>
      this.calls.set(id, { name: chunk.toolName ?? 'unknown', input, isError: false })
    } else if (chunk.type === 'tool-output-available' && call !== undefined) {
      this.calls.set(id, { ...call, output: textOf(chunk.output) })
    } else if (chunk.type === 'tool-output-error' && call !== undefined) {
      this.calls.set(id, { ...call, output: chunk.errorText ?? '', isError: true })
    }
  }

  /** The answer, or `undefined` for a run that failed or said nothing. */
  answer(): string | undefined {
    const text = (this.text.trim() === '' ? this.earlier : this.text).trim()
    return this.finished && !this.failed && text !== '' ? text : undefined
  }

  toolCalls(): Call[] {
    return [...this.calls.values()]
  }
}

/** Scores `run` with `scorer` and stores the score as feedback of the run's trace. */
export async function storeScore(
  scorer: RunScorer,
  {
    agentName,
    input,
    traceId,
    runSpanId,
  }: Pick<ServedRunToScore, 'agentName' | 'input' | 'traceId' | 'runSpanId'>,
  run: { readonly answer: string; readonly toolCalls: readonly Call[] },
): Promise<void> {
  const { score, reason } = await scorer.score(run.answer, undefined, {
    input,
    conversation: [
      { role: 'user', text: input },
      { role: 'assistant', text: run.answer },
    ],
    toolCalls: run.toolCalls,
  })
  if (!(score >= 0 && score <= 1)) throw new Error(`the score ${score} is not from 0 to 1`)
  const now = Date.now()
  await recordFeedback({
    id: globalThis.crypto.randomUUID(),
    agentName,
    traceId,
    // A score of a stored run hangs under that run's span, as the trace can hold several runs.
    ...(runSpanId === undefined ? {} : { spanId: runSpanId }),
    name: scorer.name,
    value: score,
    ...(reason === undefined ? {} : { comment: reason }),
    author: null,
    source: 'scorer',
    createdAt: now,
    updatedAt: now,
  })
}

async function* observed<T>(
  chunks: AsyncIterable<T>,
  scorers: readonly RunScorer[],
  run: ServedRunToScore,
  store: TraceStore | undefined,
): AsyncIterable<T> {
  const transcript = new RunTranscript()
  for await (const chunk of chunks) {
    transcript.add(chunk as ServedChunk)
    yield chunk
  }
  const answer = transcript.answer()
  if (answer === undefined) return
  const toolCalls = transcript.toolCalls()
  if (store !== undefined && run.runSpanId !== undefined) {
    const { agentName, input, traceId, runSpanId } = run
    const record = { runSpanId, agentName, input, answer, toolCalls }
    // Called inside a promise, so a store that throws instead of rejecting cannot end the stream.
    void Promise.resolve()
      .then(() => store.recordRun(traceId, record))
      .catch((error: unknown) => {
        log.error('the trace store refused a run, so it cannot be scored later', {
          agent: agentName,
          traceId,
          reason: error instanceof Error ? error.message : String(error),
        })
      })
  }
  for (const scorer of scorers) {
    // Not awaited: the person has the answer, and the stream ends without waiting for a judge.
    void storeScore(scorer, run, { answer, toolCalls }).catch((error: unknown) => {
      log.error('a scorer failed, so this run has no score from it', {
        agent: run.agentName,
        scorer: scorer.name,
        traceId: run.traceId,
        reason: error instanceof Error ? error.message : String(error),
      })
    })
  }
}

/**
 * The run's chunks, unchanged, with the sampled scorers run after the last one. Which scorers see a
 * run is drawn before it starts, so a run none of them drew passes through untouched.
 */
export function scoreServedRun<T>(
  chunks: AsyncIterable<T>,
  run: ServedRunToScore,
): AsyncIterable<T> {
  const drawn = (run.feedback?.scorers ?? [])
    // eslint-disable-next-line sonarjs/pseudo-random -- a sampling draw, not a secret
    .filter(({ sampleRate }) => Math.random() < sampleRate)
    .map(({ scorer }) => scorer)
  const store = run.keepRun === false ? undefined : getTraceStore()
  return drawn.length === 0 && store === undefined ? chunks : observed(chunks, drawn, run, store)
}
