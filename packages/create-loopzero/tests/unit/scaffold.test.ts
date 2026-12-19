import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'

import { scaffold } from '../../src/index.js'

describe('scaffold', () => {
  let targetDir: string

  beforeEach(() => {
    targetDir = mkdtempSync(join(tmpdir(), 'create-loopzero-scaffold-test-'))
  })

  afterEach(() => {
    rmSync(targetDir, { recursive: true, force: true })
  })

  it('should create the target directory with template files', () => {
    scaffold(targetDir, 'test-app')

    expect(existsSync(targetDir)).toBe(true)
    expect(existsSync(join(targetDir, 'src/app'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server'))).toBe(true)
  })

  it('should rename _gitignore to .gitignore', () => {
    scaffold(targetDir, 'test-app')

    expect(existsSync(join(targetDir, '.gitignore'))).toBe(true)
    expect(existsSync(join(targetDir, '_gitignore'))).toBe(false)
  })

  it('should replace {{name}} placeholder in .tmpl files', () => {
    scaffold(targetDir, 'my-cool-app')

    // package.json.tmpl becomes package.json with name substituted
    const pkgPath = join(targetDir, 'package.json')
    expect(existsSync(pkgPath)).toBe(true)
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    expect(pkg.name).toBe('my-cool-app')
  })

  it('writes the generated declarations before its typecheck', () => {
    scaffold(targetDir, 'test-app')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.scripts.typecheck).toBe('loopzero types && tsc --noEmit')
  })

  it('should remove .tmpl suffix from template files', () => {
    scaffold(targetDir, 'test-app')

    expect(existsSync(join(targetDir, 'package.json.tmpl'))).toBe(false)
    expect(existsSync(join(targetDir, 'package.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'README.md.tmpl'))).toBe(false)
    expect(existsSync(join(targetDir, 'README.md'))).toBe(true)
  })

  it('should replace {{name}} in README.md.tmpl', () => {
    scaffold(targetDir, 'my-project')

    const readme = readFileSync(join(targetDir, 'README.md'), 'utf-8')
    expect(readme).toContain('my-project')
    expect(readme).not.toContain('{{name}}')
  })

  it('should throw for invalid project names', () => {
    expect(() => scaffold(targetDir, 'My App')).toThrow(/Invalid project name/)
    expect(() => scaffold(targetDir, '-bad-name')).toThrow(/Invalid project name/)
    expect(() => scaffold(targetDir, 'UPPERCASE')).toThrow(/Invalid project name/)
  })

  it('should accept valid project names', () => {
    expect(() => scaffold(targetDir, 'my-app')).not.toThrow()

    // Clean up and test more valid names
    rmSync(targetDir, { recursive: true, force: true })
    targetDir = mkdtempSync(join(tmpdir(), 'create-loopzero-scaffold-test-'))
    expect(() => scaffold(targetDir, 'app123')).not.toThrow()

    rmSync(targetDir, { recursive: true, force: true })
    targetDir = mkdtempSync(join(tmpdir(), 'create-loopzero-scaffold-test-'))
    expect(() => scaffold(targetDir, 'my.app')).not.toThrow()
  })

  it('should throw for unknown template name', () => {
    expect(() => scaffold(targetDir, 'test-app', 'nonexistent-template')).toThrow(
      /Template "nonexistent-template" not found/,
    )
  })

  it('should throw when target directory is not empty', () => {
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'existing-file.txt'), 'hello')

    expect(() => scaffold(targetDir, 'test-app')).toThrow(/not empty/)
  })

  it('should succeed when target directory exists but is empty', () => {
    mkdirSync(targetDir, { recursive: true })

    expect(() => scaffold(targetDir, 'test-app')).not.toThrow()
    expect(existsSync(join(targetDir, 'package.json'))).toBe(true)
  })

  it('should use directory basename when projectName is "."', () => {
    // "." means current directory — the scaffold resolves basename from targetDir
    const dotDir = join(tmpdir(), `create-loopzero-dot-test-${randomUUID()}`, 'validname')
    mkdirSync(dotDir, { recursive: true })

    scaffold(dotDir, '.')

    const pkg = JSON.parse(readFileSync(join(dotDir, 'package.json'), 'utf-8'))
    expect(pkg.name).toBe('validname')

    rmSync(dotDir, { recursive: true, force: true })
  })

  it('should throw when --bare is used with non-default template', () => {
    expect(() => scaffold(targetDir, 'test-app', 'dashboard', { bare: true })).toThrow(
      /--bare flag only applies to the default template/,
    )
  })

  it('should apply bare transform when bare option is true', () => {
    scaffold(targetDir, 'test-app', 'default', { bare: true })

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    // loopzero-ui should be removed by bare transform
    expect(pkg.dependencies?.['loopzero-ui']).toBeUndefined()
    // Page should be Hello LoopZero
    const page = readFileSync(join(targetDir, 'src/app/page.tsx'), 'utf-8')
    expect(page).toContain('Hello LoopZero')
  })

  it('should rollback on bare transform failure', () => {
    expect(() =>
      scaffold(targetDir, 'test-app', 'default', {
        bare: true,
        _testForceTransformError: 'simulated disk error',
      }),
    ).toThrow(/Scaffold rolled back/)

    // Target directory should be cleaned up
    expect(existsSync(targetDir)).toBe(false)
  })

  // #1075 — the template ignored all of `.loopzero/`, so the LOOPZERO.md, rules and personalities the
  // scaffold writes were never versioned. `.loopzero/` now holds only what a person writes: the build
  // goes to `node_modules/.loopzero/` and runtime state to `~/.loopzero/projects/`, so the only
  // `.loopzero/` entries git ignores are the personal overrides.
  it.each([
    ['.loopzero/LOOPZERO.md', false],
    ['.loopzero/rules/server-routes.md', false],
    ['.loopzero/personalities/concise.md', false],
    ['.loopzero/skills/review/SKILL.md', false],
    ['.loopzero/agents/helper.md', false],
    ['.loopzero/commands/ship.md', false],
    ['.loopzero/hooks.json', false],
    ['.loopzero/config.json', false],
    ['.loopzero/config.local.json', true],
    ['.loopzero/LOOPZERO.local.md', true],
    ['node_modules/.loopzero/manifest.json', true],
    ['node_modules/.loopzero/client/index.html', true],
    ['node_modules/.loopzero/agents.d.ts', true],
  ])('git ignores %s: %s', (path, ignored) => {
    scaffold(targetDir, 'test-app')
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the assertion is what git itself decides
    expect(spawnSync('git', ['init', '-q'], { cwd: targetDir }).status).toBe(0)
    // `check-ignore --no-index` answers from the rules alone, for a path that need not exist.
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- the assertion is what git itself decides
    const result = spawnSync('git', ['check-ignore', '-q', '--no-index', path], { cwd: targetDir })
    expect(result.status).toBe(ignored ? 0 : 1)
  })

  // #1078 — `vitest ^3` installed tinypool and @vitest/mocker versions with two critical advisories
  // (GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr, GHSA-82fw-gwwq-j7x9). 4.1.11 is the first release clear
  // of all three. The template asks for ^5.1.0 rather than ^4.1.12 because npm 10.9.9 crashed
  // resolving a fresh scaffold with ^4.1.12 ("Cannot read properties of null (reading 'edgesOut')"
  // in arborist's peer-set walk), measured 2026-11-02; ^5.1.0 installs, tests and audits clean.
  it('declares a vitest range whose floor is clear of the critical advisories', () => {
    scaffold(targetDir, 'test-app')
    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8')) as {
      devDependencies: Record<string, string>
    }
    const range = pkg.devDependencies.vitest
    const floor = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
    expect(floor, `vitest range "${range}" is not a caret range`).not.toBeNull()
    const [major, minor, patch] = floor!.slice(1).map(Number)
    expect(major * 1e6 + minor * 1e3 + patch).toBeGreaterThanOrEqual(4 * 1e6 + 1 * 1e3 + 11)
  })
})
