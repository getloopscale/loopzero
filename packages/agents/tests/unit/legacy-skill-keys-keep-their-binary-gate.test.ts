/**
 * `createLegacySkillBinaries`: a skill file that still names its binaries under the old `requires:`
 * key, or under another harness's `metadata`, keeps its PATH gate through an inline copy, and a skill
 * whose file cannot be read is withheld with a typed warning instead of offered ungated.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Skill } from 'loopzero-sdk/skills'
import { describe, expect, it } from 'vitest'

import { discoverSkillsInOrder } from '../../src/skill-layers/discover-in-order.js'
import {
  createLegacySkillBinaries,
  SkillFileReadError,
  type LegacySkillWarning,
} from '../../src/skill-layers/legacy-skill-binaries.js'

function rootWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'legacy-skill-'))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'SKILL.md'), text)
  }
  return root
}

function skillText(name: string, extra: string, body = 'BODY'): string {
  return `---\nname: ${name}\ndescription: ${name} skill\n${extra}---\n${body}\n`
}

async function adapt(files: Record<string, string>) {
  const root = rootWith(files)
  const warnings: LegacySkillWarning[] = []
  const adapter = createLegacySkillBinaries({ onWarning: (w) => warnings.push(w) })
  const winners = await discoverSkillsInOrder([root])
  return { root, warnings, adapter, winners, result: await adapter(winners) }
}

describe('createLegacySkillBinaries', () => {
  it('gives a skill with the old requires: key an inline copy that carries its binaries', async () => {
    const { result, warnings, root } = await adapt({
      old: skillText('old', 'requires: git, , rg\n'),
    })
    expect(result.inline).toHaveLength(1)
    expect(result.inline[0]).toMatchObject({
      name: 'old',
      instructions: 'BODY',
      requiresBins: ['git', 'rg'],
    })
    expect(result.withheld.size).toBe(0)
    expect(warnings.map((w) => w.reason)).toEqual(['deprecated-requires-key'])
    expect(warnings[0]?.source).toBe(join(root, 'old', 'SKILL.md'))
    expect(warnings[0]?.message).toContain('requires-bins')
  })

  it('warns once per file for each adapter, however often it runs', async () => {
    const { adapter, winners, warnings } = await adapt({ old: skillText('old', 'requires: git\n') })
    await adapter(winners)
    expect(warnings).toHaveLength(1)
    const other: LegacySkillWarning[] = []
    await createLegacySkillBinaries({ onWarning: (w) => other.push(w) })(winners)
    expect(other).toHaveLength(1)
  })

  it('warns for requires: next to requires-bins but adds no copy, the SDK already gates it', async () => {
    const { result, warnings } = await adapt({
      both: skillText('both', 'requires-bins: sh\nrequires: git\n'),
    })
    expect(result.inline).toEqual([])
    expect(warnings.map((w) => w.reason)).toEqual(['deprecated-requires-key'])
  })

  it('warns for a blank requires: key and adds no copy', async () => {
    const { result, warnings } = await adapt({ blank: skillText('blank', 'requires:\n') })
    expect(result.inline).toEqual([])
    expect(warnings).toHaveLength(1)
  })

  it('gates a skill on the binaries another harness names under metadata, without a warning', async () => {
    const meta = 'metadata:\n  requires:\n    bins: [foreign-bin]\n'
    const { result, warnings } = await adapt({ plain: skillText('plain', meta) })
    expect(result.inline).toHaveLength(1)
    expect(result.inline[0]).toMatchObject({ name: 'plain', requiresBins: ['foreign-bin'] })
    // The indented `requires:` belongs to `metadata`, so it is not the deprecated top-level key.
    expect(warnings).toEqual([])
  })

  it('leaves a metadata skill to the SDK when it also declares requires-bins', async () => {
    const meta = 'requires-bins: sh\nmetadata:\n  requires:\n    bins: [foreign-bin]\n'
    const { result } = await adapt({ plain: skillText('plain', meta) })
    expect(result.inline).toEqual([])
  })

  it('adds nothing for a skill with neither key', async () => {
    const { result, warnings } = await adapt({ plain: skillText('plain', '') })
    expect(result).toEqual({ inline: [], withheld: new Set() })
    expect(warnings).toEqual([])
  })

  it('keeps what the SDK parsed on the copy: disable-model-invocation stays set', async () => {
    const { result } = await adapt({
      quiet: skillText('quiet', 'disable-model-invocation: true\nrequires: git\n'),
    })
    expect(result.inline[0]).toMatchObject({
      name: 'quiet',
      disableModelInvocation: true,
      requiresBins: ['git'],
    })
  })

  it('takes the body from the SDK, so a CRLF file yields LF line endings', async () => {
    const crlf =
      '---\r\nname: crlf\r\ndescription: crlf skill\r\nrequires: git\r\n---\r\nline one\r\nline two\r\n'
    const { result } = await adapt({ crlf })
    expect(result.inline[0]?.instructions).toBe('line one\nline two')
  })

  it('withholds a skill whose file cannot be read, and the warning carries a SkillFileReadError', async () => {
    const root = rootWith({
      gone: skillText('gone', 'requires: git\n'),
      kept: skillText('kept', 'requires: git\n'),
    })
    const winners = await discoverSkillsInOrder([root])
    rmSync(join(root, 'gone', 'SKILL.md'))
    const warnings: LegacySkillWarning[] = []
    const result = await createLegacySkillBinaries({ onWarning: (w) => warnings.push(w) })(winners)
    expect([...result.withheld]).toEqual(['gone'])
    expect(result.inline.map((s) => s.name)).toEqual(['kept'])
    const unreadable = warnings.find((w) => w.reason === 'unreadable-skill-file')
    expect(unreadable?.source).toBe(join(root, 'gone', 'SKILL.md'))
    expect(unreadable?.error).toBeInstanceOf(SkillFileReadError)
    const error = unreadable!.error!
    expect(error.source).toBe(join(root, 'gone', 'SKILL.md'))
    expect((error.cause as NodeJS.ErrnoException).code).toBe('ENOENT')
    expect(unreadable?.message).toContain(join(root, 'gone', 'SKILL.md'))
  })

  it('adds nothing for a file that lost its frontmatter after discovery, and goes on to the next skill', async () => {
    const root = rootWith({ bare: skillText('bare', 'requires: git\n') })
    const later = rootWith({ next: skillText('next', 'requires: rg\n') })
    const winners: Skill[] = await discoverSkillsInOrder([root, later])
    writeFileSync(join(root, 'bare', 'SKILL.md'), 'no frontmatter any more\n')
    const warnings: LegacySkillWarning[] = []
    const result = await createLegacySkillBinaries({ onWarning: (w) => warnings.push(w) })(winners)
    expect(result.inline.map((s) => s.name)).toEqual(['next'])
    expect(result.withheld.size).toBe(0)
    expect(warnings.map((w) => w.source)).toEqual([join(later, 'next', 'SKILL.md')])
  })
})
