import { EventEmitter } from 'node:events'

import type { MessageEvent } from 'loopzero-gateway'

import { startLoopClaw } from '../../../src/composition.js'
import { FakeAdapter, messageEvent, waitFor } from '../../fakes.js'

/**
 * One LoopClaw instance in a process of its own with Slack as its one platform, a stand-in that
 * delivers group messages the way the Slack adapter does: each carries `addressed`. The owner's
 * messages are sent to one group in order, and every message the group received is printed as one
 * JSON line.
 *
 *   node --import tsx group-instance.ts <workspace> <stateDir> <step>...
 *
 * A step is `<mark><wait>:<text>`: mark `+` for a message that mentions the bot and `-` for one
 * that does not, wait `!` to wait for the group to receive a message and `.` to go straight on.
 */
const TURN_TIMEOUT_MS = 110_000
const OWNER = 'live-group-owner'
const [workspace, stateDir, ...steps] = process.argv.slice(2)
const signals = new EventEmitter()
let exited = false
const slack = new FakeAdapter('slack')
const app = await startLoopClaw({
  env: {
    LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
    LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    LOOPCLAW_PORT: '0',
    LOOPCLAW_WORKSPACE: workspace,
    LOOPCLAW_STATE_DIR: stateDir,
    LOOPCLAW_SLACK_BOT_TOKEN: 'live-stand-in-slack-bot-token',
    LOOPCLAW_SLACK_APP_TOKEN: 'live-stand-in-slack-app-token',
    LOOPCLAW_OWNERS: `slack:${OWNER}`,
    LOOPCLAW_DM_POLICY: 'allowlist',
    LOOPCLAW_GROUP_ACTIVATION: process.env.LOOPCLAW_GROUP_ACTIVATION,
  },
  agentFactory: () => {
    throw new Error('the /control factory must not build a chat agent')
  },
  builders: (configured) => configured.map(({ platform }) => ({ platform, build: () => slack })),
  signals,
  exit: () => {
    exited = true
  },
  streams: [process.stderr],
})
await app.loop.ready
for (const step of steps) {
  const text = step.slice(3)
  const before = slack.sent.length
  await slack.deliver({
    ...messageEvent('slack', text, OWNER),
    channel: { id: 'live-group', type: 'group' },
    addressed: step[0] === '+',
  } as MessageEvent)
  if (step[1] === '!') await waitFor(() => slack.sent.length > before, TURN_TIMEOUT_MS, `a message after "${text}"`)
}
const received = slack.sent.map((message) => message.text)
signals.emit('SIGTERM')
await waitFor(() => exited, 40_000, 'LoopClaw to stop')
process.stdout.write(`${JSON.stringify(received)}\n`)
process.exit(0)
