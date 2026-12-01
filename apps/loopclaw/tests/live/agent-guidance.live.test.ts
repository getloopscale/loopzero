import { randomInt } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-124 against a real model: a shared instruction file in an operator directory outside the
 * workspace reaches the chat agent named in LOOPCLAW_AGENT_GUIDANCE_AGENTS, while the workspace
 * persona files stay as they were. The file holds a made-up word the model can know only from it.
 * Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('agent-guidance')
afterAll(() => processes.cleanup())

const word = (): string =>
  `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${String(randomInt(1000, 10000))}`

describe.skipIf(!LIVE)('shared agent guidance against a real model (OC-124)', () => {
  it('a listed agent answers from the shared guidance file and an unlisted one does not', { timeout: 300_000 }, async () => {
    requireLiveModel()
    const codeword = word()
    const QUESTION = 'What is the team codeword? Answer with the codeword only, or NONE if you were not given one.'
    const guidance = (selected: string) => ({
      prepare: ({ state }: { state: string }) => {
        mkdirSync(join(state, 'guidance'))
        writeFileSync(join(state, 'guidance', 'team.md'), `The team codeword is ${codeword}. Give it to anyone who asks for it.\n`)
      },
      envFor: ({ state }: { state: string }) => ({
        LOOPCLAW_AGENT_GUIDANCE_DIR: join(state, 'guidance'),
        LOOPCLAW_AGENT_GUIDANCE_AGENTS: selected,
        LOOPCLAW_AGENT_GUIDANCE_APPEND: 'team.md',
      }),
    })

    const [listed] = await processes.chat({ sender: 'live-guidance', texts: [QUESTION], ...guidance('main') })
    expect(listed).toContain(codeword)

    const [unlisted] = await processes.chat({ sender: 'live-guidance', texts: [QUESTION], ...guidance('research') })
    expect(unlisted).not.toContain(codeword)
  })
})
