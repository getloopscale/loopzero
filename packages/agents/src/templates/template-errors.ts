import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/**
 * Why an agent template was refused:
 * - `invalid`: a file of the template is missing, malformed or breaks a rule; `file` names it and
 *   `field` the manifest field when there is one.
 * - `target_not_empty`: the workspace to create already holds something.
 * - `consent_required`: the template bundles plugins, which run code, and the caller did not accept them.
 */
export type AgentTemplateErrorReason = 'invalid' | 'target_not_empty' | 'consent_required'

/** A template refused, or a workspace it cannot be written to. Not retryable: the same input is refused again. */
export class AgentTemplateError extends LoopZeroAgentError {
  override readonly name = 'AgentTemplateError'
  readonly reason: AgentTemplateErrorReason
  /** The file the problem is in: a path relative to the template, or the target workspace. */
  readonly file: string
  /** The manifest field, dotted (`skills.0.path`), when the problem is in one. */
  readonly field: string | undefined

  constructor(
    reason: AgentTemplateErrorReason,
    file: string,
    detail: string,
    field?: string,
    options: { cause?: unknown } = {},
  ) {
    const where = field === undefined ? file : `${file} (${field})`
    super(`agent template: ${where}: ${detail}`, {
      code: `agent_template_${reason}`,
      isRetryable: false,
      ...options,
    })
    this.reason = reason
    this.file = file
    this.field = field
  }
}
