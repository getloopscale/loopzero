import {
  BindRefusedError,
  GuardConfigError,
  isLoopback,
  parsePort as parseGuardPort,
  resolveBindAddress,
} from 'loopzero-http/guards'

import { LoopClawBindError, LoopClawConfigError } from './errors.js'

/** What the bind reads: an environment, never `process.env` itself (NFR-005). */
export type BindEnvironment = Readonly<Record<string, string | undefined>>

export { isLoopback }

/**
 * The address the control plane binds, from the framework's `resolveBindAddress`: `LOOPCLAW_HOST`
 * names it and defaults to the loopback; a non-loopback address also needs `LOOPCLAW_PUBLIC_BIND=yes`.
 * The generic `HOST` is never read. The refusal is the app's `LoopClawBindError`.
 */
export function resolveControlHost(env: BindEnvironment): string {
  try {
    return resolveBindAddress(env, { hostVariable: 'LOOPCLAW_HOST', consentVariable: 'LOOPCLAW_PUBLIC_BIND' })
  } catch (error) {
    if (error instanceof BindRefusedError) throw new LoopClawBindError(error.message, { address: error.address })
    throw error
  }
}

/** `LOOPCLAW_PORT` through the framework's `parsePort`; the refusal is the app's `LoopClawConfigError`. */
export function parseListenerPort(value: string | undefined): number {
  try {
    return parseGuardPort({ LOOPCLAW_PORT: value }, 'LOOPCLAW_PORT')
  } catch (error) {
    if (error instanceof GuardConfigError) throw new LoopClawConfigError(error.message, { variable: error.variable })
    throw error
  }
}
