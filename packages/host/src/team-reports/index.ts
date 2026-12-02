/**
 * Team activity reports, after OpenClaw's Team Reports plugin: daily, weekly and monthly windows
 * (UTC), activity from GitHub and Discord (or any source an app supplies), and a summary written
 * by a model call the app injects, all rendered as Markdown. Scheduling is the app's: it calls
 * `buildTeamReport` from its own scheduler. Requires the optional peer `loopzero-gateway` for the
 * redaction of failure reasons.
 */
export { TeamReportError } from './report-error.js'
export type { TeamReportErrorCode } from './report-error.js'
export {
  closedReportPeriod,
  describeReportPeriod,
  parseReportPeriodKind,
  reportPeriodContaining,
  rollingReportPeriod,
} from './period.js'
export type { ReportPeriod, ReportPeriodKind } from './period.js'
export { collectTeamActivity, defaultTeamReportFetch } from './activity.js'
export type {
  CollectedActivity,
  SourceOutcome,
  TeamActivityItem,
  TeamActivityKind,
  TeamActivitySource,
  TeamReportFetch,
} from './activity.js'
export { githubActivitySource } from './github.js'
export type {
  GitHubActivitySourceOptions,
  GitHubCommit,
  GitHubSearchIssue,
  GitHubSearchIssuesResponse,
  GitHubUser,
} from './github.js'
export { discordActivitySource } from './discord.js'
export type {
  DiscordActivitySourceOptions,
  DiscordMessage,
  DiscordReportChannel,
} from './discord.js'
export {
  buildTeamReport,
  escapeMarkdown,
  renderTeamReport,
  teamMembers,
  teamReportPrompt,
  templateSummary,
} from './report.js'
export { deliverTeamReport, teamActivitySources } from './report-delivery.js'
export type {
  DeliverTeamReportOptions,
  TeamActivitySourcesOptions,
  TeamReportDeliveryOutcome,
  TeamReportDeliveryResult,
  TeamReportTarget,
} from './report-delivery.js'
export type {
  BuildTeamReportOptions,
  TeamMemberActivity,
  TeamReport,
  TeamReportSummarizer,
  TeamReportSummaryRequest,
} from './report.js'
