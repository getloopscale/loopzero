import { AgentBuilder, defineAgentSource } from 'loopzero-agents'

import type { Connections } from '../../../../src/index.js'

// The connections of the running test, which is what an app imports from a module of its own.
const { connectionsOfTheTest } = globalThis as unknown as { connectionsOfTheTest: Connections }

export const policy = 'public'
export default defineAgentSource(async (run) => {
  const userId = (await run.subject?.())?.id ?? ''
  return AgentBuilder.create()
    .model('openai/gpt-5.2-mini')
    .mcp(await connectionsOfTheTest.connectionTools({ userId }))
    .build()
})
