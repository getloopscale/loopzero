/** `loopzero feedback <agent>`: what people and scorers said about the runs of a running app. */
import type { Feedback } from '../../server/agent/feedback-store.js'

export interface FeedbackCommandOptions {
  readonly agent: string
  /** Where the app answers. */
  readonly url: string
  readonly trace?: string
  readonly limit?: string | number
  /** `Name: value`, once or several times: what the agent's policy needs to admit the caller. */
  readonly header?: string | readonly string[]
  readonly json?: boolean
}

export function headersOf(header: FeedbackCommandOptions['header']): Record<string, string> {
  const lines = typeof header === 'string' ? [header] : (header ?? [])
  return Object.fromEntries(
    lines.map((line) => {
      const colon = line.indexOf(':')
      if (colon < 1) throw new Error('--header takes "Name: value"')
      return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()]
    }),
  )
}

async function refusalOf(response: Response, agent: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
  const reason = body?.error?.message
  if (response.status === 404) {
    return `No feedback route for "${agent}" (404). The agent needs \`export const feedback = {}\`.`
  }
  if (response.status === 400 && reason === 'traceId is required') {
    return 'Pass --trace: without it, only a caller that `feedback.canReadAll` accepts may list.'
  }
  return `The app answered ${response.status}` + (reason === undefined ? '' : `: ${reason}`)
}

/** One line for each rating. Newlines in a comment would break the list, so they become spaces. */
function lineOf(entry: Feedback): string {
  const who = entry.source === 'scorer' ? 'scorer' : (entry.author ?? 'anonymous')
  const comment = entry.comment === undefined ? '' : `  ${entry.comment.replaceAll(/\s+/g, ' ')}`
  const when = new Date(entry.createdAt).toISOString()
  return `${when}  ${entry.traceId}  ${entry.name} ${entry.value}  ${who}${comment}`
}

export async function feedbackCommand(
  options: FeedbackCommandOptions,
  request: typeof fetch = fetch,
): Promise<string[]> {
  const { agent } = options
  const url = new URL(`/api/agents/${encodeURIComponent(agent)}/feedback`, options.url)
  if (options.trace !== undefined) url.searchParams.set('traceId', options.trace)
  if (options.limit !== undefined) url.searchParams.set('limit', String(options.limit))
  const response = await request(url, { headers: headersOf(options.header) })
  if (!response.ok) throw new Error(await refusalOf(response, agent))
  const { feedback } = (await response.json()) as { feedback: Feedback[] }
  if (options.json === true) return [JSON.stringify(feedback)]
  return feedback.length === 0 ? ['No feedback.'] : feedback.map(lineOf)
}
