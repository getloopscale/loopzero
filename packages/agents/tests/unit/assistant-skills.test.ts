import { describe, expect, it } from 'vitest'

import { assistantSkills } from '../../src/tools-entry.js'

describe('assistantSkills', () => {
  const skills = assistantSkills()

  it('offers sixteen skills with distinct kebab-case names', () => {
    const names = skills.map((skill) => skill.name)
    expect(names).toHaveLength(16)
    expect(new Set(names).size).toBe(16)
    expect(names.filter((name) => !/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name))).toEqual([])
  })

  it('gives each skill a one-line description and instructions that name a command', () => {
    for (const skill of skills) {
      expect(skill.description, skill.name).toMatch(/^[A-Z][^\n]{20,160}\.$/)
      expect(skill.instructions.length, skill.name).toBeGreaterThan(120)
    }
  })

  it('gates a skill on the program its instructions run', () => {
    const gate = Object.fromEntries(skills.map((skill) => [skill.name, skill.requiresBins ?? []]))
    expect(gate).toMatchObject({
      github: ['gh'],
      tmux: ['tmux'],
      weather: ['curl'],
      'one-password': ['op'],
      'summarize-text': [],
    })
    for (const skill of skills) {
      for (const bin of skill.requiresBins ?? [])
        expect(skill.instructions, skill.name).toContain(`\`${bin} `)
    }
  })

  it('returns a fresh list each call, so a caller may change its copy', () => {
    assistantSkills().pop()
    expect(assistantSkills()).toHaveLength(16)
  })
})
