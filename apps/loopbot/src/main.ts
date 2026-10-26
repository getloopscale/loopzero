import 'reflect-metadata'

import { startLoopBot } from './composition.js'
import { createAgentFactory, createChannelAgentFactory } from './control-plane/agent-factory.js'
import { describeError } from './control-plane/errors.js'

/**
 * The process entry: the real environment, signals, exit and output streams, and agents built by
 * the SDK with the model key passed explicitly (a chat reply's with no tool, a `/control` turn's
 * with the published tools the start resolved). Everything else is
 * `startLoopBot`'s, which the tests drive with stand-ins; `tests/control-plane-process.test.ts`
 * drives this file from outside the process.
 */
startLoopBot({
  env: process.env,
  agentFactory: createAgentFactory(process.env),
  channelAgentFactory: createChannelAgentFactory(process.env),
  signals: process,
  exit: (code) => process.exit(code),
}).catch((error: unknown) => {
  process.stderr.write(`loopbot: ${describeError(error)}\n`)
  process.exit(1)
})
