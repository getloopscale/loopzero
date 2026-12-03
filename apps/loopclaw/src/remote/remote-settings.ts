import { join } from 'node:path'

import { RemoteRelayRequiredError } from 'loopzero-remote'
import { type RemoteRelay, resolveRelay } from 'loopzero-remote/iroh'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** Remote access (OC-127, OC-128) as `LOOPCLAW_REMOTE*` configures it. */
export interface RemoteSettings {
  /** `<LOOPCLAW_STATE_DIR>/remote`: the instance's identity, its members and its invites. */
  readonly dir: string
  readonly relay: RemoteRelay
}

const nonBlank = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/** Where the owner manages remote access on the instance, behind the control token. */
export const REMOTE_PATH = '/control/remote'

/** Where a member who may watch (a viewer, an operator) and the owner see the shared conversation. */
export const WATCH_PATH = '/control/watch'

/**
 * The relay a device dials through: the one its invite or target names, never a local choice, since
 * the instance is homed there. Plain http still needs `LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP=on` here too.
 */
export function deviceRelay(env: Env, relayUrl: string | undefined): RemoteRelay {
  return readRemoteRelay({ ...env, LOOPCLAW_REMOTE_RELAY: undefined }, relayUrl)
}

/** The relay `LOOPCLAW_REMOTE_RELAY` names: `n0-public`, or a URL (http only with `LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP=on`). */
export function readRemoteRelay(env: Env, fallbackUrl?: string): RemoteRelay {
  const named = nonBlank(env.LOOPCLAW_REMOTE_RELAY) ?? fallbackUrl
  const relay: RemoteRelay | undefined =
    named === undefined ? undefined : named === 'n0-public' ? 'n0-public' : { url: named, allowInsecureHttp: env.LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP?.trim() === 'on' }
  try {
    resolveRelay(relay)
  } catch (error) {
    if (!(error instanceof RemoteRelayRequiredError)) throw error
    throw new LoopClawConfigError(`${error.message} (LOOPCLAW_REMOTE_RELAY)`, { variable: 'LOOPCLAW_REMOTE_RELAY' })
  }
  return relay as RemoteRelay
}

/**
 * `LOOPCLAW_REMOTE=on` turns remote access on; it needs a state directory (the identity lives there)
 * and a control token (the owner approves with it), and a relay choice. Unset or `off`: off.
 */
export function readRemoteSettings(env: Env, stateDir: string | undefined, controlToken: string | undefined): RemoteSettings | undefined {
  const switched = nonBlank(env.LOOPCLAW_REMOTE)
  if (switched === undefined || switched === 'off') return undefined
  if (switched !== 'on') throw new LoopClawConfigError(`LOOPCLAW_REMOTE must be on or off, not ${switched}`, { variable: 'LOOPCLAW_REMOTE' })
  if (stateDir === undefined)
    throw new LoopClawConfigError('LOOPCLAW_REMOTE=on needs LOOPCLAW_STATE_DIR, where the instance identity is kept', { variable: 'LOOPCLAW_STATE_DIR' })
  if (controlToken === undefined)
    throw new LoopClawConfigError('LOOPCLAW_REMOTE=on needs LOOPCLAW_CONTROL_TOKEN, which the owner approves devices with', { variable: 'LOOPCLAW_CONTROL_TOKEN' })
  return { dir: remoteStateDir(stateDir), relay: readRemoteRelay(env) }
}

export const remoteStateDir = (stateDir: string): string => join(stateDir, 'remote')

/** Where a joining device keeps its key and the instance it joined. */
export const remoteDeviceDir = (stateDir: string): string => join(stateDir, 'remote-device')
