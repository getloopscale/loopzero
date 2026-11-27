import { isAbsolute } from 'node:path'

import type { BindEnvironment } from '../control-plane/bind.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { DM_SCOPES } from './session-key.js'
import type { DmScope, SessionKeySettings } from './session-key.js'

/** Everything the chat sessions read from the environment, read once at start. */
export interface SessionSettings extends SessionKeySettings {
  /** Absolute, existing directory; transcripts and `sessions.json` live under `<workspace>/.loopclaw`. */
  readonly workspace: string
  /** Minutes an agent with no turn in flight stays open, 1 to 1440. */
  readonly idleMinutes: number
  /** Agents kept open at most, 1 to 10000. */
  readonly maxOpenSessions: number
  /** Days a transcript no live session points to is kept, 1 to 3650. */
  readonly transcriptRetentionDays: number
}

/** What the workspace check needs of `fs.statSync`; injected so the unit tests read no file. */
export type StatDirectory = (path: string) => { isDirectory(): boolean }

const PEER_NAME = /^\w+$/

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

function isDmScope(value: string): value is DmScope {
  return (DM_SCOPES as readonly string[]).includes(value)
}

function readDmScope(env: BindEnvironment): DmScope {
  const value = nonBlank(env.LOOPCLAW_DM_SCOPE) ?? 'per-channel-peer'
  if (isDmScope(value)) return value
  throw new LoopClawConfigError(`LOOPCLAW_DM_SCOPE must be one of ${DM_SCOPES.join(', ')}`, {
    variable: 'LOOPCLAW_DM_SCOPE',
  })
}

function peerLinkError(detail: string): LoopClawConfigError {
  return new LoopClawConfigError(`LOOPCLAW_PEER_LINKS must be <platform>:<senderId>=<name> pairs separated by commas: ${detail}`, {
    variable: 'LOOPCLAW_PEER_LINKS',
  })
}

/** One `<platform>:<senderId>=<name>` pair, split on the first `:` and the last `=`. */
function readPeerLink(pair: string): readonly [string, string] {
  const colon = pair.indexOf(':')
  const equals = pair.lastIndexOf('=')
  if (colon <= 0 || equals <= colon + 1) throw peerLinkError('a pair lacks its platform, sender or equals sign')
  const name = pair.slice(equals + 1).trim()
  if (!PEER_NAME.test(name)) throw peerLinkError('a peer name holds only letters, digits and underscores')
  return [pair.slice(0, equals).trim(), name]
}

function readPeerLinks(env: BindEnvironment): ReadonlyMap<string, string> {
  const links = new Map<string, string>()
  const value = nonBlank(env.LOOPCLAW_PEER_LINKS)
  if (value === undefined) return links
  for (const pair of value.split(',')) {
    const [sender, name] = readPeerLink(pair.trim())
    if (links.has(sender)) throw peerLinkError('a sender is linked twice')
    links.set(sender, name)
  }
  return links
}

/**
 * `LOOPCLAW_WORKSPACE`, checked. Under `LOOPCLAW_PROFILE` the process entry has already set it to the
 * profile's own `workspace` and refused an explicit one (`instance.ts`), so a profiled instance's
 * chat sessions stay in its profile and two profiles never read one `sessions.json`.
 */
function readWorkspace(env: BindEnvironment, stat: StatDirectory): string {
  const workspace = nonBlank(env.LOOPCLAW_WORKSPACE)
  const refuse = (why: string): LoopClawConfigError =>
    new LoopClawConfigError(`LOOPCLAW_WORKSPACE must be ${why}`, { variable: 'LOOPCLAW_WORKSPACE' })
  if (workspace === undefined) throw refuse('set to the directory LoopClaw keeps its chat sessions in')
  if (!isAbsolute(workspace)) throw refuse('an absolute path')
  let isDirectory: boolean
  try {
    isDirectory = stat(workspace).isDirectory()
  } catch {
    isDirectory = false
  }
  if (!isDirectory) throw refuse('an existing directory')
  return workspace
}

function readBound(env: BindEnvironment, variable: string, max: number, fallback: number): number {
  const value = env[variable]
  if (value === undefined || value.trim() === '') return fallback
  const parsed = /^\d+$/.test(value) ? Number(value) : Number.NaN
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= max) return parsed
  throw new LoopClawConfigError(`${variable} must be an integer from 1 to ${max}`, { variable })
}

/**
 * Read and check the session settings, in a fixed order: DM scope, account label, peer links,
 * workspace, idle minutes, open bound. The first bad value throws a `LoopClawConfigError` naming
 * its variable, and no message carries the value refused.
 */
export function readSessionSettings(env: BindEnvironment, stat: StatDirectory): SessionSettings {
  const dmScope = readDmScope(env)
  const accountLabel = nonBlank(env.LOOPCLAW_ACCOUNT_LABEL)
  if (dmScope === 'per-account-channel-peer' && accountLabel === undefined) {
    throw new LoopClawConfigError('LOOPCLAW_ACCOUNT_LABEL must be set under LOOPCLAW_DM_SCOPE=per-account-channel-peer', {
      variable: 'LOOPCLAW_ACCOUNT_LABEL',
    })
  }
  const peerLinks = readPeerLinks(env)
  const workspace = readWorkspace(env, stat)
  return {
    dmScope,
    peerLinks,
    ...(dmScope === 'per-account-channel-peer' && accountLabel !== undefined ? { accountLabel } : {}),
    workspace,
    idleMinutes: readBound(env, 'LOOPCLAW_SESSION_IDLE_MINUTES', 1440, 30),
    maxOpenSessions: readBound(env, 'LOOPCLAW_MAX_OPEN_SESSIONS', 10_000, 200),
    transcriptRetentionDays: readRetentionDays(env),
  }
}

/** `LOOPCLAW_TRANSCRIPT_RETENTION_DAYS`, 1 to 3650, default 30. */
export function readRetentionDays(env: BindEnvironment): number {
  return readBound(env, 'LOOPCLAW_TRANSCRIPT_RETENTION_DAYS', 3650, 30)
}
