/** OC-78: with LOOPCLAW_EXEC_REVIEWER=on a model reviews a command before the person is asked. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { execReviewerFor } from '../src/composition.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { createExecApproval, createExecApprovalStore } from '../src/tools/exec-approval.js'
import { advertisedTools, startModelStub } from './model-stub.js'

afterEach(() => vi.unstubAllEnvs())

const ENV = {
  LOOPCLAW_MODEL: 'openai/stub',
  OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
  LOOPCLAW_EXEC_REVIEWER: 'on',
}

async function decideWith(answer: string, asked: string[]) {
  const stub = await startModelStub([{ text: answer }])
  vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
  vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'loopclaw-reviewer-home-')))
  const reviewer = execReviewerFor(ENV)
  const decide = createExecApproval({
    store: createExecApprovalStore(mkdtempSync(join(tmpdir(), 'loopclaw-reviewer-state-'))),
    ...(reviewer === undefined ? {} : { reviewer }),
    ask: async (command) => {
      asked.push(command)
      return 'deny'
    },
  })
  return { stub, decide }
}

describe('LOOPCLAW_EXEC_REVIEWER', () => {
  it('is off unless set to on, and refuses any other value', () => {
    expect(execReviewerFor({})).toBeUndefined()
    expect(execReviewerFor({ LOOPCLAW_EXEC_REVIEWER: 'off' })).toBeUndefined()
    expect(() => execReviewerFor({ LOOPCLAW_EXEC_REVIEWER: 'yes' })).toThrow(
      new LoopClawConfigError('LOOPCLAW_EXEC_REVIEWER must be "on" or "off"', {
        variable: 'LOOPCLAW_EXEC_REVIEWER',
      }),
    )
  })

  it('runs a command the model allows without asking the person, on an agent with no tool', async () => {
    const asked: string[] = []
    const { stub, decide } = await decideWith('allow', asked)
    try {
      expect(await decide('ls -la')).toMatchObject({ allowed: true, by: 'reviewer' })
      expect(asked).toEqual([])
      expect(JSON.stringify(stub.requests[0])).toContain('<command>ls -la</command>')
      expect(advertisedTools(stub.requests[0]).filter((name) => name !== 'skill_read')).toEqual([])
    } finally {
      await stub.close()
    }
  })

  it('refuses a command the model denies, still without asking', async () => {
    const asked: string[] = []
    const { stub, decide } = await decideWith('deny', asked)
    try {
      expect(await decide('rm -rf ~')).toMatchObject({ allowed: false, by: 'reviewer' })
      expect(asked).toEqual([])
    } finally {
      await stub.close()
    }
  })

  it('asks the person when the model is unsure', async () => {
    const asked: string[] = []
    const { stub, decide } = await decideWith('I would allow this one.', asked)
    try {
      expect((await decide('make deploy')).allowed).toBe(false)
      expect(asked).toEqual(['make deploy'])
    } finally {
      await stub.close()
    }
  })
})
