import type { PlatformName } from 'loopzero-gateway'

import { DisplayConfigError } from './errors.js'

/**
 * How much of a turn's progress a chat platform shows, by one property: whether the platform can
 * edit a message it already sent. `high` and `medium` edit (personal and customer-facing), `low`
 * cannot, so every progress line stays in the chat for good, and `minimal` is a mailbox.
 */
export type DisplayTier = 'high' | 'medium' | 'low' | 'minimal'

/** Which tool calls get a progress line: every one, only a change of tool, or none. */
export type ToolProgress = 'all' | 'new' | 'off'

/** How a progress line reads: with the tool input preview and status detail, the verb alone, or not at all. */
export type LiveStatus = 'full' | 'verb' | 'off'

/** `subtext` prints reasoning as a Discord-style `-# ` subtext line; `plain` as an ordinary line. */
export type ReasoningStyle = 'subtext' | 'plain'

/** What a turn's progress shows on one platform, once every override is applied. */
export interface DisplaySettings {
  readonly tool_progress: ToolProgress
  readonly live_status: LiveStatus
  readonly show_reasoning: boolean
  readonly reasoning_style: ReasoningStyle
  /** Characters of a tool's input shown after its name; `0` shows none. */
  readonly tool_preview_length: number
}

/** Some of the display settings, laid over the defaults. */
export type DisplayOverrides = Partial<DisplaySettings>

/** The app's overrides: for every platform (`global`) and for one (`platforms`), the latter winning. */
export interface DisplayConfig {
  readonly global?: DisplayOverrides
  readonly platforms?: Readonly<Partial<Record<PlatformName, DisplayOverrides>>>
}

/** The settings each tier starts from. */
export const DISPLAY_TIER_DEFAULTS: Readonly<Record<DisplayTier, DisplaySettings>> = {
  high: {
    tool_progress: 'all',
    live_status: 'full',
    show_reasoning: false,
    reasoning_style: 'plain',
    tool_preview_length: 40,
  },
  medium: {
    tool_progress: 'new',
    live_status: 'verb',
    show_reasoning: false,
    reasoning_style: 'plain',
    tool_preview_length: 40,
  },
  low: {
    tool_progress: 'off',
    live_status: 'off',
    show_reasoning: false,
    reasoning_style: 'plain',
    tool_preview_length: 0,
  },
  minimal: {
    tool_progress: 'off',
    live_status: 'off',
    show_reasoning: false,
    reasoning_style: 'plain',
    tool_preview_length: 0,
  },
}

/**
 * The tier of each chat platform, by whether it edits a sent message. A platform missing here is
 * `minimal`, the most conservative tier.
 */
export const PLATFORM_DISPLAY_TIERS: Readonly<Record<string, DisplayTier>> = {
  discord: 'high',
  telegram: 'high',
  slack: 'medium',
  matrix: 'medium',
  mattermost: 'medium',
  teams: 'medium',
  google_chat: 'low',
  signal: 'low',
  imessage: 'low',
  raft: 'low',
  x: 'low',
  tlon_urbit: 'low',
  wechat: 'low',
  wecom: 'low',
  yuanbao: 'low',
  qq: 'low',
  zalo: 'low',
  whatsapp: 'low',
  line: 'low',
  email: 'minimal',
  sms: 'minimal',
}

/** Platform defaults that differ from their tier's. */
export const PLATFORM_DISPLAY_DEFAULTS: Readonly<Record<string, DisplayOverrides>> = {
  discord: { reasoning_style: 'subtext' },
  // A mobile inbox: tool progress stays quiet.
  telegram: { tool_progress: 'off' },
  // A Bolt post cannot be edited, so `new` or `all` would leave lines in the channel for good.
  slack: { tool_progress: 'off' },
}

/** The display tier of `platform`; a platform with no tier is `minimal`. */
export function tierOf(platform: string): DisplayTier {
  return PLATFORM_DISPLAY_TIERS[platform] ?? 'minimal'
}

/**
 * The display settings of `platform`. Each key is looked up in order: the platform's override, the
 * global override, the platform's default, then its tier's default.
 */
export function resolveDisplay(platform: string, config: DisplayConfig = {}): DisplaySettings {
  return {
    ...DISPLAY_TIER_DEFAULTS[tierOf(platform)],
    ...PLATFORM_DISPLAY_DEFAULTS[platform],
    ...config.global,
    ...config.platforms?.[platform as PlatformName],
  }
}

/** Where {@link readDisplayConfig} reads its variables. */
export interface DisplayEnvOptions {
  /** The prefix of every variable, such as `MYAPP_DISPLAY_`. */
  readonly prefix: string
}

type Env = Readonly<Record<string, string | undefined>>

const TOOL_PROGRESS_VALUES: readonly ToolProgress[] = ['all', 'new', 'off']
const LIVE_STATUS_VALUES: readonly LiveStatus[] = ['full', 'verb', 'off']

function oneOf<T extends string>(variable: string, raw: string, values: readonly T[]): T {
  const found = values.find((value) => value === raw)
  if (found === undefined) throw new DisplayConfigError(variable)
  return found
}

function onOff(variable: string, raw: string): boolean {
  if (raw === 'true' || raw === 'on') return true
  if (raw === 'false' || raw === 'off') return false
  throw new DisplayConfigError(variable)
}

/** The keys under `prefix`, read in a fixed order, so the first bad one is the one reported. */
function overrideFrom(env: Env, prefix: string): DisplayOverrides {
  const valueOf = (key: string): string | undefined => {
    const raw = env[`${prefix}${key}`]?.trim().toLowerCase()
    return raw === '' ? undefined : raw
  }
  const out: { -readonly [K in keyof DisplaySettings]?: DisplaySettings[K] } = {}
  const toolProgress = valueOf('TOOL_PROGRESS')
  if (toolProgress !== undefined) {
    out.tool_progress = oneOf(`${prefix}TOOL_PROGRESS`, toolProgress, TOOL_PROGRESS_VALUES)
  }
  const liveStatus = valueOf('LIVE_STATUS')
  if (liveStatus !== undefined) {
    out.live_status = oneOf(`${prefix}LIVE_STATUS`, liveStatus, LIVE_STATUS_VALUES)
  }
  const showReasoning = valueOf('SHOW_REASONING')
  if (showReasoning !== undefined)
    out.show_reasoning = onOff(`${prefix}SHOW_REASONING`, showReasoning)
  return out
}

/**
 * Display overrides from the environment: `<prefix><KEY>` for every platform and
 * `<prefix><PLATFORM>_<KEY>` for one, with KEY one of `TOOL_PROGRESS` (all|new|off), `LIVE_STATUS`
 * (full|verb|off) and `SHOW_REASONING` (true|on|false|off), read without regard to case. Only the
 * platforms of {@link PLATFORM_DISPLAY_TIERS} are read, so a variable naming a misspelled platform
 * changes nothing.
 *
 * @throws {@link DisplayConfigError} naming the variable whose value the setting does not take.
 */
export function readDisplayConfig(env: Env, options: DisplayEnvOptions): DisplayConfig {
  const platforms: Partial<Record<PlatformName, DisplayOverrides>> = {}
  for (const platform of Object.keys(PLATFORM_DISPLAY_TIERS)) {
    const overrides = overrideFrom(env, `${options.prefix}${platform.toUpperCase()}_`)
    if (Object.keys(overrides).length > 0) platforms[platform as PlatformName] = overrides
  }
  return { global: overrideFrom(env, options.prefix), platforms }
}
