/**
 * `loopzero-host/model-connection`: the model of a self-hosted app, connected by its owner on a
 * screen. A ChatGPT sign-in by device code, or a pasted key from OpenRouter, OpenAI or Anthropic,
 * checked with one answer before it is kept. Needs `loopzero-agents` next to it.
 */
export { createModelConnection } from './model-connection.js'
export type {
  ConnectedModel,
  ModelConnection,
  ModelConnectionOptions,
  ModelConnectionView,
  ModelRefusal,
  ModelRefusalCode,
} from './model-connection.js'
export type { ConfinedModelAccess } from './confined-access.js'
