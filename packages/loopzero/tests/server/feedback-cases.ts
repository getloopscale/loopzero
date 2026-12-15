/** What people and scorers say about an agent's runs, whichever store keeps it. */
import { randomUUID } from 'node:crypto'

import { expect } from 'vitest'

import {
  type Feedback,
  type FeedbackStore,
  setFeedbackStore,
} from '../../src/server/agent/feedback-store.js'
import type { AgentFeedback } from '../../src/server/agent/feedback.js'
import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../src/server/agent/serve-aux-routes.js'

export const TRACE = (): string => randomUUID().replaceAll('-', '')

export interface Answer {
  status: number
  body: Feedback & { feedback: Feedback[]; error: { code: string; message: string } }
}

export interface ServedAgent {
  as(
    caller: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<Answer | null>
}

/** One agent named `support`, served the way dev and production serve it. */
export function servedAgent(mod: Record<string, unknown> = { feedback: {} }): ServedAgent {
  const agent = {
    name: 'support',
    filePath: '/a.ts',
    agentPath: '/api/agents/support',
  }
  return {
    async as(caller, method, path, body, headers = { 'x-loopzero-action': '1' }) {
      const url = `http://app.test/api/agents/support/feedback${path}`
      const deps = {
        agents: [agent],
        loadModule: () => Promise.resolve(mod),
        baseUrl: 'http://app.test',
        resolveSubject: () => (caller === null ? null : { id: caller }),
      }
      const route = await matchAgentAuxRoute(method, new URL(url).pathname, deps)
      if (route === null) return null
      const response = await serveMatchedAuxRoute(
        route,
        new Request(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        deps,
      )
      return { status: response.status, body: (await response.json()) as Answer['body'] }
    },
  }
}

export async function returnsWhatWasPosted(store: FeedbackStore): Promise<void> {
  setFeedbackStore(store)
  const app = servedAgent()
  const traceId = TRACE()
  const posted = await app.as('ana', 'POST', '', { traceId, value: 0, comment: 'wrong price' })
  expect(posted).toMatchObject({
    status: 201,
    body: { traceId, value: 0, comment: 'wrong price', author: 'ana', source: 'person' },
  })
  const read = await app.as('ana', 'GET', `?traceId=${traceId}`)
  expect(read).toEqual({ status: 200, body: { feedback: [posted?.body] } })
  const other = await app.as('ana', 'GET', `?traceId=${TRACE()}`)
  expect(other?.body.feedback).toEqual([])
}

export async function letsOnlyTheAuthorChangeIt(store: FeedbackStore): Promise<void> {
  setFeedbackStore(store)
  const app = servedAgent()
  const traceId = TRACE()
  const posted = await app.as('ana', 'POST', '', { traceId, value: 1, comment: 'good' })
  const id = posted?.body.id ?? ''
  expect((await app.as('bob', 'PUT', `/${id}`, { value: 0 }))?.status).toBe(404)
  expect((await app.as(null, 'PUT', `/${id}`, { value: 0 }))?.status).toBe(404)
  const changed = await app.as('ana', 'PUT', `/${id}`, { value: 0.5 })
  expect(changed).toMatchObject({ status: 200, body: { id, traceId, value: 0.5, author: 'ana' } })
  // A `PUT` replaces the rating: a comment it leaves out is gone.
  expect(changed?.body).not.toHaveProperty('comment')
  const read = await app.as('ana', 'GET', `?traceId=${traceId}`)
  expect(read?.body.feedback).toEqual([changed?.body])
}

export async function showsOthersOnlyToWhoMayReadAll(store: FeedbackStore): Promise<void> {
  setFeedbackStore(store)
  const declared: AgentFeedback = { canReadAll: (subject) => subject.id === 'root' }
  const app = servedAgent({ feedback: declared })
  const traceId = TRACE()
  await app.as('ana', 'POST', '', { traceId, value: 1 })
  await app.as(null, 'POST', '', { traceId, value: 0 })
  const authors = async (caller: string | null): Promise<(string | null)[] | undefined> =>
    (await app.as(caller, 'GET', `?traceId=${traceId}`))?.body.feedback.map((f) => f.author)
  expect(await authors('ana')).toEqual(['ana'])
  expect(await authors('bob')).toEqual([])
  expect(await authors(null)).toEqual([null])
  expect((await authors('root'))?.length).toBe(2)
}

export async function listsTheLatestFirst(store: FeedbackStore): Promise<void> {
  setFeedbackStore(store)
  const app = servedAgent({ feedback: { canReadAll: () => true } satisfies AgentFeedback })
  const author = `ana-${TRACE()}`
  const posted: string[] = []
  for (const value of [0, 0.5, 1]) {
    const answer = await app.as(author, 'POST', '', { traceId: TRACE(), value })
    posted.unshift(answer?.body.id ?? '')
    await new Promise((resolve) => setTimeout(resolve, 3))
  }
  const read = await app.as(author, 'GET', '?limit=2')
  expect(read?.body.feedback.map((f) => f.id)).toEqual(posted.slice(0, 2))
}
