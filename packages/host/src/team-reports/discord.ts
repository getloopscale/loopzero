import { withoutTrailingSlashes } from '../url-text.js'

import {
  defaultTeamReportFetch,
  type TeamActivityItem,
  type TeamActivitySource,
  type TeamReportFetch,
} from './activity.js'
import type { ReportPeriod } from './period.js'
import { TeamReportError } from './report-error.js'

/** One message of `GET /channels/{id}/messages` (the fields read here). */
export interface DiscordMessage {
  readonly id: string
  readonly content: string
  /** ISO 8601. */
  readonly timestamp: string
  readonly author: {
    readonly id: string
    readonly username: string
    readonly global_name?: string | null
    readonly bot?: boolean
  }
}

/** One channel a report reads. */
export interface DiscordReportChannel {
  readonly id: string
  /** How the report names it; default its id. */
  readonly name?: string
}

export interface DiscordActivitySourceOptions {
  readonly channels: readonly DiscordReportChannel[]
  /** A bot token that can read the channels' history. */
  readonly token: string
  /** Default: `https://discord.com/api/v10`. */
  readonly apiBaseUrl?: string
  /** The most messages read per channel. Default: 1000. */
  readonly maxMessagesPerChannel?: number
  /** The longest message text kept, in characters. Default: 280. */
  readonly excerptChars?: number
  readonly fetch?: TeamReportFetch
}

const DISCORD_EPOCH_MS = 1_420_070_400_000n
const PAGE = 100
const SNOWFLAKE = /^\d{1,20}$/

/** The smallest snowflake of a moment: every message before it has a smaller id. */
const snowflakeAt = (date: Date): string =>
  ((BigInt(date.getTime()) - DISCORD_EPOCH_MS) << 22n).toString()

/**
 * The messages people (not bots) wrote in each channel during the period, newest pages first,
 * through `GET /channels/{id}/messages?before=`. A non-2xx answer throws `TeamReportError`
 * `source_failed` with its status.
 */
export function discordActivitySource(options: DiscordActivitySourceOptions): TeamActivitySource {
  if (options.channels.length === 0) {
    throw new TeamReportError('invalid_options', 'discordActivitySource needs at least one channel')
  }
  for (const channel of options.channels) {
    if (!SNOWFLAKE.test(channel.id)) {
      throw new TeamReportError(
        'invalid_options',
        `a Discord channel id is a number, got ${JSON.stringify(channel.id)}`,
      )
    }
  }
  if (options.token.trim() === '')
    throw new TeamReportError('invalid_options', 'discordActivitySource needs a bot token')
  const base = withoutTrailingSlashes(options.apiBaseUrl ?? 'https://discord.com/api/v10')
  const fetcher = options.fetch ?? defaultTeamReportFetch
  const maxMessages = options.maxMessagesPerChannel ?? 1000
  const excerptChars = options.excerptChars ?? 280
  const headers = {
    authorization: `Bot ${options.token}`,
    'user-agent': 'loopzero-host (team-reports)',
  }

  async function forChannel(
    channel: DiscordReportChannel,
    period: ReportPeriod,
    signal?: AbortSignal,
  ): Promise<TeamActivityItem[]> {
    const place = `#${channel.name ?? channel.id}`
    const items: TeamActivityItem[] = []
    let before = snowflakeAt(period.end)
    for (let read = 0; read < maxMessages; read += PAGE) {
      const response = await fetcher(
        `${base}/channels/${channel.id}/messages?limit=${String(PAGE)}&before=${before}`,
        {
          headers,
          ...(signal === undefined ? {} : { signal }),
        },
      )
      if (!response.ok) {
        throw new TeamReportError(
          'source_failed',
          `Discord answered ${String(response.status)} to the messages of channel ${channel.id}`,
          {
            status: response.status,
          },
        )
      }
      const page = (await response.json()) as unknown
      if (!Array.isArray(page)) {
        throw new TeamReportError(
          'source_failed',
          `Discord: the messages of channel ${channel.id} are not an array`,
        )
      }
      const messages = page as DiscordMessage[]
      let reachedStart = false
      for (const message of messages) {
        const at = Date.parse(message.timestamp)
        if (at < period.start.getTime()) {
          reachedStart = true
          continue
        }
        if (message.author.bot === true || message.content.trim() === '') continue
        const text = message.content.trim().replace(/\s+/g, ' ')
        items.push({
          kind: 'message',
          actor: message.author.global_name ?? message.author.username,
          title: text.length > excerptChars ? `${text.slice(0, excerptChars - 1)}…` : text,
          place,
          at: new Date(at).toISOString(),
        })
      }
      if (reachedStart || messages.length < PAGE) break
      before = messages[messages.length - 1].id
    }
    return items
  }

  return {
    name: 'discord',
    async collect(period, signal) {
      const perChannel = await Promise.all(
        options.channels.map((channel) => forChannel(channel, period, signal)),
      )
      return perChannel.flat()
    },
  }
}
