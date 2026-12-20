import type { LoopZeroPlugin } from '../plugin-types.js'

/**
 * Identity function for defining a LoopZero plugin.
 *
 * **Note:** Prefer `definePlugin` (shorter, canonical name).
 * Both functions are identical — `defineLoopZeroPlugin` is kept as an alias for
 * existing in-tree consumers without forcing a migration sweep.
 */
export function defineLoopZeroPlugin(plugin: LoopZeroPlugin): LoopZeroPlugin {
  return plugin
}
