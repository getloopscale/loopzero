/**
 * `isSkillDisclosed` (the one disclosure rule every `skill_read` here applies) and
 * `discoverSkillsInOrder` (root precedence over the SDK's own discovery).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { discoverSkillsInOrder } from '../../src/skill-layers/discover-in-order.js'
import { isSkillDisclosed } from '../../src/skill-layers/skill-disclosure.js'

const onPath = (present: readonly string[]) => (bin: string) => present.includes(bin)

describe('isSkillDisclosed', () => {
  it('discloses a skill with no flags', () => {
    expect(isSkillDisclosed({}, onPath([]))).toBe(true)
  })

  it('hides a skill marked disable-model-invocation', () => {
    expect(isSkillDisclosed({ disableModelInvocation: true }, onPath([]))).toBe(false)
  })

  it('discloses a skill explicitly marked disable-model-invocation: false', () => {
    expect(isSkillDisclosed({ disableModelInvocation: false }, onPath([]))).toBe(true)
  })

  it('hides a skill while any binary it requires is missing', () => {
    expect(isSkillDisclosed({ requiresBins: ['git', 'rg'] }, onPath(['git']))).toBe(false)
  })

  it('discloses a skill once every binary it requires is on PATH', () => {
    expect(isSkillDisclosed({ requiresBins: ['git', 'rg'] }, onPath(['git', 'rg']))).toBe(true)
  })

  it('uses the SDK PATH lookup by default, which refuses a name holding a path separator', () => {
    expect(isSkillDisclosed({ requiresBins: ['../../bin/sh'] })).toBe(false)
    expect(isSkillDisclosed({ requiresBins: ['sh'] })).toBe(true)
  })
})

describe('discoverSkillsInOrder', () => {
  function rootWith(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'discover-order-'))
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(dir, name))
      writeFileSync(join(dir, name, 'SKILL.md'), text)
    }
    return dir
  }
  const valid = (name: string, from: string) =>
    `---\nname: ${name}\ndescription: ${from}\n---\nbody\n`

  it('keeps the first root to hold a name', async () => {
    const first = rootWith({ dup: valid('dup', 'first') })
    const second = rootWith({ dup: valid('dup', 'second'), other: valid('other', 'second') })
    const found = await discoverSkillsInOrder([first, second])
    expect(found.map((s) => [s.name, s.description])).toEqual([
      ['dup', 'first'],
      ['other', 'second'],
    ])
  })

  it('lets a later root supply a name whose first copy the SDK rejected', async () => {
    const first = rootWith({ dup: '---\nname: dup\n---\nno description\n' })
    const second = rootWith({ dup: valid('dup', 'second') })
    const found = await discoverSkillsInOrder([first, second])
    expect(found.map((s) => s.description)).toEqual(['second'])
  })

  it('returns nothing for a missing root', async () => {
    expect(await discoverSkillsInOrder([join(tmpdir(), 'no-such-skill-root-xyz')])).toEqual([])
  })
})
