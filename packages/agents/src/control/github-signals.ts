/**
 * Pull requests a session follows. The agent subscribes with a tool, and GitHub's webhook tells the
 * session about reviews, comments and changes of state.
 */
import { Tool, type CustomTool } from 'loopzero-sdk'
import { z } from 'zod'

import { frameUntrustedText } from '../knowledge/untrusted-frame.js'

import type { NotificationRecord } from './notification-store.js'
import type { Signal, SignalProvider } from './signals.js'

export interface GitHubSignalsOptions {
  readonly provider: SignalProvider
  /** The repositories a session may follow, as `owner/name`. */
  readonly repositories: readonly string[]
  /**
   * The logins whose reviews and comments reach a session. Anyone can comment on a public pull
   * request, and what they write is read by the agent, so everybody else is left out.
   */
  readonly allowlist: readonly string[]
}

/** A delivery whose signature was checked, as the handler of a `defineWebhook` gets it. */
export interface GitHubDelivery {
  readonly request: Request
  readonly rawBody: string
}

export interface GitHubSignals {
  /** `github_subscribe_pr` and `github_unsubscribe_pr`, for the agent of one session. */
  tools(sessionId: string): CustomTool[]
  /**
   * Tell the sessions that follow the pull request of `delivery`. Returns what was recorded: nothing
   * for an event of another kind, or by an author who is not in the allowlist.
   */
  handle(delivery: GitHubDelivery): Promise<NotificationRecord[]>
}

/** The fields of GitHub's deliveries this reads. */
interface GitHubPayload {
  readonly action?: string
  readonly repository?: { readonly full_name: string }
  readonly sender?: { readonly login: string }
  readonly pull_request?: { readonly number: number; readonly merged?: boolean }
  readonly issue?: { readonly number: number; readonly pull_request?: unknown }
  readonly comment?: GitHubText & { readonly path?: string; readonly line?: number | null }
  readonly review?: GitHubText & { readonly state: string }
}

interface GitHubText {
  readonly body: string | null
  readonly html_url: string
  readonly user: { readonly login: string } | null
}

/** `owner/name#123`, or `owner/name/pull/123` of an address, whatever follows the number. */
const PULL_REQUEST = /^([\w.-]+\/[\w.-]+)(?:#|\/pull\/)([1-9]\d*)(?!\w)/
const MAX_TEXT_CHARS = 8000

/** The name of a pull request as a resource. GitHub does not tell upper from lower case in it. */
export function githubPullRequestResource(repository: string, number: number): string {
  return `github:pull:${repository.toLowerCase()}#${String(number)}`
}

const PullRequestInput = z.object({
  pull_request: z
    .string()
    .min(1)
    .describe('The pull request: owner/name#123, or its address on github.com.'),
})

export function githubSignals(options: GitHubSignalsOptions): GitHubSignals {
  const { provider } = options
  const repositories = lowerCased(options.repositories)
  const allowed = lowerCased(options.allowlist)

  const tool = (
    name: string,
    description: string,
    change: (resource: string) => Promise<Record<string, unknown>>,
  ): CustomTool =>
    Tool.create({
      name,
      description: `${description} Returns JSON: { ok: true, pullRequest } or { ok: false, error, message }.`,
      inputSchema: PullRequestInput,
      handler: async (raw: unknown): Promise<string> => {
        const { pull_request: named } = PullRequestInput.parse(raw)
        const match = PULL_REQUEST.exec(named.trim().replace('https://github.com/', ''))
        if (match === null) {
          return refusal('bad_pull_request', 'give the pull request as owner/name#123')
        }
        const [, repository, number] = match
        if (!repositories.has(repository.toLowerCase())) {
          return refusal('repository_not_allowed', `${repository} cannot be followed from here`)
        }
        const changed = await change(githubPullRequestResource(repository, Number(number)))
        return JSON.stringify({ ok: true, pullRequest: `${repository}#${number}`, ...changed })
      },
    })

  return {
    tools: (sessionId) => [
      tool(
        'github_subscribe_pr',
        'Follow a GitHub pull request: its reviews, comments and changes of state (closed, merged, reopened, ready for review) arrive in this conversation as notifications.',
        async (resource) => {
          await provider.subscribe(sessionId, resource)
          return {}
        },
      ),
      tool(
        'github_unsubscribe_pr',
        'Stop following a GitHub pull request in this conversation. followed says whether it was being followed.',
        async (resource) => ({ followed: await provider.unsubscribe(sessionId, resource) }),
      ),
    ],
    handle: async ({ request, rawBody }) => {
      const payload = JSON.parse(rawBody) as GitHubPayload
      const told = read(request.headers.get('x-github-event'), payload, allowed)
      const number = payload.pull_request?.number ?? payload.issue?.number
      const repository = payload.repository?.full_name
      if (told === undefined || number === undefined || repository === undefined) return []
      const delivery = request.headers.get('x-github-delivery')
      return provider.notify({
        ...told,
        kind: 'github',
        body: `${repository}#${String(number)}: ${told.body}`,
        resource: githubPullRequestResource(repository, number),
        ...(delivery === null ? {} : { idempotencyKey: `github:${delivery}` }),
      })
    },
  }
}

const lowerCased = (names: readonly string[]): ReadonlySet<string> =>
  new Set(names.map((name) => name.toLowerCase()))

const refusal = (error: string, message: string): string =>
  JSON.stringify({ ok: false, error, message })

type Told = Pick<Signal, 'body' | 'priority'>

/** What a session is told of a delivery, or `undefined` when it is told nothing. */
function read(
  event: string | null,
  payload: GitHubPayload,
  allowed: ReadonlySet<string>,
): Told | undefined {
  const { action, review } = payload
  const heard = ({ user }: GitHubText): boolean =>
    user !== null && allowed.has(user.login.toLowerCase())
  switch (event) {
    case 'pull_request':
      return changeOfState(payload)
    case 'issue_comment':
      // GitHub sends the comments of plain issues under the same name.
      return payload.issue?.pull_request === undefined ? undefined : commented(payload, heard)
    case 'pull_request_review_comment':
      return commented(payload, heard)
    case 'pull_request_review':
      return action === 'submitted' && review !== undefined && heard(review)
        ? reviewed(review)
        : undefined
    default:
      return undefined
  }
}

const STATES: ReadonlyMap<string, string> = new Map([
  ['closed', 'closed without merging'],
  ['reopened', 'reopened'],
  ['ready_for_review', 'marked ready for review'],
  ['converted_to_draft', 'converted to a draft'],
])

/** Says only what happened and who did it: the title and the description are free text. */
function changeOfState({ action = '', pull_request, sender }: GitHubPayload): Told | undefined {
  const state = STATES.get(action)
  if (state === undefined) return undefined
  const what = action === 'closed' && pull_request?.merged === true ? 'merged' : state
  return { body: sender === undefined ? what : `${what} by ${sender.login}` }
}

function commented(
  { action, comment }: GitHubPayload,
  heard: (text: GitHubText) => boolean,
): Told | undefined {
  if (action !== 'created' || comment === undefined || !heard(comment)) return undefined
  const what = comment.path === undefined ? 'new comment' : 'new review comment'
  return { body: written(what, comment, placeOf(comment)) }
}

function reviewed(review: NonNullable<GitHubPayload['review']>): Told | undefined {
  // A review made only of line comments has no text, and each comment has its own delivery.
  if (review.state === 'commented' && (review.body ?? '') === '') return undefined
  const wantsChanges = review.state === 'changes_requested'
  return {
    body: written(`review: ${review.state.replace(/_/g, ' ')}`, review),
    ...(wantsChanges ? { priority: 'high' } : {}),
  }
}

const placeOf = ({ path, line }: NonNullable<GitHubPayload['comment']>): Record<string, string> =>
  path === undefined ? {} : { at: typeof line === 'number' ? `${path}:${String(line)}` : path }

function written(what: string, text: GitHubText, place: Record<string, string> = {}): string {
  const by = text.user?.login ?? 'unknown'
  const body = text.body ?? ''
  const head = `${what} by ${by} (${text.html_url})`
  if (body === '') return head
  const framed = frameUntrustedText('github-comment', body.slice(0, MAX_TEXT_CHARS), {
    by,
    ...place,
  })
  return `${head}\n${framed}`
}
