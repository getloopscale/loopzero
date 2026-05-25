import type { LoopZeroPlugin } from '../plugin-types.js'

/**
 * Identity function for defining a LoopZero plugin.
 * Provides type-checking against the LoopZeroPlugin interface without runtime cost.
 */
export function defineLoopZeroPlugin(plugin: LoopZeroPlugin): LoopZeroPlugin {
  return plugin
}
