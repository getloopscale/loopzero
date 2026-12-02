/**
 * Runs `work` with one agent inside a request boundary of its own and disposes the agent when the
 * boundary ends, as `createContainer().withAgent` from `loopzero-di` or
 * `ChannelAssistant.withEventAgent` do.
 */
export type AgentBoundary<A> = <R>(work: (agent: A) => R | Promise<R>) => Promise<R>

/** One agent on loan from a boundary: `release` ends the boundary and settles once it has. */
export interface BoundaryLease<A> {
  readonly agent: A
  release(): Promise<void>
}

/** A promise the boundary's work returns, kept pending until `finish()`. */
function holdOpen(): { readonly held: Promise<void>; readonly finish: () => void } {
  let finish: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    finish = resolve
  })
  return { held, finish }
}

/**
 * The lease factory an event run asks for (`createEventRun` and `createTrigger` from
 * `loopzero-gateway-agent` take it as `agent`), over a request boundary: each call opens one
 * boundary, which stays open until `release()`. `release()` resolves once the boundary has
 * disposed the agent, and rejects with the teardown error when disposing fails, so that error
 * reaches the caller instead of an unhandled rejection. A boundary that fails before it hands
 * out an agent rejects the call.
 */
export function leaseFromBoundary<A>(boundary: AgentBoundary<A>): () => Promise<BoundaryLease<A>> {
  return () =>
    new Promise<BoundaryLease<A>>((resolve, reject) => {
      const { held, finish } = holdOpen()
      const ended = boundary((agent) => {
        resolve({
          agent,
          release: () => {
            finish()
            return ended.then(() => undefined)
          },
        })
        return held
      })
      // Before the agent is handed out this rejects the lease; after it, `resolve` has settled the
      // promise and the error reaches the caller through `release()` instead.
      ended.catch(reject)
    })
}
