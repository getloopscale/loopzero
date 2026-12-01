import type { DiscordMessage, GitHubCommit, GitHubSearchIssuesResponse } from 'loopzero-host/team-reports'
import { describe, expect, it } from 'vitest'

import { readTeamReportSettings, teamReportJob, type TeamReportFetch, type TeamReportPorts } from '../src/scheduler/team-report.js'

const merged: GitHubSearchIssuesResponse = {
  total_count: 1,
  incomplete_results: false,
  items: [
    {
      number: 7,
      title: 'Fix login',
      html_url: 'https://github.com/a/b/pull/7',
      user: { login: 'ana', type: 'User' },
      created_at: '2026-11-09T10:00:00Z',
      closed_at: '2026-11-10T10:00:00Z',
      repository_url: 'https://api.github.com/repos/a/b',
      pull_request: { merged_at: '2026-11-10T10:00:00Z' },
    },
  ],
}
const noIssues: GitHubSearchIssuesResponse = { total_count: 0, incomplete_results: false, items: [] }
const noCommits: GitHubCommit[] = []
const messages: DiscordMessage[] = [
  { id: '2', content: 'shipped it', timestamp: '2026-11-10T11:00:00+00:00', author: { id: '9', username: 'bo' } },
]

const ENV = {
  LOOPCLAW_TEAM_REPORT: '0 8 * * * telegram:42',
  LOOPCLAW_TEAM_REPORT_GITHUB_REPO: 'a/b',
  LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL: '9',
  LOOPCLAW_TEAM_REPORT_DISCORD_TOKEN: 't',
}

function harness(summarize: TeamReportPorts['summarize'] = () => Promise.resolve('Ana fixed login (#7).')) {
  const urls: string[] = []
  const delivered: { target: unknown; text: string }[] = []
  const lines: string[] = []
  const fetcher: TeamReportFetch = (url) => {
    urls.push(url)
    const body = url.includes('discord.com') ? messages : url.includes('/commits?') ? noCommits : url.includes('is%3Amerged') ? merged : noIssues
    return Promise.resolve(Response.json(body))
  }
  const ports: TeamReportPorts = {
    summarize,
    deliver: (target, text) => {
      delivered.push({ target, text })
      return Promise.resolve({ ok: true })
    },
    write: (line) => lines.push(line),
    fetch: fetcher,
    now: () => new Date('2026-11-11T08:00:00Z'),
  }
  return { urls, delivered, lines, ports }
}

describe('team report', () => {
  it('is off when LOOPCLAW_TEAM_REPORT is unset', () => {
    expect(teamReportJob({}, ['telegram'], harness().ports)).toBeUndefined()
  })

  it('delivers the Markdown report with the model summary and starts no agent turn of its own', async () => {
    const { urls, delivered, ports } = harness()
    const job = teamReportJob(ENV, ['telegram'], ports)
    expect(job?.target).toEqual({ platform: 'telegram', channelId: '42' })
    expect(await job?.prompt()).toBeUndefined()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.target).toEqual({ platform: 'telegram', channelId: '42' })
    const text = delivered[0]!.text
    expect(text).toContain('Ana fixed login (#7).')
    expect(text).toContain('Fix login (ana)')
    expect(text).toContain('shipped it (bo)')
    expect(decodeURIComponent(urls.find((url) => url.includes('is%3Amerged'))!)).toContain('merged:2026-11-10T08:00:00Z..2026-11-11T07:59:59Z')
  })

  it('reports the last closed ISO week with LOOPCLAW_TEAM_REPORT_PERIOD=weekly', async () => {
    const { urls, delivered, ports } = harness()
    await teamReportJob({ ...ENV, LOOPCLAW_TEAM_REPORT_PERIOD: 'weekly' }, ['telegram'], ports)?.prompt()
    expect(delivered[0]?.text).toContain('weekly report for 2026-W45')
    expect(decodeURIComponent(urls[0]!)).toContain('2026-11-02T00:00:00Z..2026-11-08T23:59:59Z')
  })

  it('keeps the report with a template summary when the model fails, and logs why', async () => {
    const { delivered, lines, ports } = harness(() => Promise.reject(new Error('model unavailable')))
    await teamReportJob(ENV, ['telegram'], ports)?.prompt()
    expect(delivered[0]?.text).toContain('2 people were active')
    expect(lines.some((line) => line.includes('model unavailable'))).toBe(true)
  })

  it('refuses a missing repo and an unknown period', () => {
    expect(() => teamReportJob({ LOOPCLAW_TEAM_REPORT: '0 8 * * * telegram:42' }, ['telegram'], harness().ports)).toThrow(/GITHUB_REPO/)
    expect(() => readTeamReportSettings({ LOOPCLAW_TEAM_REPORT_GITHUB_REPO: 'a/b', LOOPCLAW_TEAM_REPORT_PERIOD: 'yearly' })).toThrow(/daily, weekly or monthly/)
    expect(readTeamReportSettings({ LOOPCLAW_TEAM_REPORT_GITHUB_REPO: 'a/b, c/d' }).repositories).toEqual(['a/b', 'c/d'])
  })
})
