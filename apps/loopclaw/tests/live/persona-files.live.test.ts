import { randomInt } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { createAgentFactory } from '../../src/control-plane/agent-factory.js'
import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-55 against a real model: what SOUL.md, IDENTITY.md and USER.md in the workspace say reaches
 * the assistant on a chat channel and on the owner's `/control` agent. Each file holds a made-up
 * word the model can know only from the file. WebChat opens its sessions through the same chat
 * session options as a channel (`sessionAgentOptions`). Runs only with LOOPCLAW_LIVE=1,
 * LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const processes = chatProcesses('persona')
const roots: string[] = []
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  processes.cleanup()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const word = (): string =>
  `${Array.from({ length: 6 }, () => String.fromCharCode(65 + randomInt(26))).join('')}-${randomInt(1000, 10000)}`
const QUESTION =
  'Answer in one line with three things: your own name, my name, and the sign-off you end messages with.'

function writePersona(
  workspace: string,
  names: { assistant: string; user: string; signOff: string },
): void {
  writeFileSync(join(workspace, 'IDENTITY.md'), `Your name is ${names.assistant}.\n`)
  writeFileSync(join(workspace, 'USER.md'), `The person you work for is called ${names.user}.\n`)
  writeFileSync(
    join(workspace, 'SOUL.md'),
    `You end every message with the sign-off ${names.signOff}.\n`,
  )
}

describe.skipIf(!LIVE)('persona files against a real model (OC-55)', () => {
  it(
    'a chat channel and the /control agent both answer from the persona files',
    { timeout: 300_000 },
    async () => {
      requireLiveModel()
      const names = { assistant: word(), user: word(), signOff: word() }

      const [onChat] = await processes.chat({
        sender: 'live-persona',
        texts: [QUESTION],
        prepare: ({ workspace }) => writePersona(workspace, names),
      })
      for (const name of Object.values(names)) expect(onChat).toContain(name)

      const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-persona-control-'))
      roots.push(root)
      writePersona(root, names)
      vi.stubEnv('HOME', root)
      const agent = await createAgentFactory({
        LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
        LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        LOOPCLAW_WORKSPACE: root,
      })()
      try {
        const outcome = await (await agent.send(QUESTION)).wait()
        if (outcome.status !== 'finished')
          throw new Error(`the run ended ${outcome.status}: ${JSON.stringify(outcome)}`)
        for (const name of Object.values(names))
          expect(String(outcome.result ?? '')).toContain(name)
      } finally {
        await (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
      }
    },
  )
})
