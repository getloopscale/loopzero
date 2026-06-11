import type { LoopZeroErrorEnvelope } from '../../core/contracts/error-envelope.js'

/**
 * G5 T1.3 — formatError hook signature (blueprint ADR D3).
 *
 * Type-inferred functional transformer that runs at framework error-boundary
 * time. Producer-side analog of trpc's `errorFormatter`. The return type is
 * `LoopZeroErrorEnvelope<TExt>` for arbitrary `TExt` so the inference flows into
 * `@loopzero/client` codegen + UI consumers.
 */
export interface FormatErrorContext {
  readonly route?: string
  readonly action?: string
  readonly agentRunId?: string
}

export type FormatErrorHook = (
  envelope: LoopZeroErrorEnvelope,
  ctx: FormatErrorContext,
) => LoopZeroErrorEnvelope
