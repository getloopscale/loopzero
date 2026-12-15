import type { AgentStore } from '../../../../src/index.js'

// The store of the running test, which is what an app imports from a module of its own.
const { storeOfTheTest } = globalThis as unknown as { storeOfTheTest: AgentStore }

export const policy = 'public'
export default storeOfTheTest.agent('support', {
  context: async (run) => ({ caller: (await run.subject?.())?.id }),
})
