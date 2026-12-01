import { describe, expect, it } from 'vitest'

import {
  closedReportPeriod,
  discordActivitySource,
  githubActivitySource,
  TeamReportError,
  type DiscordMessage,
  type GitHubCommit,
  type GitHubSearchIssuesResponse,
  type TeamReportFetch,
} from '../../src/team-reports/index.js'

const PERIOD = closedReportPeriod('daily', new Date('2026-12-01T08:00:00Z'))

/** A recorded-shape answer for each URL a test expects; any other URL fails the test. */
function recorded(
  answers: (url: string) => unknown,
  seen: { url: string; headers: Record<string, string> }[] = [],
): TeamReportFetch {
  return (url, init) => {
    seen.push({ url, headers: init.headers })
    const body = answers(url)
    if (body instanceof Response) return Promise.resolve(body)
    return Promise.resolve(Response.json(body))
  }
}

const merged: GitHubSearchIssuesResponse = {
  total_count: 2,
  incomplete_results: false,
  items: [
    {
      number: 12,
      title: 'Fix login redirect',
      html_url: 'https://github.com/acme/app/pull/12',
      user: { login: 'ana', type: 'User' },
      created_at: '2026-11-28T09:00:00Z',
      closed_at: '2026-11-30T15:00:00Z',
      repository_url: 'https://api.github.com/repos/acme/app',
      pull_request: {
        merged_at: '2026-11-30T15:00:00Z',
        html_url: 'https://github.com/acme/app/pull/12',
      },
    },
    {
      number: 13,
      title: 'Bump deps',
      html_url: 'https://github.com/acme/app/pull/13',
      user: { login: 'renovate[bot]', type: 'Bot' },
      created_at: '2026-11-30T01:00:00Z',
      closed_at: '2026-11-30T02:00:00Z',
      repository_url: 'https://api.github.com/repos/acme/app',
      pull_request: { merged_at: '2026-11-30T02:00:00Z' },
    },
  ],
}
const none: GitHubSearchIssuesResponse = { total_count: 0, incomplete_results: false, items: [] }
const commits: GitHubCommit[] = [
  {
    sha: 'abcdef1234567890',
    html_url: 'https://github.com/acme/app/commit/abcdef1',
    commit: {
      message: 'Fix login redirect\n\nLong body',
      author: { name: 'Ana', date: '2026-11-30T14:00:00Z' },
    },
    author: { login: 'ana', type: 'User' },
  },
]

describe('githubActivitySource', () => {
  it('reads merged pull requests and commits of the period, leaving bots out', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const source = githubActivitySource({
      repositories: ['acme/app'],
      token: 'gh-token',
      fetch: recorded((url): unknown => {
        const search = url.includes('is%3Amerged') ? merged : none
        return url.includes('/commits?') ? commits : search
      }, seen),
    })
    const items = await source.collect(PERIOD)
    expect(items).toEqual([
      {
        kind: 'pull_request_merged',
        actor: 'ana',
        title: 'Fix login redirect',
        place: 'acme/app',
        reference: '#12',
        url: 'https://github.com/acme/app/pull/12',
        at: '2026-11-30T15:00:00Z',
      },
      {
        kind: 'commit',
        actor: 'ana',
        title: 'Fix login redirect',
        place: 'acme/app',
        reference: 'abcdef1',
        url: 'https://github.com/acme/app/commit/abcdef1',
        at: '2026-11-30T14:00:00Z',
      },
    ])
    const mergedQuery = decodeURIComponent(
      seen.find((entry) => entry.url.includes('is%3Amerged'))!.url,
    )
    expect(mergedQuery).toContain(
      'repo:acme/app is:pr is:merged merged:2026-11-30T00:00:00Z..2026-11-30T23:59:59Z',
    )
    expect(seen[0]?.headers.authorization).toBe('Bearer gh-token')
    expect(seen.find((entry) => entry.url.includes('/commits?'))?.url).toContain(
      'since=2026-11-30T00%3A00%3A00.000Z',
    )
  })

  it('follows search pages until the total is read', async () => {
    const page = (count: number): GitHubSearchIssuesResponse => ({
      total_count: 130,
      incomplete_results: false,
      items: Array.from({ length: count }, (_, index) => ({ ...merged.items[0]!, number: index })),
    })
    const pages: string[] = []
    const source = githubActivitySource({
      repositories: ['acme/app'],
      includeCommits: false,
      fetch: recorded((url): unknown => {
        if (!url.includes('is%3Amerged')) return none
        pages.push(url)
        return url.endsWith('page=1') ? page(100) : page(30)
      }),
    })
    expect((await source.collect(PERIOD)).length).toBe(130)
    expect(pages).toHaveLength(2)
  })

  it('throws a typed error carrying the status GitHub answered', async () => {
    const source = githubActivitySource({
      repositories: ['acme/app'],
      fetch: recorded(() => new Response('{"message":"Bad credentials"}', { status: 401 })),
    })
    const error = await source.collect(PERIOD).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TeamReportError)
    expect(error).toMatchObject({ code: 'source_failed', status: 401 })
  })

  it('refuses a repository that is not owner/repo', () => {
    expect(() => githubActivitySource({ repositories: ['acme'] })).toThrow(/owner\/repo/)
  })
})

describe('discordActivitySource', () => {
  const message = (
    id: string,
    timestamp: string,
    content: string,
    bot = false,
  ): DiscordMessage => ({
    id,
    content,
    timestamp,
    author: {
      id: `u${id}`,
      username: `user${id}`,
      global_name: id === '3' ? 'Bo' : null,
      ...(bot ? { bot: true } : {}),
    },
  })

  it('reads the messages people wrote in the period, starting before the period end', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const source = discordActivitySource({
      channels: [{ id: '42', name: 'eng' }],
      token: 'bot-token',
      fetch: recorded(
        () => [
          message('3', '2026-11-30T20:00:00+00:00', 'shipped the   fix'),
          message('2', '2026-11-30T19:00:00+00:00', 'build green', true),
          message('1', '2026-11-29T23:00:00+00:00', 'yesterday'),
        ],
        seen,
      ),
    })
    expect(await source.collect(PERIOD)).toEqual([
      {
        kind: 'message',
        actor: 'Bo',
        title: 'shipped the fix',
        place: '#eng',
        at: '2026-11-30T20:00:00.000Z',
      },
    ])
    expect(seen).toHaveLength(1)
    expect(seen[0]?.headers.authorization).toBe('Bot bot-token')
    // The first snowflake of 2026-12-01T00:00:00Z.
    expect(seen[0]?.url).toContain(
      `before=${((BigInt(Date.parse('2026-12-01T00:00:00Z')) - 1_420_070_400_000n) << 22n).toString()}`,
    )
  })

  it('throws a typed error carrying the status Discord answered', async () => {
    const source = discordActivitySource({
      channels: [{ id: '42' }],
      token: 'bot-token',
      fetch: recorded(() => new Response('{}', { status: 403 })),
    })
    await expect(source.collect(PERIOD)).rejects.toMatchObject({
      code: 'source_failed',
      status: 403,
    })
  })
})
