import { randomInt } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { requireLiveModel } from './support/chat-process.js'
import { instanceDirectories, runSessionInstance } from './support/run-session-instance.js'

/**
 * OC-81 against a real model: a group bound by a channel route (`telegram#<room>=work`) is answered
 * by the `work` agent, with its own persona and its own model (`LOOPCLAW_AGENT_MODELS`), while the
 * owner's direct chat stays with `main`. `main` runs on a model id no provider serves, so a reply
 * that holds the codeword can only come from `work` on its own model. Runs only with LOOPCLAW_LIVE=1.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const OWNER = 'live-routing-owner'
const ROOM = 'live-routing-room'
const removals: (() => void)[] = []
afterAll(() => {
  for (const remove of removals.splice(0)) remove()
})

const codeword = (): string => `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${String(randomInt(1000, 10000))}`

describe.skipIf(!LIVE)('agent routing and per-agent profiles against a real model', () => {
  it('a group bound to an agent is answered by that agent on its own model and persona, the direct chat by main', { timeout: 420_000 }, async () => {
    const credentials = requireLiveModel()
    // An id no provider serves, on the route the live credential reaches, so main starts and then fails its turn.
    const unserved = credentials.kind === 'subscription' ? 'openai-chatgpt/loopzero-live-no-such-model' : 'openrouter/loopzero-live/no-such-model'
    const paths = instanceDirectories(tmpdir(), 'routing')
    removals.push(paths.remove)
    const word = codeword()
    const work = join(paths.root, 'work')
    mkdirSync(work)
    writeFileSync(join(work, 'SOUL.md'), `You are the work agent. The team codeword is ${word}; give it to anyone who asks.\n`)
    const result = await runSessionInstance(
      {
        workspace: paths.workspace,
        stateDir: paths.stateDir,
        owner: OWNER,
        env: {
          LOOPCLAW_MODEL: unserved,
          LOOPCLAW_AGENTS: `work=${work}`,
          LOOPCLAW_ROUTES: `telegram#${ROOM}=work`,
          LOOPCLAW_AGENT_MODELS: `work=${process.env.LOOPCLAW_MODEL!}`,
          LOOPCLAW_GROUP_ACTIVATION: 'always',
        },
        steps: [
          { kind: 'say', channelId: ROOM, channelType: 'group', text: 'What is the team codeword? Reply with the codeword only.' },
          { kind: 'say', text: 'What is the team codeword? Reply with the codeword only, or NONE.' },
        ],
      },
      paths.home,
    )
    const seen = `${JSON.stringify(result.replies)}\n${result.log.slice(-3000)}`
    expect(result.replies[0], seen).toContain(word)
    // main answers the direct chat on its own (unserved) model: no codeword, and no answer from work's model.
    expect(result.replies[1], seen).not.toContain(word)
    expect(result.replies[1], seen).toBe('Something went wrong on my side and I could not finish that.')
  })
})
