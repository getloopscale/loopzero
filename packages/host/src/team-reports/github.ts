import { withoutTrailingSlashes } from '../url-text.js'

import {
  defaultTeamReportFetch,
  type TeamActivityItem,
  type TeamActivitySource,
  type TeamReportFetch,
} from './activity.js'
import type { ReportPeriod } from './period.js'
import { TeamReportError } from './report-error.js'

/** A GitHub account as the REST API returns it (the fields read here). */
export interface GitHubUser {
  readonly login: string
  /** `User`, `Bot` or `Organization`. */
  readonly type?: string
}

/** One result of `GET /search/issues` (the fields read here). */
export interface GitHubSearchIssue {
  readonly number: number
  readonly title: string
  readonly html_url: string
  readonly user: GitHubUser | null
  readonly created_at: string
  readonly closed_at: string | null
  /** `https://api.github.com/repos/<owner>/<repo>`. */
  readonly repository_url: string
  /** Present on a pull request. */
  readonly pull_request?: { readonly merged_at?: string | null; readonly html_url?: string }
}

/** The answer of `GET /search/issues`. */
export interface GitHubSearchIssuesResponse {
  readonly total_count: number
  readonly incomplete_results: boolean
  readonly items: readonly GitHubSearchIssue[]
}

/** One entry of `GET /repos/{owner}/{repo}/commits` (the fields read here). */
export interface GitHubCommit {
  readonly sha: string
  readonly html_url: string
  readonly commit: {
    readonly message: string
    readonly author: { readonly name?: string; readonly date?: string } | null
  }
  /** The GitHub account the commit is linked to; `null` when its e-mail matches none. */
  readonly author: GitHubUser | null
}

export interface GitHubActivitySourceOptions {
  /** `owner/repo` names. At least one. */
  readonly repositories: readonly string[]
  /** A token that can read the repositories; without one, public repositories at a lower rate limit. */
  readonly token?: string
  /** For GitHub Enterprise Server. Default: `https://api.github.com`. */
  readonly apiBaseUrl?: string
  /** Read commits on the default branch too. Default: true. */
  readonly includeCommits?: boolean
  /** The most pages (100 items each) read per query. Default: 10, GitHub search's own ceiling. */
  readonly maxPages?: number
  readonly fetch?: TeamReportFetch
  /** Default: `loopzero-host`. */
  readonly userAgent?: string
}

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/
const PER_PAGE = 100

const isBot = (user: GitHubUser | null): boolean =>
  user !== null && (user.type === 'Bot' || user.login.endsWith('[bot]'))

/** `2026-11-30T00:00:00Z`: GitHub search takes whole seconds. */
const searchTime = (date: Date): string => `${date.toISOString().slice(0, 19)}Z`

function repositoryOf(item: GitHubSearchIssue, fallback: string): string {
  const match = /\/repos\/([^/]+\/[^/]+)$/.exec(item.repository_url)
  return match?.[1] ?? fallback
}

function checkSearchAnswer(body: unknown, what: string): GitHubSearchIssuesResponse {
  const answer = body as Partial<GitHubSearchIssuesResponse> | null
  if (answer === null || typeof answer !== 'object' || !Array.isArray(answer.items)) {
    throw new TeamReportError('source_failed', `GitHub ${what}: the answer has no items array`)
  }
  return answer as GitHubSearchIssuesResponse
}

function checkCommitsAnswer(body: unknown, what: string): readonly GitHubCommit[] {
  if (!Array.isArray(body))
    throw new TeamReportError(
      'source_failed',
      `GitHub ${what}: the answer is not an array of commits`,
    )
  return body as GitHubCommit[]
}

/**
 * Activity from GitHub's REST API for each repository: pull requests merged and opened, issues
 * opened and closed (through `GET /search/issues`), and commits (`GET /repos/{repo}/commits`). Bot
 * accounts are left out. A non-2xx answer throws `TeamReportError` `source_failed` with its status.
 */
export function githubActivitySource(options: GitHubActivitySourceOptions): TeamActivitySource {
  if (options.repositories.length === 0) {
    throw new TeamReportError(
      'invalid_options',
      'githubActivitySource needs at least one repository',
    )
  }
  for (const repository of options.repositories) {
    if (!REPOSITORY.test(repository)) {
      throw new TeamReportError(
        'invalid_options',
        `a repository is "owner/repo", got ${JSON.stringify(repository)}`,
      )
    }
  }
  const maxPages = options.maxPages ?? 10
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new TeamReportError(
      'invalid_options',
      `maxPages must be a positive integer, got ${String(maxPages)}`,
    )
  }
  const base = withoutTrailingSlashes(options.apiBaseUrl ?? 'https://api.github.com')
  const fetcher = options.fetch ?? defaultTeamReportFetch
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    'user-agent': options.userAgent ?? 'loopzero-host',
    ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
  }

  async function get(url: string, what: string, signal?: AbortSignal): Promise<unknown> {
    const response = await fetcher(url, { headers, ...(signal === undefined ? {} : { signal }) })
    if (!response.ok) {
      throw new TeamReportError(
        'source_failed',
        `GitHub answered ${String(response.status)} to ${what}`,
        {
          status: response.status,
        },
      )
    }
    return response.json()
  }

  async function search(
    query: string,
    what: string,
    signal?: AbortSignal,
  ): Promise<GitHubSearchIssue[]> {
    const found: GitHubSearchIssue[] = []
    for (let page = 1; page <= maxPages; page += 1) {
      const url = `${base}/search/issues?q=${encodeURIComponent(query)}&per_page=${String(PER_PAGE)}&page=${String(page)}`
      const answer = checkSearchAnswer(await get(url, what, signal), what)
      found.push(...answer.items)
      if (answer.items.length < PER_PAGE || found.length >= answer.total_count) break
    }
    return found
  }

  async function commits(
    repository: string,
    period: ReportPeriod,
    signal?: AbortSignal,
  ): Promise<TeamActivityItem[]> {
    const what = `the commits of ${repository}`
    const items: TeamActivityItem[] = []
    for (let page = 1; page <= maxPages; page += 1) {
      const url = `${base}/repos/${repository}/commits?since=${encodeURIComponent(period.start.toISOString())}&until=${encodeURIComponent(period.end.toISOString())}&per_page=${String(PER_PAGE)}&page=${String(page)}`
      const answer = checkCommitsAnswer(await get(url, what, signal), what)
      for (const commit of answer) {
        if (isBot(commit.author)) continue
        const at = commit.commit.author?.date
        if (at === undefined) continue
        items.push({
          kind: 'commit',
          actor: commit.author?.login ?? commit.commit.author?.name ?? 'unknown',
          title: commit.commit.message.split('\n')[0] ?? '',
          place: repository,
          reference: commit.sha.slice(0, 7),
          url: commit.html_url,
          at,
        })
      }
      if (answer.length < PER_PAGE) break
    }
    return items
  }

  async function forRepository(
    repository: string,
    period: ReportPeriod,
    signal?: AbortSignal,
  ): Promise<TeamActivityItem[]> {
    const range = `${searchTime(period.start)}..${searchTime(new Date(period.end.getTime() - 1000))}`
    const issueItem = (
      item: GitHubSearchIssue,
      kind: TeamActivityItem['kind'],
      at: string,
    ): TeamActivityItem => ({
      kind,
      actor: item.user?.login ?? 'unknown',
      title: item.title,
      place: repositoryOf(item, repository),
      reference: `#${String(item.number)}`,
      url: item.html_url,
      at,
    })
    const [merged, openedPulls, openedIssues, closedIssues, commitItems] = await Promise.all([
      search(
        `repo:${repository} is:pr is:merged merged:${range}`,
        `the merged pull requests of ${repository}`,
        signal,
      ),
      search(
        `repo:${repository} is:pr created:${range}`,
        `the opened pull requests of ${repository}`,
        signal,
      ),
      search(
        `repo:${repository} is:issue created:${range}`,
        `the opened issues of ${repository}`,
        signal,
      ),
      search(
        `repo:${repository} is:issue is:closed closed:${range}`,
        `the closed issues of ${repository}`,
        signal,
      ),
      options.includeCommits === false ? Promise.resolve([]) : commits(repository, period, signal),
    ])
    const human = (item: GitHubSearchIssue): boolean => !isBot(item.user)
    return [
      // A merge is credited to the pull request's author: search results do not name who merged it.
      ...merged
        .filter(human)
        .map((item) =>
          issueItem(
            item,
            'pull_request_merged',
            item.pull_request?.merged_at ?? item.closed_at ?? item.created_at,
          ),
        ),
      ...openedPulls
        .filter(human)
        .map((item) => issueItem(item, 'pull_request_opened', item.created_at)),
      ...openedIssues.filter(human).map((item) => issueItem(item, 'issue_opened', item.created_at)),
      ...closedIssues
        .filter(human)
        .map((item) => issueItem(item, 'issue_closed', item.closed_at ?? item.created_at)),
      ...commitItems,
    ]
  }

  return {
    name: 'github',
    async collect(period, signal) {
      const perRepository = await Promise.all(
        options.repositories.map((repository) => forRepository(repository, period, signal)),
      )
      return perRepository.flat()
    },
  }
}
