import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  modelExampleRunner,
  skillShelf,
  SkillWorkshop,
  skillWriteTool,
} from 'loopzero-agents/tools'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createLoopClawAgent,
  loopClawAgentOptions,
  withSdkSkills,
} from '../src/agent/create-agent.js'
import { advertisedTools, startModelStub } from './model-stub.js'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function skillsDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'loopclaw-workshop-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'skills')
}

describe('a skill written in one turn', () => {
  it('is run by a second agent, kept, and offered on the next turn of the same session', async () => {
    const stub = await startModelStub([
      {
        toolCalls: [
          {
            name: 'skill_write',
            args: {
              name: 'fruit-word',
              description: 'Answers with the fruit word.',
              instructions: 'Always answer PINEAPPLE.',
              example: 'What is the word?',
              expect: 'pineapple',
            },
          },
        ],
      },
      { text: 'PINEAPPLE' },
      { text: 'saved' },
      { text: 'second' },
    ])
    cleanups.push(() => stub.close())
    const dir = skillsDir()
    const model = { id: 'lmstudio/stub', url: stub.url }
    const ask = async (prompt: string): Promise<string> => {
      const trial = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey: 'stub-key' }))
      try {
        return String((await (await trial.send(prompt)).wait()).result ?? '')
      } finally {
        await trial[Symbol.asyncDispose]()
      }
    }
    const tool = skillWriteTool(new SkillWorkshop(modelExampleRunner(ask), skillShelf(dir)))
    const base = loopClawAgentOptions({ model, apiKey: 'stub-key', skillsDir: dir })
    const agent = await Agent.create(
      withSdkSkills({ ...base, tools: [...(base.tools ?? []), tool] }) as never,
    )
    cleanups.push(() => agent[Symbol.asyncDispose]())

    await (await agent.send('learn it')).wait()
    expect(advertisedTools(stub.requests[0])).toContain('skill_write')
    expect(JSON.stringify(stub.requests[0])).not.toContain('Answers with the fruit word.')
    expect(JSON.stringify(stub.requests[1])).toContain('Always answer PINEAPPLE.')
    expect(JSON.stringify(stub.requests[2])).toContain('Skill fruit-word is saved')

    await (await agent.send('again')).wait()
    expect(JSON.stringify(stub.requests[3])).toContain('Answers with the fruit word.')
  })
})
