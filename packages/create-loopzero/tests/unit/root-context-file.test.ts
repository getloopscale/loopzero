import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scaffold } from '../../src/index.js'

/**
 * The root context file, and the two-file split it belongs to.
 *
 * `LOOPZERO.md` cannot live at the root: the SDK registers it as `.loopzero/LOOPZERO.md` with `cwd-only`
 * scope, so a copy at the root is read by nothing. `AGENTS.md` is the file that IS read from there
 * — `git-root-walk`, the same scope as `CLAUDE.md`, discovered from any subdirectory.
 *
 * Until now the scaffold only ever DELETED `AGENTS.md`, and the template shipped none, so the
 * prompt "Would you like to include AGENTS.md?" changed nothing whichever way it was answered —
 * the same defect as the `--src-dir` question, which was removed for it.
 */
let dir: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'loopzero-rootctx-'))
  scaffold(dir, 'rootctx-probe')
}, 30_000)

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('the root context file', () => {
  it('ships AGENTS.md at the root, with the project name substituted', () => {
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf-8')
    expect(agents.startsWith('# rootctx-probe')).toBe(true)
    // The `.tmpl` is consumed, not left behind next to its output.
    expect(existsSync(join(dir, 'AGENTS.md.tmpl'))).toBe(false)
    expect(agents).not.toContain('{{name}}')
  })

  it('keeps LOOPZERO.md at the only path the SDK reads it from', () => {
    expect(existsSync(join(dir, '.loopzero/LOOPZERO.md'))).toBe(true)
    // A root copy would be read by nothing, so shipping one would teach the wrong location.
    expect(existsSync(join(dir, 'LOOPZERO.md'))).toBe(false)
  })

  it('each file says what it is for, and points at the other', () => {
    // The two are easy to confuse — same shape, same purpose at a glance. What separates them is
    // audience, and a reader who cannot tell will put product facts where only coding agents look.
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf-8')
    const loopzero = readFileSync(join(dir, '.loopzero/LOOPZERO.md'), 'utf-8')

    expect(agents).toContain('.loopzero/LOOPZERO.md')
    expect(loopzero).toContain('AGENTS.md')
  })

  it('LOOPZERO.md warns that a preference here defeats personalities', () => {
    // Priority 60 beats every other file source, so a tone instruction in LOOPZERO.md silently makes
    // `usePersonality` do nothing — a failure with no error, which is the kind worth a warning.
    const loopzero = readFileSync(join(dir, '.loopzero/LOOPZERO.md'), 'utf-8')
    expect(loopzero).toContain('personalit')
    expect(loopzero.toLowerCase()).toContain('facts')
  })
})
