import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { openSessionProjects, SessionError } from '../../src/sessions/index.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const git = (cwd: string, ...args: string[]): string =>
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- test fixture, fixed argv
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  })

/** A real repository with one commit on `main`, an AGENTS.md and an origin URL. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'host-projects-'))
  dirs.push(root)
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'config', 'user.name', 'Test')
  writeFileSync(join(repo, 'AGENTS.md'), 'Run the tests with npm test before you answer.\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-q', '-m', 'first')
  git(repo, 'remote', 'add', 'origin', 'https://example.com/acme/site.git')
  const plain = join(root, 'notes')
  mkdirSync(plain)
  const file = join(root, 'state', 'projects.json')
  const worktreesDir = join(root, 'worktrees')
  const open = () =>
    openSessionProjects({
      projects: [
        { id: 'site', name: 'Acme site', directory: repo },
        { id: 'notes', directory: plain },
      ],
      file,
      worktreesDir,
    })
  return { repo, plain, file, worktreesDir, open }
}

describe('openSessionProjects', () => {
  it('lists the registered projects with their origin', async () => {
    const { open, repo, plain } = fixture()
    expect(await open().list()).toEqual([
      {
        id: 'site',
        name: 'Acme site',
        directory: repo,
        repository: true,
        originUrl: 'https://example.com/acme/site.git',
      },
      { id: 'notes', name: 'notes', directory: plain, repository: false },
    ])
  })

  it('gives a session of a repository its own checkout on its own branch', async () => {
    const { open, repo, worktreesDir } = fixture()
    const binding = await open().move('telegram-dm-42', 'site')
    expect(binding.directory.startsWith(join(worktreesDir, 'site'))).toBe(true)
    expect(binding.branch).toMatch(/^session\/telegram-dm-42-/)
    expect(git(binding.directory, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(binding.branch)
    expect(readFileSync(join(binding.directory, 'AGENTS.md'), 'utf8')).toContain('npm test')
    expect(git(repo, 'worktree', 'list')).toContain(binding.directory)
  })

  it('moves a session only once', async () => {
    const { open } = fixture()
    const projects = open()
    await projects.move('s1', 'notes')
    await expect(projects.move('s1', 'site')).rejects.toMatchObject({ code: 'already_bound' })
  })

  it('refuses an unknown project, naming the registered ones', async () => {
    const { open } = fixture()
    await expect(open().move('s1', 'nope')).rejects.toMatchObject({
      code: 'unknown_project',
      message: expect.stringContaining('registered: site, notes'),
    })
  })

  it('uses a plain directory as it is', async () => {
    const { open, plain } = fixture()
    const binding = await open().move('s1', 'notes')
    expect(binding).toMatchObject({ projectId: 'notes', directory: plain })
    expect(binding.branch).toBeUndefined()
  })

  it('keeps the binding across a reopen and tells the session about the project and its instructions', async () => {
    const { open } = fixture()
    const binding = await open().move('s1', 'site')
    const reopened = open()
    expect(reopened.bindingOf('s1')).toEqual(binding)
    const context = reopened.contextFor('s1')!
    expect(context).toContain('project "Acme site" (id site)')
    expect(context).toContain(binding.directory)
    expect(context).toContain(
      '<project-instructions>\nRun the tests with npm test before you answer.',
    )
    expect(reopened.contextFor('other')).toBeUndefined()
  })

  it('reports a checkout git could not make as git_failed and binds nothing', async () => {
    const { repo, file, worktreesDir } = fixture()
    const failing = openSessionProjects({
      projects: [{ id: 'site', directory: repo }],
      file,
      worktreesDir,
      git: async () => {
        throw Object.assign(new Error('exit 128'), {
          stderr: 'fatal: a branch named x already exists',
        })
      },
    })
    await expect(failing.move('s2', 'site')).rejects.toMatchObject({
      code: 'git_failed',
      message: expect.stringContaining('fatal: a branch named x already exists'),
    })
    expect(failing.bindingOf('s2')).toBeUndefined()
  })

  it.each([
    [[{ id: 'bad id', directory: '/tmp' }], /must be letters/],
    [[{ id: 'a', directory: 'relative' }], /not an absolute path/],
    [[{ id: 'a', directory: '/does/not/exist' }], /not a directory/],
    [
      [
        { id: 'a', directory: '/tmp' },
        { id: 'a', directory: '/tmp' },
      ],
      /registered twice/,
    ],
  ])('refuses the definitions %j', (projects, message) => {
    expect(() =>
      openSessionProjects({ projects, file: '/tmp/unused.json', worktreesDir: '/tmp/unused' }),
    ).toThrow(SessionError)
    expect(() =>
      openSessionProjects({ projects, file: '/tmp/unused.json', worktreesDir: '/tmp/unused' }),
    ).toThrow(message)
  })

  it('makes no checkout directory for a plain project', async () => {
    const { open, worktreesDir } = fixture()
    await open().move('s1', 'notes')
    expect(existsSync(join(worktreesDir, 'notes'))).toBe(false)
  })
})
