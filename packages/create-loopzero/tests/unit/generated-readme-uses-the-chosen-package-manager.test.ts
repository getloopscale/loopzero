/**
 * The generated project speaks the package manager it was installed with.
 *
 * getloopscale/loopzero#66: `npx create-loopzero my-agent` installed with npm, while the generated
 * README said `pnpm install` and `pnpm dev` and the project shipped a `pnpm-workspace.yaml`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { scaffold } from '../../src/index.js'

let targetDir: string

beforeEach(() => {
  targetDir = join(mkdtempSync(join(tmpdir(), 'create-loopzero-pm-')), 'app')
})
afterEach(() => {
  rmSync(join(targetDir, '..'), { recursive: true, force: true })
})

describe('the package manager of a generated project', () => {
  it('npm: the README says npm and no pnpm file is written', () => {
    scaffold(targetDir, 'app', 'default', { packageManager: 'npm' })

    const readme = readFileSync(join(targetDir, 'README.md'), 'utf8')
    expect(readme).toContain('npm install')
    expect(readme).toContain('npm run dev')
    expect(readme).not.toMatch(/\bpnpm\b/)
    expect(readme).not.toContain('{{')
    expect(existsSync(join(targetDir, 'pnpm-workspace.yaml'))).toBe(false)
  })

  it('pnpm: the README says pnpm and the build approvals stay', () => {
    scaffold(targetDir, 'app', 'default', { packageManager: 'pnpm' })

    const readme = readFileSync(join(targetDir, 'README.md'), 'utf8')
    expect(readme).toContain('pnpm install')
    expect(readme).toContain('pnpm dev')
    expect(existsSync(join(targetDir, 'pnpm-workspace.yaml'))).toBe(true)
  })

  it('defaults to npm, the manager npx runs under', () => {
    scaffold(targetDir, 'app')

    expect(readFileSync(join(targetDir, 'README.md'), 'utf8')).toContain('npm run dev')
    expect(existsSync(join(targetDir, 'pnpm-workspace.yaml'))).toBe(false)
  })
})
