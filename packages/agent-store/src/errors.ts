/** No agent, or no such version of it, in the store. */
export class AgentNotFoundError extends Error {
  override readonly name = 'AgentNotFoundError'
  constructor(
    readonly agentId: string,
    readonly version?: number,
  ) {
    super(
      version === undefined
        ? `No stored agent "${agentId}".`
        : `The stored agent "${agentId}" has no version ${String(version)}.`,
    )
  }
}

/** The agent exists and no version of it was activated yet. */
export class AgentNotActiveError extends Error {
  override readonly name = 'AgentNotActiveError'
  constructor(readonly agentId: string) {
    super(`The stored agent "${agentId}" has no active version. Activate one first.`)
  }
}

/** The id is taken, or somebody saved a version after the one this change was based on. */
export class AgentConflictError extends Error {
  override readonly name = 'AgentConflictError'
  constructor(
    message: string,
    readonly agentId: string,
  ) {
    super(message)
  }
}

/** The configuration is malformed, or names a tool or a model the store does not offer. */
export class AgentConfigError extends Error {
  override readonly name = 'AgentConfigError'
}
