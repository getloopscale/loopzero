import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { creativeSkillsDir } from '../../src/creative/creative-skills.js'

const scripts = join(creativeSkillsDir(), 'create-template', 'scripts')
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workspace(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'template-')))
  roots.push(dir)
  writeFileSync(join(dir, 'SOUL.md'), 'You write cited research briefs.\n')
  writeFileSync(join(dir, 'USER.md'), 'The owner is Ana.\n')
  writeFileSync(join(dir, 'IDENTITY.md'), 'Name: Scout\nAvatar: avatars/scout.svg\n')
  mkdirSync(join(dir, 'avatars'))
  writeFileSync(join(dir, 'avatars', 'scout.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  mkdirSync(join(dir, 'skills', 'cite'), { recursive: true })
  writeFileSync(
    join(dir, 'skills', 'cite', 'SKILL.md'),
    '---\nname: cite\ndescription: Cite every claim.\n---\nLink each claim.\n',
  )
  return dir
}

function node(
  script: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: 'utf8' })
  return { status: run.status, stdout: run.stdout, stderr: run.stderr }
}

const proposal = (extra: Record<string, unknown> = {}) => ({
  name: 'research_brief',
  description: 'Turn a question and sources into a cited brief.',
  version: '0.1.0',
  avatar: 'avatars/scout.svg',
  scope: {
    input: 'A question.',
    job: 'Compare evidence.',
    output: 'A brief.',
    authority: 'Read sources only.',
  },
  soul: 'Start with primary sources.\n',
  files: [
    {
      path: 'skills/cite/SKILL.md',
      content: '---\nname: cite\ndescription: Cite every claim.\n---\nLink each claim.\n',
    },
  ],
  ...extra,
})

describe('the create-template scripts', () => {
  it('inventories portable and private files, skills and the avatar, and starts a draft', () => {
    const dir = workspace()
    const run = node('inventory.mjs', [dir, '--agent', 'main', '--json'])
    expect(run.status).toBe(0)
    const inventory = JSON.parse(run.stdout) as Record<string, unknown>
    expect(inventory).toMatchObject({
      agentId: 'main',
      portableFiles: [{ path: 'SOUL.md' }, { path: 'IDENTITY.md' }],
      privateFiles: ['USER.md'],
      skills: [{ name: 'cite', description: 'Cite every claim.', path: 'skills/cite' }],
      avatar: 'avatars/scout.svg',
      warnings: [],
    })
    expect(inventory.draftId).toMatch(/^[a-f0-9-]{36}$/)
    expect(existsSync(join(dir, '.loopzero', 'template-drafts', String(inventory.draftId)))).toBe(
      true,
    )
  })

  it('builds a package with agent.json, SOUL.md with its scope, the files and the avatar', () => {
    const dir = workspace()
    const draft = join(dir, 'proposal.json')
    writeFileSync(draft, JSON.stringify(proposal()))
    const out = join(dir, 'package')
    const run = node('build-template.mjs', [draft, '--workspace', dir, '--out', out, '--json'])
    expect(run.stderr).toBe('')
    expect(run.status).toBe(0)
    expect(JSON.parse(readFileSync(join(out, 'agent.json'), 'utf8'))).toMatchObject({
      id: 'research_brief',
      version: '0.1.0',
    })
    expect(readFileSync(join(out, 'SOUL.md'), 'utf8')).toContain('- Authority: Read sources only.')
    expect(existsSync(join(out, 'skills', 'cite', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(out, 'avatars', 'scout.svg'))).toBe(true)
    expect(existsSync(join(out, 'USER.md'))).toBe(false)
  })

  it.each([
    [
      'a credential',
      { soul: 'Use the key sk-abcdefghijklmnopqrstuvwxyz123456.' },
      'shaped like a credential',
    ],
    ['USER.md', { files: [{ path: 'USER.md', content: 'x' }] }, 'reserved or repeated'],
    [
      'a traversing path',
      { files: [{ path: '../x.md', content: 'x' }] },
      'relative path without traversal',
    ],
    ['a hyphenated id', { name: 'research-brief' }, 'name must start with a lowercase letter'],
    ['a loose version', { version: '1' }, 'exact semver'],
  ])('refuses a proposal with %s', (_name, extra, message) => {
    const dir = workspace()
    const draft = join(dir, 'proposal.json')
    writeFileSync(draft, JSON.stringify(proposal(extra)))
    const run = node('build-template.mjs', [
      draft,
      '--workspace',
      dir,
      '--out',
      join(dir, 'package'),
    ])
    expect(run.status).toBe(1)
    expect(run.stderr).toContain(message)
  })
})
