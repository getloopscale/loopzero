import type { BasePlatformAdapter } from 'loopzero-gateway'

import { LoopClawConfigError } from '../control-plane/errors.js'

type Env = Readonly<Record<string, string | undefined>>

/** The part of a per-platform variable's name that names the platform: `nextcloud-talk` is `NEXTCLOUD_TALK`. */
const platformKey = (platform: string): string => platform.toUpperCase().replace(/[^A-Z0-9]/g, '_')

/** The platform's own variable when it holds a value, otherwise the instance-wide one. */
function settingFor(env: Env, name: string, platform: string | undefined): { readonly variable: string; readonly value: string } | undefined {
  const variables = platform === undefined ? [name] : [`${name}_${platformKey(platform)}`, name]
  for (const variable of variables) {
    const value = env[variable]?.trim() ?? ''
    if (value !== '') return { variable, value }
  }
  return undefined
}

/**
 * The emoji that reacts to an inbound message when its turn starts, or undefined for none.
 * `LOOPCLAW_ACK_REACTION` is the instance's; `LOOPCLAW_ACK_REACTION_<PLATFORM>` is one platform's
 * and wins there, `off` included (OC-106).
 */
export function readAckReaction(env: Env, platform?: string): string | undefined {
  const value = settingFor(env, 'LOOPCLAW_ACK_REACTION', platform)?.value
  return value === undefined || value.toLowerCase() === 'off' ? undefined : value
}

/**
 * Whether a platform shows the typing indicator while a turn runs. On unless `LOOPCLAW_TYPING=off`;
 * `LOOPCLAW_TYPING_<PLATFORM>=on|off` is one platform's and wins there (OC-106).
 */
export function typingEnabled(env: Env, platform: string): boolean {
  const setting = settingFor(env, 'LOOPCLAW_TYPING', platform)
  if (setting === undefined) return true
  const value = setting.value.toLowerCase()
  if (value !== 'on' && value !== 'off') throw new LoopClawConfigError(`${setting.variable} must be on or off`, { variable: setting.variable })
  return value === 'on'
}

/** `adapter` with its typing indicator silenced: the runner still calls it, and nothing reaches the platform. */
export function withoutTyping<A extends BasePlatformAdapter>(adapter: A): A {
  const silent = async (): Promise<void> => undefined
  adapter.startTyping = silent
  adapter.stopTyping = silent
  return adapter
}
