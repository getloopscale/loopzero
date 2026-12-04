/**
 * `createSkillLayers`: skill roots with precedence, refreshed from disk on every call, inline skills a
 * folder skill shadows, the legacy binary gate, and a `skill_read` that serves only what is offered.
 */
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { Skill, type InlineSkill } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createLegacySkillBinaries,
  type LegacySkillBinaries,
  type LegacySkillWarning,
} from '../../src/skill-layers/legacy-skill-binaries.js'
import { createSkillLayers } from '../../src/skill-layers/skill-layers.js'

function root(files: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'skill-layers-'))
  for (const [name, text] of Object.entries(files)) addSkill(dir, name, text)
  return dir
}

function addSkill(dir: string, name: string, text: string): void {
  mkdirSync(join(dir, name), { recursive: true })
  writeFileSync(join(dir, name, 'SKILL.md'), text)
}

function skillText(name: string, body: string, extra = ''): string {
  return `---\nname: ${name}\ndescription: ${name} from ${body}\n${extra}---\n${body}\n`
}

/** Built with the SDK's own builder, so the fixture has the shape the SDK hands out. */
function inlineSkill(name: string, instructions: string): InlineSkill {
  return Skill.create({ name, description: `${name} inline`, instructions })
}

const warnings: LegacySkillWarning[] = []
const legacy = (): LegacySkillBinaries =>
  createLegacySkillBinaries({ onWarning: (w) => warnings.push(w) })

/** A directory on PATH holding an executable named `bin`, for the duration of one test. */
function withBin(bin: string): void {
  const dir = mkdtempSync(join(tmpdir(), 'skill-layers-bin-'))
  writeFileSync(join(dir, bin), '#!/bin/sh\n')
  chmodSync(join(dir, bin), 0o755)
  vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH ?? ''}`)
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  warnings.length = 0
})

async function readBody(
  tool: { handler: (input: unknown) => unknown },
  name: string,
): Promise<string> {
  return String(await tool.handler({ name }))
}

describe('createSkillLayers settings', () => {
  it('lists the roots in order, names the first as skillsDir, and merges inline lists with the later winning', () => {
    const layers = createSkillLayers({
      roots: ['/w', '/u'],
      inline: [[inlineSkill('a', 'first'), inlineSkill('b', 'b')], [inlineSkill('a', 'second')]],
      legacy: legacy(),
    })
    expect(layers.settings.bundledDirs).toEqual(['/w', '/u'])
    expect(layers.settings.skillsDir).toBe('/w')
    expect(layers.settings.inline.map((s) => [s.name, s.instructions])).toEqual([
      ['a', 'second'],
      ['b', 'b'],
    ])
  })

  it('has no skillsDir and no inline skills when given no roots and no lists', () => {
    const layers = createSkillLayers({ roots: [], legacy: legacy() })
    expect(layers.settings).toStrictEqual({ bundledDirs: [], inline: [] })
  })
})

describe('createSkillLayers resolve', () => {
  it('lets the first root win a name and a folder skill beat an inline skill of its name', async () => {
    const workspace = root({ dup: skillText('dup', 'WORKSPACE') })
    const user = root({ dup: skillText('dup', 'USER'), shared: skillText('shared', 'FOLDER') })
    const layers = createSkillLayers({
      roots: [workspace, user],
      inline: [[inlineSkill('shared', 'INLINE'), inlineSkill('only-inline', 'X')]],
      legacy: legacy(),
    })
    const settings = await layers.resolve()
    expect(settings.inline.map((s) => s.name)).toEqual(['only-inline'])
    expect(settings.bundledDirs).toEqual([workspace, user])
    expect(settings.enabled).toBeUndefined()
    const read = layers.skillRead() as unknown as { handler: (input: unknown) => unknown }
    expect(await readBody(read, 'dup')).toContain('WORKSPACE')
    expect(await readBody(read, 'shared')).toContain('FOLDER')
  })

  it('puts a legacy requires: skill inline after the other inline skills', async () => {
    const workspace = root({ old: skillText('old', 'OLD', 'requires: layers-legacy-bin\n') })
    const layers = createSkillLayers({
      roots: [workspace],
      inline: [[inlineSkill('mine', 'M')]],
      legacy: legacy(),
    })
    const settings = await layers.resolve()
    expect(settings.inline.map((s) => [s.name, s.requiresBins])).toEqual([
      ['mine', undefined],
      ['old', ['layers-legacy-bin']],
    ])
  })

  it('reads a skill added after the layers were created', async () => {
    const workspace = root()
    const layers = createSkillLayers({ roots: [workspace], legacy: legacy() })
    expect((await layers.readable()).map((s) => s.name)).toEqual([])
    addSkill(workspace, 'late', skillText('late', 'LATE'))
    expect((await layers.readable()).map((s) => s.name)).toEqual(['late'])
  })

  it('reads the project and plugin roots after its own only when project is given', async () => {
    const cwd = root()
    addSkill(join(cwd, '.loopzero', 'skills'), 'from-project', skillText('from-project', 'PROJECT'))
    const workspace = root()
    const without = createSkillLayers({ roots: [workspace], legacy: legacy() })
    expect((await without.resolve()).bundledDirs).toEqual([workspace])
    const withProject = createSkillLayers({
      roots: [workspace],
      project: { cwd },
      legacy: legacy(),
    })
    const dirs = (await withProject.resolve()).bundledDirs
    expect(dirs[0]).toBe(workspace)
    expect(dirs).toContain(join(cwd, '.loopzero', 'skills'))
    expect((await withProject.readable()).map((s) => s.name)).toEqual(['from-project'])
  })

  it('takes the project cwd from process.cwd() at each resolution when none is given', async () => {
    const cwd = root()
    addSkill(join(cwd, '.loopzero', 'skills'), 'here', skillText('here', 'HERE'))
    const layers = createSkillLayers({ roots: [], project: {}, legacy: legacy() })
    vi.spyOn(process, 'cwd').mockReturnValue(cwd)
    expect((await layers.readable()).map((s) => s.name)).toEqual(['here'])
  })

  it('names every other skill in enabled when the legacy adapter withholds one', async () => {
    const workspace = root({ kept: skillText('kept', 'K'), gone: skillText('gone', 'G') })
    const withholding: LegacySkillBinaries = async () => ({
      inline: [inlineSkill('adapted', 'A')],
      withheld: new Set(['gone']),
    })
    const layers = createSkillLayers({
      roots: [workspace],
      inline: [[inlineSkill('mine', 'M')]],
      legacy: withholding,
    })
    const settings = await layers.resolve()
    expect([...(settings.enabled ?? [])].sort((a, b) => a.localeCompare(b))).toEqual([
      'adapted',
      'kept',
      'mine',
    ])
    expect((await layers.readable()).map((s) => s.name).sort((a, b) => a.localeCompare(b))).toEqual(
      ['adapted', 'kept', 'mine'],
    )
  })
})

describe('createSkillLayers disabled', () => {
  it('withholds a switched-off folder, inline or legacy skill from the SDK and from skill_read', async () => {
    const workspace = root({
      kept: skillText('kept', 'K'),
      folder: skillText('folder', 'FOLDER-BODY'),
      old: skillText('old', 'O', 'requires: layers-legacy-off\n'),
    })
    const layers = createSkillLayers({
      roots: [workspace],
      inline: [[inlineSkill('mine', 'MINE-BODY')]],
      legacy: legacy(),
      disabled: () => ['folder', 'mine', 'old'],
    })
    const settings = await layers.resolve()
    expect(settings.enabled).toEqual(['kept'])
    expect(settings.inline).toEqual([])
    expect((await layers.readable()).map((s) => s.name)).toEqual(['kept'])
    const read = layers.skillRead() as unknown as { handler: (input: unknown) => unknown }
    expect(await readBody(read, 'folder')).not.toContain('FOLDER-BODY')
    expect(await readBody(read, 'mine')).not.toContain('MINE-BODY')
  })

  it('reads the switches again at every resolution, so a skill switched back on returns', async () => {
    const workspace = root({ flip: skillText('flip', 'F'), other: skillText('other', 'X') })
    let off: string[] = ['flip']
    const layers = createSkillLayers({ roots: [workspace], legacy: legacy(), disabled: () => off })
    expect((await layers.resolve()).enabled).toEqual(['other'])
    off = []
    expect((await layers.resolve()).enabled).toBeUndefined()
    expect((await layers.readable()).map((s) => s.name).sort((a, b) => a.localeCompare(b))).toEqual(
      ['flip', 'other'],
    )
  })

  it('names no skill in enabled when every skill is switched off', async () => {
    const workspace = root({ only: skillText('only', 'O') })
    const layers = createSkillLayers({
      roots: [workspace],
      legacy: legacy(),
      disabled: () => ['only'],
    })
    expect((await layers.resolve()).enabled).toEqual([])
  })

  it('skips the skill folder of a switched-off plugin bundle when project is on', async () => {
    const cwd = root()
    const plugins = join(cwd, '.loopzero', 'plugins')
    addSkill(join(plugins, 'on-plugin', 'skills'), 'from-on', skillText('from-on', 'ON'))
    addSkill(join(plugins, 'off-plugin', 'skills'), 'from-off', skillText('from-off', 'OFF'))
    writeFileSync(join(plugins, 'on-plugin', 'PLUGIN.md'), '---\nname: on-plugin\n---\n')
    writeFileSync(join(plugins, 'off-plugin', 'PLUGIN.md'), '---\nname: off-plugin\n---\n')
    const layers = createSkillLayers({
      roots: [],
      project: { cwd },
      legacy: legacy(),
      disabledPlugins: () => ['off-plugin'],
    })
    const dirs = (await layers.resolve()).bundledDirs
    expect(dirs).toContain(join(plugins, 'on-plugin', 'skills'))
    expect(dirs).not.toContain(join(plugins, 'off-plugin', 'skills'))
    expect((await layers.readable()).map((s) => s.name)).toEqual(['from-on'])
  })
})

describe('createSkillLayers readable and skill_read', () => {
  it('serves neither a hidden skill nor one whose binary is missing, and serves it once the binary is on PATH', async () => {
    const workspace = root({
      quiet: skillText('quiet', 'Q', 'disable-model-invocation: true\n'),
      needy: skillText('needy', 'NEEDY-BODY', 'requires-bins: layers-needed-bin\n'),
      plain: skillText('plain', 'P'),
    })
    const layers = createSkillLayers({ roots: [workspace], legacy: legacy() })
    expect((await layers.readable()).map((s) => s.name)).toEqual(['plain'])
    const read = layers.skillRead() as unknown as { handler: (input: unknown) => unknown }
    expect(await readBody(read, 'needy')).not.toContain('NEEDY-BODY')
    withBin('layers-needed-bin')
    expect((await layers.readable()).map((s) => s.name).sort((a, b) => a.localeCompare(b))).toEqual(
      ['needy', 'plain'],
    )
    expect(await readBody(read, 'needy')).toContain('NEEDY-BODY')
  })

  it('serves an inline skill over a discovered one of its name', async () => {
    const workspace = root({ old: skillText('old', 'OLD-BODY', 'requires: layers-legacy-two\n') })
    const layers = createSkillLayers({ roots: [workspace], legacy: legacy() })
    expect(await layers.readable()).toEqual([])
    withBin('layers-legacy-two')
    const served = await layers.readable()
    expect(served).toHaveLength(1)
    expect(served[0]).toMatchObject({
      name: 'old',
      instructions: 'OLD-BODY',
      requiresBins: ['layers-legacy-two'],
    })
  })

  it('names its tool skill_read', () => {
    const layers = createSkillLayers({ roots: [], legacy: legacy() })
    expect(layers.skillRead().name).toBe('skill_read')
  })
})
