import type { PlatformName } from 'loopzero-gateway'
import { payloadTemplate } from 'loopzero-gateway-agent'
import { EventBridgeError, parseReplyTarget } from 'loopzero-host/event-bridge'

import { parseApprovedHooks } from '../agent/hook-approval.js'
import { type GoalSettings, readGoalSettings } from '../channels/goal-command.js'
import { LoopClawConfigError } from '../control-plane/errors.js'

/** The variable that names the configured triggers, comma-separated (B-397 FR-002). */
export const TRIGGERS_VARIABLE = 'LOOPCLAW_TRIGGERS'

const NAME = /^[a-z][a-z0-9-]{0,31}$/

/** The shortest trigger secret accepted: a shorter HMAC key is guessable and mangles the output mask (EC-2). */
const MIN_SECRET_LENGTH = 16

/** One signed trigger: `POST /hooks/<name>`, verified with `secret`, answered on `replyTo`. */
export interface TriggerSettings {
  readonly name: string
  readonly secret: string
  /** `account`: the labelled account that owns the chat (OC-81); absent, the default account. */
  readonly replyTo: { readonly platform: PlatformName; readonly account?: string; readonly channelId: string }
  readonly instructions?: string
  /** `{{path.to.field}}` text built from the JSON body, which the run is given in place of the raw body (OC-86). */
  readonly template?: string
}

/** What the event features read at start: the triggers, the hook fingerprints the owner approved, and `/goal`'s budget. */
export interface EventSettings {
  readonly triggers: readonly TriggerSettings[]
  /** Set by `LOOPCLAW_EMAIL_TRIGGER_REPLY_TO`: inbound e-mail runs isolated and the summary goes there. */
  readonly emailTrigger?: EmailTriggerSettings
  readonly approvedHooks: ReadonlySet<string>
  readonly goal: GoalSettings
}

/** Where the summary of each inbound e-mail goes, and what the run is told besides. */
export interface EmailTriggerSettings {
  readonly replyTo: TriggerSettings['replyTo']
  readonly instructions?: string
}

type Env = Readonly<Record<string, string | undefined>>

/** `LOOPCLAW_TRIGGER_<NAME>_<suffix>`, the name upper-cased with `-` as `_`. */
function variableOf(name: string, suffix: string): string {
  return `LOOPCLAW_TRIGGER_${name.toUpperCase().replaceAll('-', '_')}_${suffix}`
}

function required(env: Env, variable: string): string {
  const value = (env[variable] ?? '').trim()
  if (value === '') throw new LoopClawConfigError(`${variable} is not set`, { variable })
  return value
}

/** The trigger names, each checked; an empty entry, a bad name or a duplicate refuses the start. */
function triggerNames(env: Env): readonly string[] {
  const raw = (env[TRIGGERS_VARIABLE] ?? '').trim()
  if (raw === '') return []
  const names = raw.split(',').map((name) => name.trim())
  names.forEach((name, index) => {
    if (!NAME.test(name)) {
      throw new LoopClawConfigError(
        `${TRIGGERS_VARIABLE} entry ${index + 1} is not a trigger name (a lower-case letter, then up to 31 of a-z, 0-9 or -)`,
        { variable: TRIGGERS_VARIABLE },
      )
    }
    if (names.indexOf(name) !== index) {
      throw new LoopClawConfigError(`${TRIGGERS_VARIABLE} names ${name} twice`, { variable: TRIGGERS_VARIABLE })
    }
  })
  return names
}

/**
 * `<platform>[@<account>]:<channel id>`, read by `parseReplyTarget` (`loopzero-host/event-bridge`);
 * the platform, or that account of it (OC-81), must be configured: `configured` holds `channelKey`s
 * (`telegram`, `telegram@alerts`). Without `accounts`, a target that names an account is refused.
 */
function replyTarget(
  env: Env,
  name: string,
  configured: readonly PlatformName[],
  given?: string,
  accounts = false,
): TriggerSettings['replyTo'] {
  const variable = given ?? variableOf(name, 'REPLY_TO')
  return replyTargetOf(required(env, variable), variable, configured, accounts)
}

/** A reply target read from `variable`; a refusal is a `LoopClawConfigError` naming the variable, never the channel id. */
export function replyTargetOf(
  value: string,
  variable: string,
  configured: readonly PlatformName[],
  accounts: boolean,
): TriggerSettings['replyTo'] {
  try {
    const target = parseReplyTarget(value, { configured, accounts })
    return { ...target, platform: target.platform as PlatformName }
  } catch (error) {
    if (!(error instanceof EventBridgeError)) throw error
    throw new LoopClawConfigError(replyTargetRefusal(error, variable), { variable })
  }
}

function replyTargetRefusal(error: EventBridgeError, variable: string): string {
  switch (error.code) {
    case 'reply_target_takes_no_account':
      return `${variable} takes no account: name the platform alone`
    case 'reply_target_not_configured':
      // The platform is a name the owner chose from a fixed list, never a secret; the channel id is not printed.
      return `${variable} names ${error.target}, which is not configured`
    case 'reply_target_without_channel':
      return `${variable} names no channel id after the platform`
  }
}

/** The trigger's payload template, checked now so a bad one refuses the start; the value is not printed. */
function readTemplate(env: Env, variable: string): string | undefined {
  const template = (env[variable] ?? '').trim()
  if (template === '') return undefined
  try {
    payloadTemplate(template)
  } catch {
    throw new LoopClawConfigError(
      `${variable} is not a payload template: it needs at least one {{path.to.field}} placeholder, each a dotted path of letters, digits, _, $ or -`,
      { variable },
    )
  }
  return template
}

function triggerSettings(env: Env, name: string, configured: readonly PlatformName[]): TriggerSettings {
  const secretVariable = variableOf(name, 'SECRET')
  const secret = required(env, secretVariable)
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new LoopClawConfigError(`${secretVariable} is shorter than ${MIN_SECRET_LENGTH} characters`, { variable: secretVariable })
  }
  const instructions = (env[variableOf(name, 'INSTRUCTIONS')] ?? '').trim()
  const template = readTemplate(env, variableOf(name, 'TEMPLATE'))
  return {
    name,
    secret,
    replyTo: replyTarget(env, name, configured, undefined, true),
    ...(instructions === '' ? {} : { instructions }),
    ...(template === undefined ? {} : { template }),
  }
}

/**
 * The triggers `LOOPCLAW_TRIGGERS` names, with each one's `SECRET`, `REPLY_TO` and optional
 * `INSTRUCTIONS` and `TEMPLATE`. Unset or blank names none. A bad trigger throws `LoopClawConfigError` naming the
 * variable, never its value, so the start refuses before anything opens (FR-002).
 */
export function readTriggerSettings(env: Env, configured: readonly PlatformName[]): readonly TriggerSettings[] {
  return triggerNames(env).map((name) => triggerSettings(env, name, configured))
}

/**
 * `LOOPCLAW_EMAIL_TRIGGER_REPLY_TO` (`<platform>:<channel id>`) turns each inbound e-mail into one
 * isolated, tool-less run whose summary goes there. The e-mail channel must be configured and the
 * reply must go to another platform, so a summary is never mailed back to the sender's address.
 */
export function readEmailTriggerSettings(env: Env, configured: readonly PlatformName[]): EmailTriggerSettings | undefined {
  const variable = 'LOOPCLAW_EMAIL_TRIGGER_REPLY_TO'
  if ((env[variable] ?? '').trim() === '') return undefined
  if (!configured.includes('email' as PlatformName)) {
    throw new LoopClawConfigError(`${variable} is set but the e-mail channel is not configured`, { variable })
  }
  const replyTo = replyTarget(env, '', configured, variable)
  if (replyTo.platform === ('email' as PlatformName)) {
    throw new LoopClawConfigError(`${variable} must name a platform other than email`, { variable })
  }
  const instructions = (env['LOOPCLAW_EMAIL_TRIGGER_INSTRUCTIONS'] ?? '').trim()
  return { replyTo, ...(instructions === '' ? {} : { instructions }) }
}

/** The triggers, the approved hook fingerprints and the goal settings, read once at start. */
export function readEventSettings(env: Env, configured: readonly PlatformName[]): EventSettings {
  const emailTrigger = readEmailTriggerSettings(env, configured)
  return { triggers: readTriggerSettings(env, configured), ...(emailTrigger === undefined ? {} : { emailTrigger }), approvedHooks: parseApprovedHooks(env), goal: readGoalSettings(env) }
}

/** Every trigger secret and every approved fingerprint, which the process output mask hides (NFR-003). */
export function eventSecrets(settings: EventSettings): readonly string[] {
  return [...settings.triggers.map((trigger) => trigger.secret), ...settings.approvedHooks]
}
