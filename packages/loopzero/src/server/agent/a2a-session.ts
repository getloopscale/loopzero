/**
 * The sessions behind A2A contexts. A context's session id is derived from the caller and the
 * context id, so anyone who knows both can name it; the run and thread routes refuse the whole
 * namespace, and only the A2A route opens a session in it.
 */
import { createHash } from 'node:crypto'

const PREFIX = 'a2a-'

/**
 * The session a context's turns run in, which belongs to the caller as its tasks do. A client
 * chooses its `contextId`, so two callers can send the same one; keyed by the context alone, the
 * second would read and write the first one's conversation. Hashing also keeps a client's value
 * out of session file names. Anonymous callers share one scope, as they share their tasks.
 */
export function a2aSessionId(subjectId: string | undefined, contextId: string): string {
  const caller = subjectId === undefined ? 'anonymous' : 'subject:' + subjectId
  const key = `${caller}\0${contextId}`
  return PREFIX + createHash('sha256').update(key).digest('hex').slice(0, 40)
}

/** A refusal for a session id in the A2A namespace sent to another route, or `undefined`. */
export function refuseA2ASession(sessionId: string): Response | undefined {
  if (!sessionId.startsWith(PREFIX)) return undefined
  return new Response(
    JSON.stringify({
      error: {
        code: 'BAD_REQUEST',
        message: `session ids starting with "${PREFIX}" belong to A2A contexts; send those turns to the agent's /a2a route`,
      },
    }),
    { status: 400, headers: { 'content-type': 'application/json; charset=utf-8' } },
  )
}
