import type { LoopZeroPlugin } from '../plugin-types.js'

/**
 * Identity function for defining a LoopZero plugin.
 *
 * **Note:** Prefer `definePlugin` (shorter, canonical name per ADR-0008 D6).
 * Both functions are identical — `defineLoopZeroPlugin` is kept as an alias for
 * existing in-tree consumers without forcing a migration sweep.
 */
export function defineLoopZeroPlugin(plugin: LoopZeroPlugin): LoopZeroPlugin {
  return plugin
}
