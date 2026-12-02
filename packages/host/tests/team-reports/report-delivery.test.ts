import { describe, expect, it } from 'vitest'

import {
  closedReportPeriod,
  deliverTeamReport,
  teamActivitySources,
  type DeliverTeamReportOptions,
  type TeamActivitySource,
  type TeamReportDeliveryResult,
  type TeamReportFetch,
  type TeamReportTarget,
} from '../../src/team-reports/index.js'

// Assembled at run time so a secret scanner does not read the fixture as a real GitHub token.
const GITHUB_TOKEN = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_')

const PERIOD = closedReportPeriod('daily', new Date('2026-11-11T08:00:00Z'))
const TARGET: TeamReportTarget = { platform: 'telegram', channelId: '42' }

const source = (name: string, collect: TeamActivitySource['collect']): TeamActivitySource => ({
  name,
  collect,
})

const merged = source('github', () =>
  Promise.resolve([
    {
      kind: 'pull_request_merged',
      actor: 'ana',
      title: 'Fix login',
      place: 'a/b',
      reference: '#7',
      at: '2026-11-10T10:00:00Z',
    },
  ]),
)

function harness(result: TeamReportDeliveryResult = { ok: true }) {
  const delivered: [TeamReportTarget, string][] = []
  const lines: string[] = []
  const base: Omit<DeliverTeamReportOptions, 'sources'> = {
    period: PERIOD,
    target: TARGET,
    deliver: (target, text) => {
      delivered.push([target, text])
      return Promise.resolve(result)
    },
    write: (line) => lines.push(line),
  }
  return { delivered, lines, base }
}

describe('deliverTeamReport', () => {
  it('delivers the Markdown report to the target', async () => {
    const { delivered, base } = harness()
    const outcome = await deliverTeamReport({ ...base, sources: [merged], title: 'a/b' })
    expect(outcome).toEqual({ built: true, delivered: true })
    expect(delivered).toHaveLength(1)
    expect(delivered[0]?.[0]).toEqual(TARGET)
    expect(delivered[0]?.[1]).toContain('Fix login (ana)')
  })

  it('writes each warning of the report, prefixed with the period', async () => {
    const { lines, base } = harness()
    const failing = source('discord', () => Promise.reject(new Error('discord is down')))
    await deliverTeamReport({ ...base, sources: [merged, failing] })
    expect(
      lines.some(
        (line) =>
          line.startsWith(`team report ${PERIOD.key}: `) && line.includes('discord is down'),
      ),
    ).toBe(true)
  })

  it('delivers a one-line failure, with the reason redacted, when no source can be read', async () => {
    const { delivered, lines, base } = harness()
    const failing = source('github', () =>
      Promise.reject(new Error(`401 for token ${GITHUB_TOKEN}`)),
    )
    const outcome = await deliverTeamReport({ ...base, sources: [failing] })
    expect(outcome).toEqual({ built: false, delivered: true })
    const text = delivered[0]?.[1] ?? ''
    expect(text).toMatch(new RegExp(`^The team report for ${PERIOD.key} could not be built: `))
    expect(text).not.toContain(GITHUB_TOKEN)
    expect(lines.some((line) => line.startsWith(`team report ${PERIOD.key} failed: `))).toBe(true)
  })

  it('writes a delivery that failed with its code', async () => {
    const { lines, base } = harness({ ok: false, error: { code: 'not_connected' } })
    const outcome = await deliverTeamReport({ ...base, sources: [merged] })
    expect(outcome).toEqual({ built: true, delivered: false })
    expect(lines).toContain(
      `team report ${PERIOD.key} was not delivered to telegram:42: not_connected`,
    )
  })
})

describe('teamActivitySources', () => {
  const noFetch: TeamReportFetch = () => Promise.reject(new Error('not called'))

  it('reads GitHub only when no Discord channel is given', () => {
    expect(
      teamActivitySources({ repositories: ['a/b'], fetch: noFetch }).map((s) => s.name),
    ).toEqual(['github'])
  })

  it('reads GitHub only when a Discord channel has no token', () => {
    const sources = teamActivitySources({
      repositories: ['a/b'],
      discordChannel: '9',
      fetch: noFetch,
    })
    expect(sources.map((s) => s.name)).toEqual(['github'])
  })

  it('adds the Discord channel when its token is given, sending the user agent to GitHub', async () => {
    const agents: (string | undefined)[] = []
    const fetcher: TeamReportFetch = (url, init) => {
      if (url.includes('api.github.com')) agents.push(init.headers['user-agent'])
      const listed = url.includes('discord.com') || url.includes('/commits?')
      return Promise.resolve(
        Response.json(listed ? [] : { total_count: 0, incomplete_results: false, items: [] }),
      )
    }
    const sources = teamActivitySources({
      repositories: ['a/b'],
      discordChannel: '9',
      discordToken: 't',
      userAgent: 'my-app',
      fetch: fetcher,
    })
    expect(sources.map((s) => s.name)).toEqual(['github', 'discord'])
    await sources[0]?.collect(PERIOD)
    expect(agents.length).toBeGreaterThan(0)
    expect(agents.every((agent) => agent === 'my-app')).toBe(true)
  })
})
