import { DEFAULT_ACCOUNT, isAccountId } from '../channel-accounts/accounts.js'
import { HostError } from '../host-error.js'

import type { AllowlistScope } from './runtime-allowlist.js'

/** The one-line usage of `/allowlist`, which a `usage` refusal carries as its message. */
export const ALLOWLIST_USAGE =
  'Usage: /allowlist [list] [dm|group|all] [--channel <channel>] [--account <id>] [--resolve] | /allowlist add|remove [dm|group] [--channel <channel>] [--account <id>] [--config|--store] <senderId>'

/** Why an `/allowlist` command was refused; see {@link AllowlistCommandError}. */
export type AllowlistCommandErrorCode =
  | 'usage'
  | 'unknown_option'
  | 'scope_required'
  | 'unknown_channel'
  | 'channel_mismatch'
  | 'invalid_account'
  | 'target_conflict'
  | 'store_dm_only'

/**
 * Why an `/allowlist` command was refused: `usage` (the shape is wrong; the message is
 * {@link ALLOWLIST_USAGE}), `unknown_option` (an option this grammar does not take, named in the
 * message), `scope_required` (a change asked for both scopes), `unknown_channel` (a channel the
 * app does not have), `channel_mismatch` (an entry's prefix names another channel than
 * `--channel`), `invalid_account` (`--account` is no account id), `target_conflict` (`--config`
 * and `--store` together) or `store_dm_only` (`--store` on the `group` scope: a pairing admits
 * direct messages only). Every message is a sentence a chat can show as it is; none quotes a
 * sender id.
 */
export class AllowlistCommandError extends HostError {
  constructor(code: AllowlistCommandErrorCode, message: string) {
    super(code, message)
    this.name = 'AllowlistCommandError'
  }
}

/** What a listing shows: one scope, or both. */
export type AllowlistListScope = AllowlistScope | 'all'

/**
 * Where an add or a remove is written, as OpenClaw's `/allowlist` names them: `config`, the
 * allowlist an owner edits (`--config`); `store`, the pairing store, which admits direct messages
 * only (`--store`); `both`, when neither option is given, each place the app keeps for the scope.
 */
export type AllowlistTarget = 'both' | 'config' | 'store'

/** An `/allowlist` command, read by {@link parseAllowlistCommand}. Channel and account names are lower case. */
export type AllowlistCommand =
  | {
      readonly action: 'list'
      readonly scope: AllowlistListScope
      readonly channel?: string
      /** `--account`: the bot account of the channel whose list is shown. */
      readonly account?: string
      /** `--resolve`: show the name known for each entry beside it. */
      readonly resolve: boolean
    }
  | {
      readonly action: 'add' | 'remove'
      readonly scope: AllowlistScope
      readonly channel?: string
      /** `--account`: the bot account of the channel the entry admits its sender on. */
      readonly account?: string
      readonly target: AllowlistTarget
      /** The sender as typed: an id of the channel, or `<channel>:<id>`. */
      readonly entry: string
    }

const ACTIONS: ReadonlySet<string> = new Set(['list', 'add', 'remove'])
const SCOPES: ReadonlySet<string> = new Set(['dm', 'group', 'all'])

const usage = (): AllowlistCommandError => new AllowlistCommandError('usage', ALLOWLIST_USAGE)

const unknownOption = (option: string): AllowlistCommandError =>
  new AllowlistCommandError(
    'unknown_option',
    `/allowlist does not take ${option}; it takes a scope (dm, group or all), --channel, --account, --resolve, --config and --store.`,
  )

/** What follows the action and the scope word: the options it sets and the words of the entry. */
interface AllowlistRest {
  channel?: string
  account?: string
  scope?: string
  resolve: boolean
  config: boolean
  store: boolean
  readonly entry: string[]
}

/** The options that take a value, by the word that names them. */
const VALUED_OPTIONS: ReadonlySet<string> = new Set(['channel', 'account'])
/** The options that stand alone. */
const FLAGS: ReadonlySet<string> = new Set(['resolve', 'config', 'store'])

/** Read one `key=value` token into `rest`; `false` when the token is no option at all. */
function readKeyValue(token: string, rest: AllowlistRest): boolean {
  const equals = token.indexOf('=')
  if (equals <= 0) return false
  const key = token.slice(0, equals).toLowerCase()
  // An id may hold `=` (a base64 one does), so only a word before it makes an option.
  if (!/^[a-z_]+$/.test(key)) return false
  const value = token.slice(equals + 1).toLowerCase()
  if (VALUED_OPTIONS.has(key) && value !== '') rest[key as 'channel' | 'account'] = value
  else if (key === 'scope' && SCOPES.has(value)) rest.scope = value
  else if (VALUED_OPTIONS.has(key) || key === 'scope') throw usage()
  else throw unknownOption(`${key}=`)
  return true
}

/** The options and entry words of `tokens`, in any order. */
function readRest(tokens: readonly string[]): AllowlistRest {
  const rest: AllowlistRest = { entry: [], resolve: false, config: false, store: false }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    const lowered = token.toLowerCase()
    const option = lowered.startsWith('--') ? lowered.slice(2) : undefined
    if (option !== undefined && VALUED_OPTIONS.has(option)) {
      if (index + 1 >= tokens.length) throw usage()
      index += 1
      rest[option as 'channel' | 'account'] = (tokens[index] ?? '').toLowerCase()
    } else if (option !== undefined && FLAGS.has(option)) {
      rest[option as 'resolve' | 'config' | 'store'] = true
    } else if (lowered.startsWith('--')) {
      throw unknownOption(token)
    } else if (!readKeyValue(token, rest)) {
      rest.entry.push(token)
    }
  }
  return rest
}

/** `--account`'s value checked as an account id, or `undefined` when it was not given. */
function accountOption(account: string | undefined): { readonly account?: string } {
  if (account === undefined) return {}
  if (!isAccountId(account)) {
    throw new AllowlistCommandError(
      'invalid_account',
      `"${account}" is not an account id; an account is lowercase letters, digits and single underscores.`,
    )
  }
  return { account }
}

/** The target an add or a remove names; `--store` holds direct messages only. */
function targetOf(rest: AllowlistRest, scope: string): AllowlistTarget {
  if (rest.config && rest.store) {
    throw new AllowlistCommandError(
      'target_conflict',
      '/allowlist takes --config or --store, not both.',
    )
  }
  if (rest.store && scope === 'group') {
    throw new AllowlistCommandError(
      'store_dm_only',
      'The pairing store admits direct messages only; leave out --store to change a group entry.',
    )
  }
  if (rest.config) return 'config'
  return rest.store ? 'store' : 'both'
}

/**
 * Read the argument of `/allowlist` under OpenClaw's grammar:
 * `[list|add|remove] [dm|group|all] [--channel <name> | channel=<name>] [--account <id> |
 * account=<id>] [scope=<scope>] [--resolve] [--config|--store] <entry>`. A bare command lists the
 * `dm` scope, and an add or a remove without a scope changes `dm`, as OpenClaw does. Options may
 * come before or after the entry. `--resolve` belongs to a listing and `--config` or `--store` to
 * a change; any other `--option` or `key=value` is refused rather than ignored, so a command never
 * does less than it says. Throws {@link AllowlistCommandError}.
 */
export function parseAllowlistCommand(arg: string): AllowlistCommand {
  const tokens = arg.trim() === '' ? [] : arg.trim().split(/\s+/)
  const words = tokens.map((token) => token.toLowerCase())
  const action = ACTIONS.has(words[0] ?? '') ? (words.shift() ?? 'list') : 'list'
  const actionTaken = tokens.length - words.length
  const scopeWord = SCOPES.has(words[0] ?? '') ? words[0] : undefined
  const rest = readRest(tokens.slice(actionTaken + (scopeWord === undefined ? 0 : 1)))
  const scope = rest.scope ?? scopeWord ?? 'dm'
  const routed = {
    ...(rest.channel === undefined ? {} : { channel: rest.channel }),
    ...accountOption(rest.account),
  }
  if (action === 'list') {
    // A listing takes no entry: a stray word is more likely a mistyped command than a wish to list.
    if (rest.entry.length > 0) throw usage()
    if (rest.config) throw unknownOption('--config on a listing')
    if (rest.store) throw unknownOption('--store on a listing')
    return { action, scope: scope as AllowlistListScope, ...routed, resolve: rest.resolve }
  }
  if (rest.entry.length === 0) throw usage()
  if (rest.resolve) throw unknownOption('--resolve on a change')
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
    target: targetOf(rest, scope),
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

/**
 * The bot account an `/allowlist` command acts on, as OpenClaw picks it: `--account` when given,
 * else the account the command came in on when it acts on that same channel, else the default
 * account (`DEFAULT_ACCOUNT` of `loopzero-host/channel-accounts`).
 */
export function allowlistAccountOf(
  command: { readonly account?: string },
  target: { readonly channel: string },
  origin: { readonly channel: string; readonly account: string },
): string {
  if (command.account !== undefined) return command.account
  return target.channel === origin.channel ? origin.account : DEFAULT_ACCOUNT
}
