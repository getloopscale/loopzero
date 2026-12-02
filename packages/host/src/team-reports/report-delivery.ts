import { redactSecrets } from 'loopzero-gateway'

import type { TeamActivitySource, TeamReportFetch } from './activity.js'
import { discordActivitySource } from './discord.js'
import { githubActivitySource } from './github.js'
import type { ReportPeriod } from './period.js'
import { buildTeamReport, type TeamReportSummarizer } from './report.js'

/** Where a team report reads its activity from. */
export interface TeamActivitySourcesOptions {
  /** `owner/repo` names read on GitHub. At least one. */
  readonly repositories: readonly string[]
  readonly githubToken?: string
  /** A Discord channel whose messages count as activity; read only when `discordToken` is set too. */
  readonly discordChannel?: string
  readonly discordToken?: string
  readonly fetch?: TeamReportFetch
  /** The `User-Agent` of the GitHub requests. Default: the GitHub source's own. */
  readonly userAgent?: string
}

/**
 * The GitHub source of `repositories` and, when both a channel and a token are given, the Discord
 * source of that channel: the sources a scheduled team report reads.
 */
export function teamActivitySources(options: TeamActivitySourcesOptions): TeamActivitySource[] {
  const { discordChannel, discordToken } = options
  return [
    githubActivitySource({
      repositories: options.repositories,
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
      ...(options.githubToken === undefined ? {} : { token: options.githubToken }),
    }),
    ...(discordChannel === undefined || discordToken === undefined
      ? []
      : [
          discordActivitySource({
            channels: [{ id: discordChannel }],
            token: discordToken,
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          }),
        ]),
  ]
}

/** A chat the report is sent to. */
export interface TeamReportTarget {
  readonly platform: string
  readonly channelId: string
}

/** What a delivery attempt reports; the shape of a scheduler's deliver port. */
export interface TeamReportDeliveryResult {
  readonly ok: boolean
  readonly error?: { readonly code: string }
}

export interface DeliverTeamReportOptions {
  readonly sources: readonly TeamActivitySource[]
  readonly period: ReportPeriod
  /** The report's heading. */
  readonly title?: string
  /** The model call that writes the summary. Absent: the fixed-template summary. */
  readonly summarize?: TeamReportSummarizer
  readonly target: TeamReportTarget
  /** Sends the text to the target; the host's own delivery, which should mask secrets. */
  readonly deliver: (target: TeamReportTarget, text: string) => Promise<TeamReportDeliveryResult>
  /** Where warnings and failures are written, one line each, prefixed `team report <period>`. */
  readonly write: (line: string) => void
  readonly signal?: AbortSignal
}

/** How one scheduled report ended. */
export interface TeamReportDeliveryOutcome {
  /** `false` when the report could not be built and a one-line failure was sent in its place. */
  readonly built: boolean
  readonly delivered: boolean
}

/**
 * One scheduled report: build it and deliver its Markdown. Each warning of the report is written.
 * A report that cannot be built (every source failed, say) is written to the log and delivered as a
 * one-line failure with the reason redacted, so the chat learns that the report is missing and
 * why; a delivery that fails is written with its code. Rejects only when `deliver` or `write` does.
 */
export async function deliverTeamReport(
  options: DeliverTeamReportOptions,
): Promise<TeamReportDeliveryOutcome> {
  const { period, target, write } = options
  let text: string
  let built: boolean
  try {
    const report = await buildTeamReport({
      sources: options.sources,
      period,
      ...(options.title === undefined ? {} : { title: options.title }),
      ...(options.summarize === undefined ? {} : { summarize: options.summarize }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    })
    for (const warning of report.warnings) write(`team report ${period.key}: ${warning}`)
    text = report.markdown
    built = true
  } catch (error) {
    const reason = redactSecrets(error instanceof Error ? error.message : String(error))
    write(`team report ${period.key} failed: ${reason}`)
    text = `The team report for ${period.key} could not be built: ${reason}`
    built = false
  }
  const delivered = await options.deliver(target, text)
  if (!delivered.ok) {
    write(
      `team report ${period.key} was not delivered to ${target.platform}:${target.channelId}: ${delivered.error?.code ?? 'unknown'}`,
    )
  }
  return { built, delivered: delivered.ok }
}
