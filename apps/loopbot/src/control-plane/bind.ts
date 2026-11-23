import {
  BindRefusedError,
  GuardConfigError,
  isLoopback,
  parsePort as parseGuardPort,
  resolveBindAddress,
} from '@getloopscale/loopzero-http/guards'

import { LoopBotBindError, LoopBotConfigError } from './errors.js'

/** What the bind reads: an environment, never `process.env` itself (NFR-005). */
export type BindEnvironment = Readonly<Record<string, string | undefined>>

export { isLoopback }

/**
 * The address the control plane binds, from the framework's `resolveBindAddress`: `LOOPBOT_HOST`
 * names it and defaults to the loopback; a non-loopback address also needs `LOOPBOT_PUBLIC_BIND=yes`.
 * The generic `HOST` is never read. The refusal is the app's `LoopBotBindError`.
 */
export function resolveControlHost(env: BindEnvironment): string {
  try {
    return resolveBindAddress(env, { hostVariable: 'LOOPBOT_HOST', consentVariable: 'LOOPBOT_PUBLIC_BIND' })
  } catch (error) {
    if (error instanceof BindRefusedError) throw new LoopBotBindError(error.message, { address: error.address })
    throw error
  }
}

/** `LOOPBOT_PORT` through the framework's `parsePort`; the refusal is the app's `LoopBotConfigError`. */
export function parsePort(value: string | undefined): number {
  try {
    return parseGuardPort({ LOOPBOT_PORT: value }, 'LOOPBOT_PORT')
  } catch (error) {
    if (error instanceof GuardConfigError) throw new LoopBotConfigError(error.message, { variable: error.variable })
    throw error
  }
}
