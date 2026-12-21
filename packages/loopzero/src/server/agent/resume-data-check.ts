/**
 * Checks an approval's `payload` against the paused tool's `resumeSchema` before the continuation
 * turn starts (getloopscale/loopzero#172).
 *
 * `loopzero-sdk` checks the same schema when the turn is sent, and refuses the turn with the call
 * still paused. Here that refusal would arrive inside a stream the route already answered with 200,
 * after the approval record was taken, so the person could neither see the reason nor try again.
 * Checking first lets the route answer 400 and put the record back.
 */

/** A Standard Schema (`~standard.validate`), the shape `CustomTool.resumeSchema` takes. */
interface StandardSchemaLike {
  readonly '~standard': {
    validate(
      value: unknown,
    ):
      | { readonly issues?: readonly { readonly message: string }[] }
      | Promise<{ readonly issues?: readonly { readonly message: string }[] }>
  }
}

function isStandardSchema(value: unknown): value is StandardSchemaLike {
  if (typeof value !== 'object' || value === null) return false
  const standard = (value as { '~standard'?: { validate?: unknown } })['~standard']
  return typeof standard?.validate === 'function'
}

/**
 * The reasons `resumeData` does not fit the `resumeSchema` of the tool named `toolName`, or
 * `undefined` when it fits or the tool declares no schema.
 */
export async function resumeDataIssues(
  tools: readonly { readonly name: string }[],
  toolName: string,
  resumeData: unknown,
): Promise<readonly string[] | undefined> {
  const tool = tools.find((t) => t.name === toolName)
  const schema = (tool as { resumeSchema?: unknown } | undefined)?.resumeSchema
  if (!isStandardSchema(schema)) return undefined
  const result = await schema['~standard'].validate(resumeData)
  if (result.issues === undefined || result.issues.length === 0) return undefined
  return result.issues.map((issue) => issue.message)
}
