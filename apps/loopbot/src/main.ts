import { Agent } from '@getloopscale/loopzero-sdk'

import { startLoopBot } from './composition.js'

/**
 * The process entry: real environment, real signals, real exit, an agent per message built by the
 * SDK. Everything it does is `startLoopBot`'s, which the tests drive with injected stand-ins.
 */
startLoopBot({
  env: process.env,
  agentFactory: () => Agent.create({ model: (process.env.LOOPBOT_MODEL ?? '').trim() }),
  signals: process,
  exit: (code) => process.exit(code),
}).catch((error: unknown) => {
  process.stderr.write(`loopbot: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
