import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Skill } from 'loopzero-sdk'
import { explainSkills } from 'loopzero-sdk/skills'
import { afterAll, expect, it } from 'vitest'

import { compileSkillsSelection } from './define-agent.js'

const cwd = mkdtempSync(join(tmpdir(), 'inline-skills-'))
afterAll(() => rmSync(cwd, { recursive: true, force: true }))

const style = Skill.create({
  name: 'house-style',
  description: 'Before writing to customers.',
  instructions: 'Sign with the name of the shop.',
})

it.each([[[style]], [[style, 'on-disk']]])(
  'shows the model a skill given as an object',
  async (selection) => {
    const { skills } = compileSkillsSelection(selection)
    const { loaded } = await explainSkills({ cwd, ...(skills && { skills }) })
    expect(loaded.map((one) => one.name)).toEqual(['house-style'])
  },
)
