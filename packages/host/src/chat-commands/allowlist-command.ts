import { HostError } from '../host-error.js'

import type { AllowlistScope } from './runtime-allowlist.js'

/** The one-line usage of `/allowlist`, which a `usage` refusal carries as its message. */
export const ALLOWLIST_USAGE =
  'Usage: /allowlist [list] [dm|group|all] [--channel <channel>] | /allowlist add|remove [dm|group] [--channel <channel>] <senderId>'

/**
 * Why an `/allowlist` command was refused: `usage` (the shape is wrong; the message is
 * {@link ALLOWLIST_USAGE}), `unknown_option` (an option this grammar does not take, named in the
 * message), `scope_required` (a change asked for both scopes), `unknown_channel` (a channel the
 * app does not have) or `channel_mismatch` (an entry's prefix names another channel than
 * `--channel`). Every message is a sentence a chat can show as it is; none quotes a sender id.
 */
export class AllowlistCommandError extends HostError {
  constructor(
    code: 'usage' | 'unknown_option' | 'scope_required' | 'unknown_channel' | 'channel_mismatch',
    message: string,
  ) {
    super(code, message)
    this.name = 'AllowlistCommandError'
  }
}

/** What a listing shows: one scope, or both. */
export type AllowlistListScope = AllowlistScope | 'all'

/** An `/allowlist` command, read by {@link parseAllowlistCommand}. Channel names are lower case. */
export type AllowlistCommand =
  | { readonly action: 'list'; readonly scope: AllowlistListScope; readonly channel?: string }
  | {
      readonly action: 'add' | 'remove'
      readonly scope: AllowlistScope
      readonly channel?: string
      /** The sender as typed: an id of the channel, or `<channel>:<id>`. */
      readonly entry: string
    }

const ACTIONS: ReadonlySet<string> = new Set(['list', 'add', 'remove'])
const SCOPES: ReadonlySet<string> = new Set(['dm', 'group', 'all'])

const usage = (): AllowlistCommandError => new AllowlistCommandError('usage', ALLOWLIST_USAGE)

const unknownOption = (option: string): AllowlistCommandError =>
  new AllowlistCommandError(
    'unknown_option',
    `/allowlist does not take ${option}; it takes a scope (dm, group or all) and --channel.`,
  )

/** What follows the action and the scope word: the options it sets and the words of the entry. */
interface AllowlistRest {
  channel?: string
  scope?: string
  readonly entry: string[]
}

/** Read one `key=value` token into `rest`; `false` when the token is no option at all. */
function readKeyValue(token: string, rest: AllowlistRest): boolean {
  const equals = token.indexOf('=')
  if (equals <= 0) return false
  const key = token.slice(0, equals).toLowerCase()
  // An id may hold `=` (a base64 one does), so only a word before it makes an option.
  if (!/^[a-z_]+$/.test(key)) return false
  const value = token.slice(equals + 1).toLowerCase()
  if (key === 'channel' && value !== '') rest.channel = value
  else if (key === 'scope' && SCOPES.has(value)) rest.scope = value
  else if (key === 'channel' || key === 'scope') throw usage()
  else throw unknownOption(`${key}=`)
  return true
}

/** The options and entry words of `tokens`, in any order. */
function readRest(tokens: readonly string[]): AllowlistRest {
  const rest: AllowlistRest = { entry: [] }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    const lowered = token.toLowerCase()
    if (lowered === '--channel') {
      if (index + 1 >= tokens.length) throw usage()
      index += 1
      rest.channel = (tokens[index] ?? '').toLowerCase()
    } else if (lowered.startsWith('--')) {
      throw unknownOption(token)
    } else if (!readKeyValue(token, rest)) {
      rest.entry.push(token)
    }
  }
  return rest
}

/**
 * Read the argument of `/allowlist` under OpenClaw's grammar:
 * `[list|add|remove] [dm|group|all] [--channel <name> | channel=<name>] [scope=<scope>] <entry>`.
 * A bare command lists the `dm` scope, and an add or a remove without a scope changes `dm`, as
 * OpenClaw does. Options may come before or after the entry. Any other `--option` or `key=value`
 * (such as OpenClaw's `--account`, `--resolve`, `--config` or `--store`) is refused rather than
 * ignored, so a command never does less than it says. Throws {@link AllowlistCommandError}.
 */
export function parseAllowlistCommand(arg: string): AllowlistCommand {
  const tokens = arg.trim() === '' ? [] : arg.trim().split(/\s+/)
  const words = tokens.map((token) => token.toLowerCase())
  const action = ACTIONS.has(words[0] ?? '') ? (words.shift() ?? 'list') : 'list'
  const actionTaken = tokens.length - words.length
  const scopeWord = SCOPES.has(words[0] ?? '') ? words[0] : undefined
  const rest = readRest(tokens.slice(actionTaken + (scopeWord === undefined ? 0 : 1)))
  const scope = rest.scope ?? scopeWord ?? 'dm'
  const routed = rest.channel === undefined ? {} : { channel: rest.channel }
  if (action === 'list') {
    // A listing takes no entry: a stray word is more likely a mistyped command than a wish to list.
    if (rest.entry.length > 0) throw usage()
    return { action, scope: scope as AllowlistListScope, ...routed }
  }
  if (rest.entry.length === 0) throw usage()
  if (scope === 'all') {
    throw new AllowlistCommandError(
      'scope_required',
      '/allowlist add and remove take the scope dm or group.',
    )
  }
  return {
    action: action as 'add' | 'remove',
    scope: scope as AllowlistScope,
    ...routed,
    entry: rest.entry.join(' '),
  }
}

/** The sender an `/allowlist` entry names: a channel (a chat platform) and an id on it. */
export interface AllowlistSender {
  readonly channel: string
  readonly senderId: string
}

export interface AllowlistSenderOptions {
  /** The channel the command was sent in, which an entry without one belongs to. */
  readonly currentChannel: string
  /** Every channel name the app knows, lower case; a prefix or `--channel` must be one. */
  readonly channels: readonly string[]
}

/**
 * The sender an add or a remove names. The channel is the one `--channel` names, else the one the
 * entry's `<channel>:` prefix names, else the channel the command was sent in, as OpenClaw assumes
 * the current channel. A prefix is read only when it is a known channel, so an id with colons of
 * its own (a Matrix `@me:example.org`) stays whole. Whether the channel authenticates the sender is
 * the app's rule and is not decided here. Throws {@link AllowlistCommandError}.
 */
export function allowlistSenderOf(
  command: { readonly entry: string; readonly channel?: string },
  options: AllowlistSenderOptions,
): AllowlistSender {
  const known = (name: string): boolean => options.channels.includes(name)
  if (command.channel !== undefined && !known(command.channel)) {
    throw new AllowlistCommandError(
      'unknown_channel',
      `"${command.channel}" is not a channel here; use one of ${options.channels.join(', ')}.`,
    )
  }
  const entry = command.entry.trim()
  const colon = entry.indexOf(':')
  const prefix = colon > 0 ? entry.slice(0, colon).toLowerCase() : undefined
  if (prefix !== undefined && known(prefix)) {
    if (command.channel !== undefined && command.channel !== prefix) {
      throw new AllowlistCommandError(
        'channel_mismatch',
        `The entry names ${prefix} but --channel names ${command.channel}; give one of them.`,
      )
    }
    const senderId = entry.slice(colon + 1).trim()
    if (senderId === '') throw new AllowlistCommandError('usage', ALLOWLIST_USAGE)
    return { channel: prefix, senderId }
  }
  return { channel: command.channel ?? options.currentChannel, senderId: entry }
}
