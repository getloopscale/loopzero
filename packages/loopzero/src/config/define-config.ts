import type { LoopZeroConfig } from './schema.js'

/**
 * Define LoopZero framework configuration.
 * Identity function — provides type inference for loopzero.config.ts.
 * Runtime validation happens in loadConfig(), not here.
 */
export function defineConfig(config: Partial<LoopZeroConfig>): Partial<LoopZeroConfig> {
  return config
}
