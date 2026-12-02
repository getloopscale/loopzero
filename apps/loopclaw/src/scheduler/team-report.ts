// OC-142 and OC-150 — the scheduled team report: on `LOOPCLAW_TEAM_REPORT` ("<cron> <platform>:<channelId>")
// the scheduler builds the report with `loopzero-host/team-reports` (GitHub activity of the configured
// repositories and, if configured, the messages of a Discord channel), a fresh tool-less model writes
// its summary, and the Markdown report is delivered to the target chat.
import {
  closedReportPeriod,
  deliverTeamReport,
  parseReportPeriodKind,
  type ReportPeriod,
  type ReportPeriodKind,
  rollingReportPeriod,
  teamActivitySources,
  type TeamReportFetch,
} from 'loopzero-host/team-reports'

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

/**
 * One report through the framework's `deliverTeamReport`: built from the configured repositories
 * and Discord channel, summarized by `ports.summarize`, delivered to `target`, failures written.
 */
export async function runTeamReport(
  settings: TeamReportSettings,
  target: { readonly platform: string; readonly channelId: string },
  ports: TeamReportPorts,
): Promise<void> {
  await deliverTeamReport({
    sources: teamActivitySources({
      repositories: settings.repositories,
      userAgent: 'loopclaw',
      ...(ports.fetch === undefined ? {} : { fetch: ports.fetch }),
      ...(settings.githubToken === undefined ? {} : { githubToken: settings.githubToken }),
      ...(settings.discordChannel === undefined ? {} : { discordChannel: settings.discordChannel }),
      ...(settings.discordToken === undefined ? {} : { discordToken: settings.discordToken }),
    }),
    period: periodOf(settings, (ports.now ?? (() => new Date()))()),
    title: settings.repositories.join(', '),
    summarize: ({ prompt, signal }) => ports.summarize(prompt, signal),
    target,
    deliver: ports.deliver,
    write: ports.write,
  })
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
