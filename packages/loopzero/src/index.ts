// Config
export { defineConfig } from './config/define-config.js'
export { loadConfig, deepMerge } from './config/load-config.js'
export { loopZeroConfigSchema } from './config/schema.js'
export type { LoopZeroConfig } from './config/schema.js'
export { LoopZeroConfigError } from './config/errors.js'
export type { ConfigIssue } from './config/errors.js'

// Core
export { validateProjectStructure } from './config/validate-structure.js'
export { LoopZeroProjectError } from './core/errors.js'

// Vite Plugin
export { loopZeroPlugin } from './vite-plugin/index.js'

// Router
export {
  scanRoutes,
  generateRouteManifest,
  generateEntryClient,
  isRouteFile,
} from './router/index.js'
export type { RouteNode } from './router/index.js'
