import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  createSkillLibrary,
  createSkillLibraryTool,
  mergeSkillLibraryFiles,
  SkillLibraryError,
  type PersonalSkillLibrary,
} from '../../src/tools/skill-library.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function library(person = 'telegram:alice'): PersonalSkillLibrary {
  const root = mkdtempSync(join(tmpdir(), 'skill-library-'))
  roots.push(root)
  return createSkillLibrary({ root }).forPerson(person)
}

const SKILL =
  '---\nname: anything\ndescription: Summarize a reviewed change list.\n---\nList each change with its reviewer.\n'

async function run(
  tool: ReturnType<typeof createSkillLibraryTool>,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return JSON.parse((await tool.handler(input)) as string) as Record<string, unknown>
}

describe('createSkillLibrary', () => {
  it('publishes a created skill as a SKILL.md folder named by its slug', async () => {
    const mine = library()
    const receipt = await mine.create({
      slug: 'change-summary',
      content: SKILL,
      files: [{ path: 'scripts/run.sh', content: 'echo hi\n', executable: true }],
    })
    expect(receipt).toMatchObject({
      action: 'create',
      slug: 'change-summary',
      revision: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const published = readFileSync(join(mine.skillsDir, 'change-summary', 'SKILL.md'), 'utf8')
    expect(published).toBe(
      '---\nname: change-summary\ndescription: Summarize a reviewed change list.\n---\nList each change with its reviewer.\n',
    )
    expect(
      statSync(join(mine.skillsDir, 'change-summary', 'scripts', 'run.sh')).mode & 0o111,
    ).not.toBe(0)
  })

  it('gives two people separate libraries under the same root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'skill-library-'))
    roots.push(root)
    const libraries = createSkillLibrary({ root })
    const alice = libraries.forPerson('telegram:alice')
    const bob = libraries.forPerson('telegram:bob')
    await alice.create({ slug: 'change-summary', content: SKILL })
    expect(alice.skillsDir).not.toBe(bob.skillsDir)
    expect(await bob.list()).toEqual([])
    expect(alice.skillsDir).not.toContain(':')
  })

  it('refuses an update whose expected revision is not the current one', async () => {
    const mine = library()
    const { skillId } = await mine.create({ slug: 'change-summary', content: SKILL })
    await expect(
      mine.update({ skillId, expectedRevision: 'f'.repeat(64), content: SKILL }),
    ).rejects.toMatchObject({ reason: 'CONFLICT' })
  })

  it('keeps unmentioned support files and their executable flag on update', async () => {
    const mine = library()
    const created = await mine.create({
      slug: 'change-summary',
      content: SKILL,
      files: [
        { path: 'scripts/run.sh', content: 'echo 1\n', executable: true },
        { path: 'references/a.md', content: 'A\n' },
      ],
    })
    const updated = await mine.update({
      skillId: created.skillId,
      expectedRevision: created.revision!,
      files: [{ path: 'scripts/run.sh', content: 'echo 2\n' }],
      deleteFiles: ['references/a.md'],
    })
    const read = await mine.read(created.skillId)
    expect(read.entry.revision).toBe(updated.revision)
    expect(read.files).toEqual([{ path: 'scripts/run.sh', content: 'echo 2\n', executable: true }])
    expect(read.content).toContain('description: Summarize a reviewed change list.')
  })

  it('renames the published folder when the slug changes', async () => {
    const mine = library()
    const created = await mine.create({ slug: 'change-summary', content: SKILL })
    await mine.update({
      skillId: created.skillId,
      expectedRevision: created.revision!,
      slug: 'review-digest',
    })
    expect(existsSync(join(mine.skillsDir, 'change-summary'))).toBe(false)
    expect(readFileSync(join(mine.skillsDir, 'review-digest', 'SKILL.md'), 'utf8')).toContain(
      'name: review-digest',
    )
  })

  it('restores an earlier revision with rollback', async () => {
    const mine = library()
    const created = await mine.create({ slug: 'change-summary', content: SKILL })
    await mine.update({
      skillId: created.skillId,
      expectedRevision: created.revision!,
      content: SKILL.replace('List each change', 'Count the changes'),
    })
    const restored = await mine.rollback({ skillId: created.skillId, revision: created.revision! })
    expect(restored.revision).toBe(created.revision)
    expect(readFileSync(join(mine.skillsDir, 'change-summary', 'SKILL.md'), 'utf8')).toContain(
      'List each change',
    )
    expect((await mine.read(created.skillId)).entry.revisions).toHaveLength(2)
  })

  it('removes the published folder and the entry', async () => {
    const mine = library()
    const created = await mine.create({ slug: 'change-summary', content: SKILL })
    await mine.remove({ skillId: created.skillId })
    expect(existsSync(join(mine.skillsDir, 'change-summary'))).toBe(false)
    expect(await mine.list()).toEqual([])
  })

  it.each([
    ['a slug with capitals', { slug: 'Change', content: SKILL }, 'INVALID_INPUT'],
    ['no description', { slug: 'x', content: '---\nname: x\n---\nDo it.\n' }, 'INVALID_BUNDLE'],
    ['no instructions', { slug: 'x', content: '---\ndescription: d\n---\n' }, 'INVALID_BUNDLE'],
    [
      'a traversing support path',
      { slug: 'x', content: SKILL, files: [{ path: '../escape.sh', content: 'x' }] },
      'INVALID_BUNDLE',
    ],
    [
      'SKILL.md as a support file',
      { slug: 'x', content: SKILL, files: [{ path: 'skill.md', content: 'x' }] },
      'INVALID_BUNDLE',
    ],
  ] as const)('refuses a skill with %s', async (_name, input, reason) => {
    const mine = library()
    await expect(mine.create(input)).rejects.toMatchObject({ reason })
  })

  it('refuses a second skill with a slug already used in the library', async () => {
    const mine = library()
    await mine.create({ slug: 'change-summary', content: SKILL })
    await expect(mine.create({ slug: 'change-summary', content: SKILL })).rejects.toBeInstanceOf(
      SkillLibraryError,
    )
  })
})

describe('mergeSkillLibraryFiles', () => {
  it('refuses to upsert and delete the same path', () => {
    expect(() =>
      mergeSkillLibraryFiles(
        [{ path: 'a.md', content: 'a' }],
        [{ path: 'a.md', content: 'b' }],
        ['a.md'],
      ),
    ).toThrow(/upsert and delete the same path/)
  })
})

describe('the skill_library tool', () => {
  it('creates, lists, reads and updates through its actions', async () => {
    const tool = createSkillLibraryTool(library())
    const created = await run(tool, {
      action: 'create',
      name: 'change-summary',
      proposal_content: SKILL,
    })
    const listed = await run(tool, { action: 'list' })
    expect(listed.entries).toEqual([
      expect.objectContaining({ skillId: created.skillId, slug: 'change-summary' }),
    ])
    const read = await run(tool, { action: 'read', skill_id: created.skillId })
    expect(read).toMatchObject({
      artifactPath: 'SKILL.md',
      contentIncluded: true,
      revision: created.revision,
    })
    const updated = await run(tool, {
      action: 'update',
      skill_id: created.skillId,
      expected_revision: read.revision,
      proposal_content: SKILL.replace('reviewer', 'author'),
    })
    expect(updated.revision).not.toBe(created.revision)
  })

  it('leaves a binary support file out of a read instead of dumping it', async () => {
    const mine = library()
    const { skillId } = await mine.create({
      slug: 'change-summary',
      content: SKILL,
      files: [
        {
          path: 'img.bin',
          content: Buffer.from([0, 255, 1]).toString('base64'),
          encoding: 'base64',
        },
      ],
    })
    const read = await run(createSkillLibraryTool(mine), {
      action: 'read',
      skill_id: skillId,
      artifact_path: 'img.bin',
    })
    expect(read).toMatchObject({ contentIncluded: false, omissionReason: 'binary' })
    expect(read).not.toHaveProperty('content')
  })

  it('refuses an update without expected_revision', async () => {
    const tool = createSkillLibraryTool(library())
    const created = await run(tool, {
      action: 'create',
      name: 'change-summary',
      proposal_content: SKILL,
    })
    await expect(
      tool.handler({ action: 'update', skill_id: created.skillId, proposal_content: SKILL }),
    ).rejects.toThrow(/update needs expected_revision/)
  })
})
