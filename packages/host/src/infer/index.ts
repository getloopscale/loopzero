/**
 * `loopzero-host/infer`: headless inference for a CLI, one JSON envelope per run.
 *
 * - `createInferRegistry`: dispatch `<family> <action> [--flag value]...` to a capability, and turn
 *   every outcome into `{ version, ok, capability, ... }` with a typed error code on failure.
 * - Capabilities over `loopzero-sdk`: `model.run`, `embedding.create`, `image.generate`, `web.search`.
 */
export {
  createInferRegistry,
  INFER_ENVELOPE_VERSION,
  InferError,
  inferExitCode,
  optionalFlag,
  parseInferFlags,
  rejectUnknownFlags,
  requiredFlag,
} from './infer-envelope.js'
export type {
  InferArgs,
  InferCapability,
  InferEnvelope,
  InferErrorCode,
  InferFailure,
  InferRegistry,
  InferResult,
  InferSuccess,
  InferUsage,
} from './infer-envelope.js'
export { modelListCapability } from './model-list.js'
export {
  embeddingCreateCapability,
  imageGenerateCapability,
  modelRunCapability,
  SDK_EMBEDDING_PROVIDERS,
  webSearchCapability,
} from './sdk-capabilities.js'
export type {
  EmbeddingCreateCapabilityOptions,
  EmbeddingProvider,
  ImageEndpoint,
  ImageGenerateCapabilityOptions,
  InferCredential,
  ModelRunCapabilityOptions,
  WebSearchCapabilityOptions,
  WebSearchHit,
} from './sdk-capabilities.js'
