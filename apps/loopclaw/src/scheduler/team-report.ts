// OC-142 and OC-150 — the scheduled team report: on `LOOPCLAW_TEAM_REPORT` ("<cron> <platform>:<channelId>")
// the scheduler builds the report with `loopzero-host/team-reports` (GitHub activity of the configured
// repositories and, if configured, the messages of a Discord channel), a fresh tool-less model writes
// its summary, and the Markdown report is delivered to the target chat.
import {
  buildTeamReport,
  closedReportPeriod,
  defaultTeamReportFetch,
  discordActivitySource,
  githubActivitySource,
  parseReportPeriodKind,
  type ReportPeriod,
  type ReportPeriodKind,
  rollingReportPeriod,
  type TeamActivitySource,
  type TeamReportFetch,
} from 'loopzero-host/team-reports'
import { redactSecrets } from 'loopzero-gateway'

import { readScheduleVariable } from './heartbeat.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import type { TransientSchedule } from './scheduler-wiring.js'

const VARIABLE = 'LOOPCLAW_TEAM_REPORT'
const REPO = /^[\w.-]+\/[\w.-]+$/
const SNOWFLAKE = /^\d{1,20}$/

export type { TeamReportFetch } from 'loopzero-host/team-reports'

export interface TeamReportSettings {
  readonly repositories: readonly string[]
  readonly githubToken?: string
  readonly discordChannel?: string
  readonly discordToken?: string
  /** `LOOPCLAW_TEAM_REPORT_PERIOD`: the last closed day, ISO week or month. Absent: the rolling `days`. */
  readonly period?: ReportPeriodKind
  readonly days: number
}

/** What a report run needs from the running instance. */
export interface TeamReportPorts {
  /** Writes the summary from the prompt: a fresh agent with no tool, since the data is untrusted. */
  readonly summarize: (prompt: string, signal?: AbortSignal) => Promise<string>
  /** Sends the report to the target chat; the scheduler's own delivery, which masks secrets. */
  readonly deliver: (
    target: { readonly platform: string; readonly channelId: string },
    text: string,
  ) => Promise<{ readonly ok: boolean; readonly error?: { readonly code: string } }>
  readonly write: (line: string) => void
  readonly fetch?: TeamReportFetch
  readonly now?: () => Date
}

export function readTeamReportSettings(env: Readonly<Record<string, string | undefined>>): TeamReportSettings {
  const get = (name: string): string | undefined => {
    const value = env[name]?.trim()
    return value === undefined || value === '' ? undefined : value
  }
  const repositories = (get('LOOPCLAW_TEAM_REPORT_GITHUB_REPO') ?? '')
    .split(',')
    .map((repo) => repo.trim())
    .filter((repo) => repo !== '')
  if (repositories.length === 0 || !repositories.every((repo) => REPO.test(repo))) {
    throw new LoopClawConfigError(
      'LOOPCLAW_TEAM_REPORT_GITHUB_REPO must be "owner/repo", or several separated by commas',
      { variable: 'LOOPCLAW_TEAM_REPORT_GITHUB_REPO' },
    )
  }
  const days = Number(get('LOOPCLAW_TEAM_REPORT_DAYS') ?? '1')
  if (!Number.isInteger(days) || days < 1 || days > 31) {
    throw new LoopClawConfigError(
      'LOOPCLAW_TEAM_REPORT_DAYS must be a whole number of days, 1 to 31',
      { variable: 'LOOPCLAW_TEAM_REPORT_DAYS' },
    )
  }
  const periodValue = get('LOOPCLAW_TEAM_REPORT_PERIOD')
  let period: ReportPeriodKind | undefined
  if (periodValue !== undefined) {
    const kind = periodValue.toLowerCase()
    if (kind !== 'daily' && kind !== 'weekly' && kind !== 'monthly') {
      throw new LoopClawConfigError('LOOPCLAW_TEAM_REPORT_PERIOD must be daily, weekly or monthly', {
        variable: 'LOOPCLAW_TEAM_REPORT_PERIOD',
      })
    }
    period = parseReportPeriodKind(kind)
  }
  const discordChannel = get('LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL')
  const discordToken = get('LOOPCLAW_TEAM_REPORT_DISCORD_TOKEN') ?? get('DISCORD_BOT_TOKEN')
  if (discordChannel !== undefined && !SNOWFLAKE.test(discordChannel)) {
    throw new LoopClawConfigError('LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL must be a Discord channel id (a number)', {
      variable: 'LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL',
    })
  }
  if (discordChannel !== undefined && discordToken === undefined) {
    throw new LoopClawConfigError(
      'LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL needs LOOPCLAW_TEAM_REPORT_DISCORD_TOKEN',
      { variable: 'LOOPCLAW_TEAM_REPORT_DISCORD_TOKEN' },
    )
  }
  const githubToken = get('LOOPCLAW_TEAM_REPORT_GITHUB_TOKEN') ?? get('GITHUB_TOKEN')
  return {
    repositories,
    days,
    ...(period === undefined ? {} : { period }),
    ...(githubToken === undefined ? {} : { githubToken }),
    ...(discordChannel === undefined ? {} : { discordChannel }),
    ...(discordToken === undefined ? {} : { discordToken }),
  }
}

function periodOf(settings: TeamReportSettings, now: Date): ReportPeriod {
  return settings.period === undefined ? rollingReportPeriod(settings.days, now) : closedReportPeriod(settings.period, now)
}

function sourcesOf(settings: TeamReportSettings, fetcher: TeamReportFetch): TeamActivitySource[] {
  return [
    githubActivitySource({
      repositories: settings.repositories,
      fetch: fetcher,
      userAgent: 'loopclaw',
      ...(settings.githubToken === undefined ? {} : { token: settings.githubToken }),
    }),
    ...(settings.discordChannel === undefined || settings.discordToken === undefined
      ? []
      : [discordActivitySource({ channels: [{ id: settings.discordChannel }], token: settings.discordToken, fetch: fetcher })]),
  ]
}

/**
 * One report: build it, deliver its Markdown. A report that cannot be built (every source failed)
 * is delivered as a one-line failure and written to the log; a delivery that fails is written too.
 */
export async function runTeamReport(
  settings: TeamReportSettings,
  target: { readonly platform: string; readonly channelId: string },
  ports: TeamReportPorts,
): Promise<void> {
  const period = periodOf(settings, (ports.now ?? (() => new Date()))())
  let text: string
  try {
    const report = await buildTeamReport({
      sources: sourcesOf(settings, ports.fetch ?? defaultTeamReportFetch),
      period,
      title: settings.repositories.join(', '),
      summarize: ({ prompt, signal }) => ports.summarize(prompt, signal),
    })
    for (const warning of report.warnings) ports.write(`team report ${period.key}: ${warning}`)
    text = report.markdown
  } catch (error) {
    const reason = redactSecrets(error instanceof Error ? error.message : String(error))
    ports.write(`team report ${period.key} failed: ${reason}`)
    text = `The team report for ${period.key} could not be built: ${reason}`
  }
  const delivered = await ports.deliver(target, text)
  if (!delivered.ok) {
    ports.write(`team report ${period.key} was not delivered to ${target.platform}:${target.channelId}: ${delivered.error?.code ?? 'unknown'}`)
  }
}

/**
 * The team report as a transient schedule, or `undefined` when `LOOPCLAW_TEAM_REPORT` is unset. Its
 * prompt builds and delivers the report itself and returns `undefined`, so the scheduler starts no
 * agent turn of its own.
 */
export function teamReportJob(
  env: Readonly<Record<string, string | undefined>>,
  configured: readonly string[],
  ports: TeamReportPorts,
): TransientSchedule | undefined {
  const schedule = readScheduleVariable(VARIABLE, env, configured)
  if (schedule === undefined) return undefined
  const settings = readTeamReportSettings(env)
  return {
    id: 'team-report',
    cron: schedule.cron,
    target: schedule.target,
    prompt: async () => {
      await runTeamReport(settings, schedule.target, ports)
      return undefined
    },
  }
}
