import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createAgentRouter, readAgentRouter } from '../src/routing/routing-env.js'
import { createWorktreeRunner } from '../src/routing/task-worktree.js'

const config = {
  defaultAgent: 'main',
  agents: [
    { id: 'main', workspace: '/w/main' },
    { id: 'work', workspace: '/w/work' },
    { id: 'family', workspace: '/w/family' },
  ],
  routes: [
    { agent: 'work', platform: 'slack' },
    { agent: 'family', platform: 'slack', peer: 'mom' },
  ],
}

describe('agent routing', () => {
  it('routes a message to the configured agent by rule, most specific first', () => {
    const router = createAgentRouter(config)
    expect(router.route({ platform: 'slack', peer: 'bob' }).id).toBe('work')
    expect(router.route({ platform: 'slack', peer: 'mom' })).toEqual({ id: 'family', workspace: '/w/family' })
    expect(router.route({ platform: 'telegram', peer: 'mom' }).id).toBe('main')
  })

  it('rejects a rule that names an unconfigured agent', () => {
    expect(() => createAgentRouter({ ...config, routes: [{ agent: 'ghost', platform: 'x' }] })).toThrow(/ghost/)
  })

  it('answers a group message with the agent its channel route names, whoever writes in it (OC-81)', () => {
    const router = createAgentRouter({ ...config, channelRoutes: [{ agent: 'family', platform: 'slack', peer: 'C-home' }] })
    expect(router.route({ platform: 'slack', peer: 'bob', channel: { id: 'C-home', type: 'group' } }).id).toBe('family')
    expect(router.route({ platform: 'slack', peer: 'bob', channel: { id: 'C-other', type: 'group' } }).id).toBe('work')
  })

  it('leaves a direct message to the sender routes even when its channel id matches a channel route', () => {
    const router = createAgentRouter({ ...config, channelRoutes: [{ agent: 'family', platform: 'slack', peer: 'D-1' }] })
    expect(router.route({ platform: 'slack', peer: 'bob', channel: { id: 'D-1', type: 'dm' } }).id).toBe('work')
  })

  it('rejects a channel route that names an unconfigured agent', () => {
    expect(() => createAgentRouter({ ...config, channelRoutes: [{ agent: 'ghost', platform: 'slack', peer: 'C' }] })).toThrow(/unconfigured agent: ghost/)
  })

  it('reads <platform>#<channel>=<agent> from LOOPCLAW_ROUTES and refuses one without a channel', () => {
    const env = { LOOPCLAW_AGENTS: 'family=/w/family', LOOPCLAW_ROUTES: 'discord#123=family' }
    const router = readAgentRouter(env, '/w/main')!
    expect(router.route({ platform: 'discord', peer: 'u', channel: { id: '123', type: 'group' } }).id).toBe('family')
    expect(router.route({ platform: 'discord', peer: 'u', channel: { id: '123', type: 'dm' } }).id).toBe('main')
    expect(() => readAgentRouter({ ...env, LOOPCLAW_ROUTES: 'discord#=family' }, '/w/main')).toThrow(/<platform>#<channel>=<agent>/)
  })
})

describe('delegated task worktrees', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  function repo(): { repo: string; root: string } {
    const base = mkdtempSync(join(tmpdir(), 'wt-'))
    dirs.push(base)
    const dir = join(base, 'repo')
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'pipe' })
    execFileSync('git', ['init', '-q', dir])
    writeFileSync(join(dir, 'a.txt'), 'a')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    return { repo: dir, root: join(base, 'trees') }
  }

  it('runs a delegated task in its own worktree and removes it afterwards', async () => {
    const runner = createWorktreeRunner(repo())
    const seen: string[] = []
    const work = async (path: string) => {
      seen.push(path)
      expect(existsSync(join(path, 'a.txt'))).toBe(true)
      writeFileSync(join(path, 'b.txt'), 'b')
      return path
    }
    const [one, two] = await Promise.all([
      runner.run({ id: 't1', work: (w) => work(w.path) }),
      runner.run({ id: 't2', work: (w) => work(w.path) }),
    ])
    expect(one).not.toBe(two)
    expect(existsSync(one)).toBe(false)
  })

  it('cleans up when the task fails and refuses an unsafe id', async () => {
    const runner = createWorktreeRunner(repo())
    let path = ''
    await expect(
      runner.run({ id: 'bad', work: async (w) => { path = w.path; throw new Error('boom') } }),
    ).rejects.toThrow('boom')
    expect(existsSync(path)).toBe(false)
    await expect(runner.run({ id: '../x', work: async () => 1 })).rejects.toThrow(/invalid task id/)
  })

  it('rejects an unsafe task id before any git call', async () => {
    // Neither path is a git repository, so a git call would fail with git's own error, not the id's.
    const base = mkdtempSync(join(tmpdir(), 'wt-'))
    dirs.push(base)
    const runner = createWorktreeRunner({ repo: join(base, 'missing'), root: join(base, 'trees') })
    let worked = false
    for (const id of ['../x', 'a/b', '-rf', '', 'a..b/c']) {
      await expect(runner.run({ id, work: async () => { worked = true } })).rejects.toThrow(/invalid task id/)
    }
    expect(worked).toBe(false)
    for (const id of ['../x', 'a/b', '-rf', 'a..b']) {
      await expect(runner.remove(id)).rejects.toThrow(`unsafe task id: ${id}`)
    }
    expect(existsSync(join(base, 'trees'))).toBe(false)
  })

  it('keeps a successful kept task until remove, and can keep its branch', async () => {
    const dirs_ = repo()
    const runner = createWorktreeRunner(dirs_)
    const kept = await runner.run({ id: 'k1', keep: true, work: async (w) => w })
    expect(existsSync(kept.path)).toBe(true)
    const branches = () => execFileSync('git', ['-C', dirs_.repo, 'branch', '--list', 'task/k1']).toString()
    expect(branches()).toContain('task/k1')
    await runner.remove('k1', true)
    expect(existsSync(kept.path)).toBe(false)
    expect(branches()).toContain('task/k1')
    await expect(runner.remove('../x')).rejects.toThrow(/unsafe/)
  })
})
