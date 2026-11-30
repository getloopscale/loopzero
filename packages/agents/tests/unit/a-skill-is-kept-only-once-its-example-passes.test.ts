import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  type ExampleRunner,
  learnPrompt,
  modelExampleRunner,
  skillShelf,
  SkillWorkshop,
  skillWriteTool,
} from '../../src/tools/skill-workshop.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function skillsDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'loopzero-workshop-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return join(root, 'skills')
}

const runner: ExampleRunner = async (draft) => ({
  passed: draft.example === 'echo ok',
  output: `ran ${draft.example}`,
})
const draft = (name: string, example: string, expected = 'ok') => ({
  name,
  description: `${name}: a skill`,
  instructions: 'do it',
  example,
  expect: expected,
})

describe('SkillWorkshop', () => {
  it('keeps only the skill whose example passes, as a folder the skill list reads', async () => {
    const dir = skillsDir()
    const shop = new SkillWorkshop(runner, skillShelf(dir))
    expect((await shop.author(draft('good', 'echo ok'))).state).toBe('active')
    expect(await shop.author(draft('bad', 'echo no'))).toEqual({
      name: 'bad',
      state: 'inactive',
      reason: 'ran echo no',
    })
    expect(readFileSync(join(dir, 'good', 'SKILL.md'), 'utf8')).toBe(
      '---\nname: good\ndescription: "good: a skill"\n---\ndo it\n',
    )
    expect(existsSync(join(dir, 'bad'))).toBe(false)
    expect(shop.status('bad')?.reason).toBe('ran echo no')
  })

  it('keeps nothing when the example throws, is missing, has no expected text or the name is invalid', async () => {
    const dir = skillsDir()
    const shop = new SkillWorkshop(async () => {
      throw new Error('boom')
    }, skillShelf(dir))
    expect((await shop.author(draft('t', 'x'))).reason).toBe('example threw: boom')
    expect((await shop.author(draft('e', '  '))).reason).toBe('no example')
    expect((await shop.author(draft('n', 'x', ' '))).reason).toBe('no expected text')
    expect((await shop.author(draft('../escape', 'x'))).reason).toMatch(/^invalid skill: /)
    expect(existsSync(dir)).toBe(false)
  })

  it('removes a skill it wrote when the skill is written again with a failing example', async () => {
    const dir = skillsDir()
    const shop = new SkillWorkshop(runner, skillShelf(dir))
    await shop.author(draft('s', 'echo ok'))
    expect(existsSync(join(dir, 's', 'SKILL.md'))).toBe(true)
    expect((await shop.author(draft('s', 'echo no'))).state).toBe('inactive')
    expect(existsSync(join(dir, 's'))).toBe(false)
  })

  it('never replaces or removes a skill of the same name that was installed by other means', async () => {
    const dir = skillsDir()
    mkdirSync(join(dir, 'installed'), { recursive: true })
    writeFileSync(
      join(dir, 'installed', 'SKILL.md'),
      '---\nname: installed\ndescription: From the registry.\n---\nORIGINAL\n',
    )
    const shop = new SkillWorkshop(runner, skillShelf(dir))
    expect((await shop.author(draft('installed', 'echo ok'))).reason).toMatch(
      /installed and was not written here/,
    )
    expect((await shop.author(draft('installed', 'echo no'))).state).toBe('inactive')
    expect(readFileSync(join(dir, 'installed', 'SKILL.md'), 'utf8')).toContain('ORIGINAL')
  })
})

describe('the model runner and the tool', () => {
  it('passes an example whose answer contains the expected text, whatever its case', async () => {
    const prompts: string[] = []
    const run = modelExampleRunner(async (prompt) => {
      prompts.push(prompt)
      return 'The code word is PINEAPPLE.'
    })
    expect(await run(draft('fruit', 'what is the word?', 'pineapple'))).toEqual({ passed: true })
    expect(prompts[0]).toContain('<instructions>\ndo it\n</instructions>')
    expect(prompts[0]).not.toContain('fruit')
    expect(prompts[0]).toContain('Request: what is the word?')
    const failed = await run(draft('fruit', 'what is the word?', 'mango'))
    expect(failed.passed).toBe(false)
    expect(failed.output).toBe(
      'the answer to the example did not contain "mango"; it was: The code word is PINEAPPLE.',
    )
  })

  it('tells the model whether the skill was saved, and reports each kept skill', async () => {
    const kept: string[] = []
    const tool = skillWriteTool(new SkillWorkshop(runner, skillShelf(skillsDir())), (name) =>
      kept.push(name),
    )
    expect(await tool.handler({ ...draft('good', 'echo ok') })).toBe(
      'Skill good is saved: its example passed. It is offered from the next turn on.',
    )
    expect(await tool.handler({ ...draft('bad', 'echo no') })).toBe(
      'Skill bad was not saved: ran echo no.',
    )
    expect(await tool.handler({ name: 'half' })).toMatch(
      /^Skill half was not saved: invalid skill: .*description/,
    )
    expect(kept).toEqual(['good'])
  })

  it('writes the /learn prompt around what the person named, or the conversation when they named nothing', () => {
    expect(learnPrompt('filing an expense report')).toContain(
      'Write a skill for filing an expense report,',
    )
    expect(learnPrompt('')).toContain('Write a skill for what you did in this conversation,')
    expect(learnPrompt('')).toContain('skill_write')
  })
})
