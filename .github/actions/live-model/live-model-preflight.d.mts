/**
 * Types for `live-model-preflight.mjs`, so a TypeScript caller such as the root test imports it
 * without a suppression. The script stays `.mjs` because the CI step runs it through plain `node`
 * with no build in front of it, as `publish-log.d.mts` explains for its own script.
 */

/** Milliseconds the one turn may take before it is named unreachable. */
export const PREFLIGHT_TIMEOUT_MS: number

/** The one message the preflight sends. */
export const PREFLIGHT_PROMPT: string

/** The model used when `LIVE_MODEL` is unset or blank. */
export const DEFAULT_LIVE_MODEL: string

/** How one turn ended: its text when it finished, the SDK's error code and message when not. */
export interface PreflightAnswer {
  readonly status: string
  readonly text: string
  readonly code?: string
  readonly message?: string
}

/** Sends one turn to `model` on the login in `LOOPZERO_AUTH_HOME`. */
export type PreflightAsk = (request: { model: string; prompt: string }) => Promise<PreflightAnswer>

/** The turn through `Agent.prompt` of `loopzero-sdk`, as the script runs it. */
export const askThroughSdk: PreflightAsk

/**
 * Check the job's model and login, send one turn through `ask`, and print one named line through
 * `log`. Resolves 0 only on a finished turn with non-blank text, 1 otherwise. Never prints a token.
 */
export function runPreflight(options: {
  env: Record<string, string | undefined>
  ask: PreflightAsk
  log: (line: string) => void
  now?: number
  timeoutMs?: number
}): Promise<0 | 1>
