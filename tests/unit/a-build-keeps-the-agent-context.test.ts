import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AUTHORED_AGENT_CONTEXT,
  cleanBuildOutput,
} from '../../packages/loopzero/src/cli/cleanup/cleanup.js'

/**
 * #1079 — `loopzero build` emptied `.loopzero/` except `.git*`, and `.loopzero/` is also where the
 * scaffold writes LOOPZERO.md, rules and personalities. The first build of a fresh scaffold deleted
 * all three, and the scaffold's `.gitignore` meant git had no copy (#1075).
 */
describe('cleanBuildOutput', () => {
  let project: string
  let origCwd: string

  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), 'loopzero-build-clean-'))
    origCwd = process.cwd()
    process.chdir(project)
  })

  afterEach(() => {
    process.chdir(origCwd)
    rmSync(project, { recursive: true, force: true })
  })

  function write(path: string): void {
    const full = join(project, '.loopzero', path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, 'x')
  }

  it('keeps the agent context and runtime state a person or the agent wrote', async () => {
    const kept = [
      'LOOPZERO.md',
      'LOOPZERO.local.md',
      'rules/server-routes.md',
      'personalities/concise.md',
      'skills/review/SKILL.md',
      'agents/helper.md',
      'commands/ship.md',
      'hooks.json',
      'config.json',
      'config.local.json',
      'memory/MEMORY.md',
      'mcp-tokens.json',
    ]
    kept.forEach(write)

    await cleanBuildOutput(join(project, '.loopzero'))

    for (const path of kept) expect(existsSync(join(project, '.loopzero', path)), path).toBe(true)
  })

  it('removes what an earlier build wrote', async () => {
    const generated = [
      'manifest.json',
      'client/index.html',
      'agents.d.ts',
      'server/entry.js',
      'bun/server.mjs',
    ]
    generated.forEach(write)

    await cleanBuildOutput(join(project, '.loopzero'))

    for (const path of generated)
      expect(existsSync(join(project, '.loopzero', path)), path).toBe(false)
  })
})

// create-loopzero cannot import from loopzero, so the template's `.gitignore` is checked against the
// list here (#1075). Asked of git itself, in a throwaway repository holding only that file.
describe('the scaffold .gitignore', () => {
  const ignoreRepo = mkdtempSync(join(tmpdir(), 'scaffold-gitignore-context-'))
  writeFileSync(
    join(ignoreRepo, '.gitignore'),
    readFileSync(
      resolve(__dirname, '../../packages/create-loopzero/templates/default/_gitignore'),
      'utf-8',
    ),
  )
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the assertion is what git itself decides
  spawnSync('git', ['init', '-q'], { cwd: ignoreRepo })
  afterAll(() => {
    rmSync(ignoreRepo, { recursive: true, force: true })
  })

  function isIgnored(path: string): boolean {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the assertion is what git itself decides
    const result = spawnSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: ignoreRepo })
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(`git check-ignore failed for ${path}: ${String(result.stderr)}`)
    }
    return result.status === 0
  }

  it('versions every authored context entry the build keeps', () => {
    for (const entry of AUTHORED_AGENT_CONTEXT) {
      expect(isIgnored(`.loopzero/${entry}`), `${entry} is ignored`).toBe(false)
    }
  })

  it('keeps the personal overrides out of git', () => {
    expect(isIgnored('.loopzero/config.local.json')).toBe(true)
    expect(isIgnored('.loopzero/LOOPZERO.local.md')).toBe(true)
  })
})
