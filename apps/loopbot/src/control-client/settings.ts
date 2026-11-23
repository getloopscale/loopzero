import { MIN_BEARER_TOKEN_LENGTH } from '@getloopscale/loopzero-http/guards'
import { parsePort } from '../control-plane/bind.js'
import { LoopBotConfigError } from '../control-plane/errors.js'

/** Where a surface reaches the running instance, and as whom. */
export interface ControlClientSettings {
  /** The instance's `/control` WebSocket URL. */
  readonly url: string
  readonly token: string
  /** The conversation this surface joins; two surfaces on one session share it. */
  readonly session: string
}

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/

function readToken(env: Readonly<Record<string, string | undefined>>): string {
  const token = env.LOOPBOT_CONTROL_TOKEN ?? ''
  // The message never carries the value: a short token is still most of a secret.
  if (token.length < MIN_BEARER_TOKEN_LENGTH) {
    throw new LoopBotConfigError(`LOOPBOT_CONTROL_TOKEN must be at least ${MIN_BEARER_TOKEN_LENGTH} characters`, {
      variable: 'LOOPBOT_CONTROL_TOKEN',
    })
  }
  return token
}

function readPort(value: string | undefined): number {
  const port = parsePort(value)
  if (port === 0) {
    throw new LoopBotConfigError('LOOPBOT_PORT must name the port the instance listens on, 1 to 65535', {
      variable: 'LOOPBOT_PORT',
    })
  }
  return port
}

/**
 * The surfaces' connection settings (FR-008): `LOOPBOT_CONTROL_TOKEN` (at least 32 characters),
 * `LOOPBOT_PORT`, `LOOPBOT_CONNECT_HOST` (default `127.0.0.1`) and `LOOPBOT_SESSION` (default
 * `owner`). Read only; a refusal names its variable and never the value.
 */
export function readControlClientSettings(env: Readonly<Record<string, string | undefined>>): ControlClientSettings {
  const token = readToken(env)
  const port = readPort(env.LOOPBOT_PORT)
  const host = env.LOOPBOT_CONNECT_HOST ?? '127.0.0.1'
  const session = env.LOOPBOT_SESSION ?? 'owner'
  if (!SESSION_ID.test(session)) {
    throw new LoopBotConfigError('LOOPBOT_SESSION must be 1 to 64 letters, digits, "-" or "_"', {
      variable: 'LOOPBOT_SESSION',
    })
  }
  const authority = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  return { url: `ws://${authority}/control`, token, session }
}
