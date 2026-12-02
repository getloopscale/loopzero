import { configFromEnv } from 'loopzero-gateway'
import type { ChannelDescriptor, EnvConfig, EnvOptions } from 'loopzero-gateway'

import { ACCOUNT_SEPARATOR, DEFAULT_ACCOUNT, accountEnv, labelledAccounts } from './accounts.js'
import { ChannelAccountsError } from './errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** The settings one account of a platform is built from, by config key: the trimmed text of each variable that is set. */
export type EnvChannelSettings = Readonly<Record<string, string>>

/**
 * One account of a platform read by a custom reader (`EnvChannelSpec.readAccount`): its settings
 * and the values the output mask must hide, or the variables it lacks.
 */
export type EnvChannelReading =
  | { readonly settings: EnvChannelSettings; readonly secrets: readonly string[] }
  | { readonly missing: readonly string[] }

/**
 * How an app reads one platform's gateway descriptor from its environment. The descriptor names
 * the fields, which are secret and which are required; the spec says which of them the app reads,
 * and where the app's own variable names differ from the descriptor's.
 */
export interface EnvChannelSpec {
  readonly descriptor: ChannelDescriptor
  /** The descriptor's config keys the app reads, in the order their variables are reported missing. */
  readonly keys: readonly string[]
  /** Keys the descriptor leaves optional that the app requires: the platform runs only when all are set. */
  readonly require?: readonly string[]
  /** Variable names the app spells differently from the descriptor's `env`, by key and without the prefix. */
  readonly rename?: Readonly<Record<string, string>>
  /**
   * Full name of a flag variable that switches the platform on: any non-blank value does. Without
   * it the platform is skipped, missing that variable alone, and the flag is what
   * `requiredEnvChannelVariables` reports.
   */
  readonly enabledBy?: string
  /**
   * Which values read go to `secrets` for the output mask: every required value (`'all'`, the
   * default, secret or not), the descriptor's secret fields only (`'secret'`), or none (`'none'`).
   */
  readonly mask?: 'all' | 'secret' | 'none'
  /**
   * Full names of further variables that belong to the platform (a backend switch, a session
   * directory): a labelled set of one of them (`<VARIABLE>__<ACCOUNT>`) is one more account too.
   */
  readonly extraVariables?: readonly string[]
  /** The platform runs one account: a labelled set of its variables is refused. */
  readonly singleAccount?: boolean
  /** How refusals name the platform (`e-mail`). Default: its key in the spec table. */
  readonly label?: string
  /**
   * Reads one account in place of the descriptor, when it returns a reading (a backend with other
   * settings, chosen by a variable). `env` is that account's view of the environment. Returning
   * `undefined` reads the descriptor as usual. An error it throws reaches the caller unchanged.
   */
  readonly readAccount?: (env: Env, account: string) => EnvChannelReading | undefined
  /**
   * Checks settings read from the descriptor before the platform is configured: returns the
   * variables (full names, in the account's unlabelled spelling) whose absence skips it, or
   * `undefined` to accept it. To refuse the start, it throws; the error reaches the caller unchanged.
   */
  readonly checkSettings?: (
    settings: EnvChannelSettings,
    account: string,
  ) => readonly string[] | undefined
}

/** One configured account of a platform. `account` is absent for the platform's unlabelled variables, its default account. */
export interface EnvChannel<P extends string = string> {
  readonly platform: P
  readonly account?: string
  readonly settings: EnvChannelSettings
}

/** A platform left out, and the variables it lacks. Never carries a value. */
export interface SkippedEnvChannel<P extends string = string> {
  readonly platform: P
  readonly missing: readonly string[]
}

/** What `resolveEnvChannels` read. */
export interface EnvChannels<P extends string = string> {
  readonly configured: readonly EnvChannel<P>[]
  readonly skipped: readonly SkippedEnvChannel<P>[]
  /** Every value a configured account read that the output mask must hide. Never logged. */
  readonly secrets: readonly string[]
}

/** Options of `resolveEnvChannels`. */
export interface EnvChannelsOptions {
  /** Put before every descriptor `env` name and every `rename` entry: `APP_` reads `TELEGRAM_TOKEN` as `APP_TELEGRAM_TOKEN`. */
  readonly prefix: string
}

/** The environment variable of one key, prefix included; undefined for a key the descriptor has no variable for. */
function variableOfKey(spec: EnvChannelSpec, key: string, prefix: string): string | undefined {
  const renamed = spec.rename?.[key]
  if (renamed !== undefined) return prefix + renamed
  const env = spec.descriptor.config.find((field) => field.key === key)?.env
  return env === undefined ? undefined : prefix + env
}

/** The descriptor narrowed to the keys the app reads: the gateway reads every field, and the app sets only these. */
function narrowedDescriptor(spec: EnvChannelSpec): ChannelDescriptor {
  return {
    ...spec.descriptor,
    config: spec.descriptor.config.filter((field) => spec.keys.includes(field.key)),
  }
}

/** The keys that must be set for the platform to run: the descriptor's required ones and the spec's own. */
function requiredKeysOf(spec: EnvChannelSpec): string[] {
  return narrowedDescriptor(spec)
    .config.filter((field) => field.required || (spec.require?.includes(field.key) ?? false))
    .map((field) => field.key)
}

/**
 * The variables that must be set for the platform to run, prefix included: its flag when it has
 * `enabledBy`, otherwise the variables of its required keys, in `keys` order.
 */
export function requiredEnvChannelVariables(spec: EnvChannelSpec, prefix: string): string[] {
  if (spec.enabledBy !== undefined) return [spec.enabledBy]
  return requiredKeysOf(spec).flatMap((key) => variableOfKey(spec, key, prefix) ?? [])
}

/**
 * Every variable one platform reads, prefix included: the variables of its keys, its flag and its
 * extra variables. A labelled set of any of them (`<VARIABLE>__<ACCOUNT>`) is one more account.
 */
export function envChannelVariables(spec: EnvChannelSpec, prefix: string): string[] {
  const variables = spec.keys.flatMap((key) => variableOfKey(spec, key, prefix) ?? [])
  if (spec.enabledBy !== undefined) variables.push(spec.enabledBy)
  variables.push(...(spec.extraVariables ?? []))
  return variables
}

/** The descriptor's settings read from `env`, the variables it lacks (in `keys` order) and its secret values. */
function readDescriptor(spec: EnvChannelSpec, env: Env, prefix: string): EnvConfig {
  const rename = Object.fromEntries(
    Object.entries(spec.rename ?? {}).map(([key, name]) => [key, prefix + name]),
  )
  const options: EnvOptions = {
    prefix,
    rename,
    ...(spec.require === undefined ? {} : { require: spec.require }),
  }
  const read = configFromEnv(narrowedDescriptor(spec), env, options)
  const order = (name: string): number =>
    spec.keys.findIndex((key) => variableOfKey(spec, key, prefix) === name)
  return { ...read, missing: [...read.missing].sort((a, b) => order(a) - order(b)) }
}

/** One account of one platform: configured with its masked values, or skipped with what it lacks. */
type AccountReading =
  | { readonly settings: EnvChannelSettings; readonly secrets: readonly string[] }
  | { readonly missing: readonly string[] }

function readAccountOf(
  spec: EnvChannelSpec,
  env: Env,
  account: string,
  prefix: string,
): AccountReading {
  const custom = spec.readAccount?.(env, account)
  if (custom !== undefined) return custom
  if (spec.enabledBy !== undefined && (env[spec.enabledBy] ?? '').trim() === '')
    return { missing: [spec.enabledBy] }
  const read = readDescriptor(spec, env, prefix)
  if (read.missing.length > 0) return { missing: read.missing }
  const unmet = spec.checkSettings?.(read.config, account)
  if (unmet !== undefined && unmet.length > 0) return { missing: unmet }
  return { settings: read.config, secrets: maskedValues(spec, read) }
}

/** The values read that the output mask hides, as the spec's `mask` says. */
function maskedValues(spec: EnvChannelSpec, read: EnvConfig): string[] {
  const mask = spec.mask ?? 'all'
  if (mask === 'secret') return [...read.secrets]
  if (mask === 'none') return []
  // Every required value is masked, secret or not; an optional one (a binary path) is not.
  return requiredKeysOf(spec).flatMap((key) => read.config[key] ?? [])
}

/**
 * Split the environment into the platforms that can run and the ones skipped, one account at a
 * time. A variable that is unset, empty or only whitespace counts as missing; a value is passed on
 * trimmed. A platform's unlabelled variables are its default account, and each labelled set
 * (`<VARIABLE>__<ACCOUNT>`) adds one more account of it, after the default one, read from those
 * variables alone so it never falls back to the default account's credential.
 *
 * A skipped default account is reported in `skipped`. A labelled account is configured on purpose,
 * so one that lacks a variable throws a `ChannelAccountsError` (`incomplete_account`) naming the
 * labelled variable; a labelled set of a `singleAccount` platform throws `single_account`; a
 * malformed or reserved label throws as `labelledAccounts` does. No message carries a value.
 * Platforms are read in the order of `specs`.
 */
export function resolveEnvChannels<P extends string>(
  specs: Readonly<Record<P, EnvChannelSpec>>,
  env: Env,
  options: EnvChannelsOptions,
): EnvChannels<P> {
  const { prefix } = options
  const configured: EnvChannel<P>[] = []
  const skipped: SkippedEnvChannel<P>[] = []
  const secrets: string[] = []
  for (const platform of Object.keys(specs) as P[]) {
    const spec = specs[platform]
    const defaultReading = readAccountOf(spec, env, DEFAULT_ACCOUNT, prefix)
    if ('missing' in defaultReading) {
      skipped.push({ platform, missing: defaultReading.missing })
    } else {
      configured.push({ platform, settings: defaultReading.settings })
      secrets.push(...defaultReading.secrets)
    }
    const variables = envChannelVariables(spec, prefix)
    for (const account of labelledAccounts(env, variables)) {
      const suffix = `${ACCOUNT_SEPARATOR}${account.toUpperCase()}`
      if (spec.singleAccount === true) {
        // The first of the platform's variables set for this account; `labelledAccounts` found one.
        const named =
          variables
            .map((variable) => variable + suffix)
            .find((name) => (env[name] ?? '').trim() !== '') ?? `${platform}${suffix}`
        const label = spec.label ?? platform
        throw new ChannelAccountsError(
          'single_account',
          `${named}: ${label} runs one account; a labelled ${label} account is not supported`,
          named,
        )
      }
      const reading = readAccountOf(spec, accountEnv(env, variables, account), account, prefix)
      if ('missing' in reading) {
        // Only the platform's own variables are labelled; a shared one (a state directory) keeps its name.
        const missing = reading.missing.map((name) =>
          variables.includes(name) ? name + suffix : name,
        )
        throw new ChannelAccountsError(
          'incomplete_account',
          `${platform}@${account} is missing ${missing.join(', ')}`,
          missing[0],
        )
      }
      configured.push({ platform, account, settings: reading.settings })
      secrets.push(...reading.secrets)
    }
  }
  return { configured, skipped, secrets }
}
