/**
 * The second read in `createLegacySkillBinaries` (the body, through the SDK's `loadSkillInstructions`)
 * fails closed like the first: the skill is withheld and the warning carries a `SkillFileReadError`.
 * The SDK call is made to fail here because a file that vanishes between two reads cannot be staged.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type * as SdkSkills from 'loopzero-sdk/skills'
import { describe, expect, it, vi } from 'vitest'

const loadFailure = Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })

vi.mock('loopzero-sdk/skills', async (importOriginal) => {
  const real = await importOriginal<typeof SdkSkills>()
  const loadSkillInstructions: typeof real.loadSkillInstructions = async () => {
    throw loadFailure
  }
  return { ...real, loadSkillInstructions }
})

const { discoverSkillsInOrder } = await import('../../src/skill-layers/discover-in-order.js')
const { createLegacySkillBinaries, SkillFileReadError } =
  await import('../../src/skill-layers/legacy-skill-binaries.js')

describe('createLegacySkillBinaries body load', () => {
  it('withholds a legacy skill whose body the SDK cannot load', async () => {
    const root = mkdtempSync(join(tmpdir(), 'legacy-body-'))
    mkdirSync(join(root, 'old'))
    writeFileSync(
      join(root, 'old', 'SKILL.md'),
      '---\nname: old\ndescription: old\nrequires: git\n---\nbody\n',
    )
    const warnings: Array<{ reason: string; error?: unknown }> = []
    const result = await createLegacySkillBinaries({ onWarning: (w) => warnings.push(w) })(
      await discoverSkillsInOrder([root]),
    )
    expect([...result.withheld]).toEqual(['old'])
    expect(result.inline).toEqual([])
    const unreadable = warnings.find((w) => w.reason === 'unreadable-skill-file')
    expect(unreadable?.error).toBeInstanceOf(SkillFileReadError)
    expect((unreadable?.error as Error).cause).toBe(loadFailure)
  })
})
