import { MIN_BEARER_TOKEN_LENGTH } from 'loopzero-http/guards'
import { parseListenerPort } from '../control-plane/bind.js'
import { LoopClawConfigError } from '../control-plane/errors.js'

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
  const token = env.LOOPCLAW_CONTROL_TOKEN ?? ''
  // The message never carries the value: a short token is still most of a secret.
  if (token.length < MIN_BEARER_TOKEN_LENGTH) {
    throw new LoopClawConfigError(`LOOPCLAW_CONTROL_TOKEN must be at least ${MIN_BEARER_TOKEN_LENGTH} characters`, {
      variable: 'LOOPCLAW_CONTROL_TOKEN',
    })
  }
  return token
}

function readPort(value: string | undefined): number {
  const port = parseListenerPort(value)
  if (port === 0) {
    throw new LoopClawConfigError('LOOPCLAW_PORT must name the port the instance listens on, 1 to 65535', {
      variable: 'LOOPCLAW_PORT',
    })
  }
  return port
}

/**
 * The surfaces' connection settings (FR-008): `LOOPCLAW_CONTROL_TOKEN` (at least 32 characters),
 * `LOOPCLAW_PORT`, `LOOPCLAW_CONNECT_HOST` (default `127.0.0.1`) and `LOOPCLAW_SESSION` (default
 * `owner`). Read only; a refusal names its variable and never the value.
 */
export function readControlClientSettings(env: Readonly<Record<string, string | undefined>>): ControlClientSettings {
  const token = readToken(env)
  const port = readPort(env.LOOPCLAW_PORT)
  const host = env.LOOPCLAW_CONNECT_HOST ?? '127.0.0.1'
  const session = env.LOOPCLAW_SESSION ?? 'owner'
  if (!SESSION_ID.test(session)) {
    throw new LoopClawConfigError('LOOPCLAW_SESSION must be 1 to 64 letters, digits, "-" or "_"', {
      variable: 'LOOPCLAW_SESSION',
    })
  }
  const authority = host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
  return { url: `ws://${authority}/control`, token, session }
}
