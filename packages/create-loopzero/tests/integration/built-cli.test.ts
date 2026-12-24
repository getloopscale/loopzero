import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Regression guard for the ESM `__dirname` bug (create-loopzero 1.1.0–1.2.0). Every OTHER test imports the
 * SOURCE (`scaffold`, `applySurface`) and runs it under vitest, where `__dirname` is a provided global — so
 * a bare `__dirname` in `scaffold-surface.ts` passed every unit test yet crashed the PUBLISHED ESM bundle
 * with `__dirname is not defined` the moment a user ran `npx create-loopzero --surface tui` for real.
 *
 * This suite runs the BUILT bundle (`dist/cli.js`) exactly as a user would, catching that whole class of
 * "works from source, broken when bundled" bug. It skips (not fails) when the bundle hasn't been built.
 */
const CLI = resolve(fileURLToPath(new URL('../../dist/cli.js', import.meta.url)))
const hasBundle = existsSync(CLI)

describe.skipIf(!hasBundle)('built CLI (dist/cli.js) — runs as a published binary', () => {
  let workDir: string

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'clz-built-cli-'))
  })
  afterAll(() => {
    if (workDir !== undefined) rmSync(workDir, { recursive: true, force: true })
  })

  /**
   * Run the built CLI in an isolated dir; throws on non-zero exit — that IS the assertion. `--skip-install`
   * keeps it fast + deterministic: the `__dirname` crash we guard against happens during SCAFFOLD, before any
   * package install, so we don't pay for (or flake on) a real `npm install` here.
   */
  function runCli(name: string, ...args: string[]): void {
    execFileSync(process.execPath, [CLI, name, '--yes', '--skip-install', ...args], {
      cwd: workDir,
      stdio: 'pipe',
      encoding: 'utf-8',
    })
  }

  it('scaffolds a --surface=tui app without a __dirname crash', () => {
    expect(() => runCli('tui-app', '--surface=tui')).not.toThrow()
    const dir = join(workDir, 'tui-app')
    expect(existsSync(join(dir, 'tui/App.tsx'))).toBe(true)
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as {
      dependencies: Record<string, string>
    }
    expect(pkg.dependencies['loopzero-tui']).toBeDefined()
  })

  it('scaffolds a --surface=desktop app without a __dirname crash', () => {
    expect(() => runCli('desk-app', '--surface=desktop')).not.toThrow()
    const dir = join(workDir, 'desk-app')
    expect(existsSync(join(dir, 'frontend/src/App.tsx'))).toBe(true)
    expect(existsSync(join(dir, 'sidecar/sidecar.ts'))).toBe(true)
  })

  /** The version numbers of `^1.2.3` or of the floor of `>=1.2.3 <2.0.0`. */
  function floorOf(range: string | undefined): [number, number, number] {
    const [, major, minor, patch] = /^(?:\^|>=)(\d+)\.(\d+)\.(\d+)/.exec(range ?? '') ?? []
    if (patch === undefined) throw new Error(`no version floor in '${range ?? ''}'`)
    return [Number(major), Number(minor), Number(patch)]
  }

  // A caret on 0.x stays inside its minor, so a pin below the peer floor of `loopzero` names no
  // version npm can install beside it, and `npm install` stops with ERESOLVE.
  it.each([
    ['the default template', []],
    ['--preset=bot', ['--preset=bot']],
    ['--preset=daemon', ['--preset=daemon']],
    ['--preset=assistant', ['--preset=assistant']],
  ])('pins a loopzero-sdk that loopzero accepts in %s', (_label, args) => {
    const name = `sdk-pin-${args.join('').replace(/\W+/g, '') || 'default'}`
    runCli(name, ...args)
    const app = JSON.parse(readFileSync(join(workDir, name, 'package.json'), 'utf-8')) as {
      dependencies: Record<string, string>
    }
    const loopzero = JSON.parse(
      readFileSync(new URL('../../../loopzero/package.json', import.meta.url), 'utf-8'),
    ) as { peerDependencies: Record<string, string> }
    expect(floorOf(app.dependencies['loopzero-sdk'])).toEqual(
      floorOf(loopzero.peerDependencies['loopzero-sdk']),
    )
  })

  it('refuses --bare combined with --surface=cli', () => {
    let stderr = ''
    let status: number | null = 0
    try {
      runCli('bare-cli', '--surface=cli', '--bare')
    } catch (e) {
      const err = e as { stderr?: string; status?: number | null }
      stderr = err.stderr ?? ''
      status = err.status ?? null
    }
    expect(status).toBe(1)
    expect(stderr).toContain('--bare cannot be combined with --surface=cli')
    expect(existsSync(join(workDir, 'bare-cli'))).toBe(false)
  })
})

describe.skipIf(!hasBundle)('built CLI --preset=daemon', () => {
  it('scaffolds the daemon template and refuses incompatible flags before writing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clz-built-daemon-'))
    try {
      execFileSync(
        process.execPath,
        [CLI, 'd', '--preset=daemon', '--skip-install', '--disable-git'],
        { cwd: dir, stdio: 'pipe' },
      )
      expect(existsSync(join(dir, 'd/main.mjs'))).toBe(true)
      const bad = spawnSync(process.execPath, [CLI, 'e', '--preset=daemon', '--bare'], {
        cwd: dir,
        encoding: 'utf-8',
      })
      expect(bad.status).toBe(1)
      expect(bad.stderr).toContain('--bare')
      expect(existsSync(join(dir, 'e'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

/**
 * A coding agent runs the generator with no terminal attached. It used to print the first question,
 * read the end of input as no answer, create nothing and exit 0, so the caller saw success and an
 * empty directory.
 */
describe.skipIf(!hasBundle)('built CLI with no terminal and no --yes', () => {
  let workDir: string

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'clz-no-terminal-'))
  })
  afterAll(() => {
    if (workDir !== undefined) rmSync(workDir, { recursive: true, force: true })
  })

  it('creates the project with the recommended defaults and says so', () => {
    const run = spawnSync(process.execPath, [CLI, 'agent-app', '--skip-install'], {
      cwd: workDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
    })
    expect(run.status, run.stderr).toBe(0)
    expect(existsSync(join(workDir, 'agent-app/package.json'))).toBe(true)
    expect(run.stdout).toContain('No terminal detected, using the recommended defaults')
    expect(run.stdout).not.toContain('Choice (number)')
  })
})
