/** Error descriptions shared by the bridge's turn runner and delegation port. */

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** `code: message` for a streamed error event; a numeric code is shown as its digits. */
export function describeStreamedError(event: object): string {
  const { code, message } = event as { code?: unknown; message?: unknown }
  const text = typeof code === 'string' || typeof code === 'number' ? String(code) : 'error'
  return typeof message === 'string' && message !== '' ? `${text}: ${message}` : text
}

/**
 * getloopscale/loopzero#102: the reason a turn failed, for logs: the streamed error's description
 * and what the run reported through `wait()`, or `undefined` for a run that did not fail.
 *
 * A streamed error used to make the outcome's own message unreachable, so a run whose status carried
 * no text was logged as `the run streamed an error (AGENT_ERROR: …no message)` while `wait()` held
 * the provider's words. The reported message is added when the streamed text does not already hold it.
 */
export function describeRunFailure(
  streamed: string | undefined,
  result: { readonly status?: string; readonly error?: { readonly message?: string } },
): string | undefined {
  const reported = result.error?.message?.trim()
  const known = reported === undefined || reported === '' ? undefined : reported
  if (streamed !== undefined) {
    const base = `the run streamed an error (${streamed})`
    return known === undefined || streamed.includes(known)
      ? base
      : `${base}; the run reported: ${known}`
  }
  if (result.status !== 'error') return undefined
  return known === undefined
    ? 'the run ended with status error'
    : `the run ended with status error: ${known}`
}
