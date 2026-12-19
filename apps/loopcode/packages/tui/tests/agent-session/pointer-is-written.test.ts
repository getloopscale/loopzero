// A launch that does not resume must still leave a pointer for a launch that does.
//
// `--continue` needs `.loopzero/tui-session` to exist. Before resume became opt-in, the pointer was
// written as a side effect of `loadOrCreateSessionId`: the file was read, and when it was absent a
// fresh id was generated AND persisted. Making resume opt-in bypassed that function entirely on the
// default path, so nothing wrote the pointer any more and `--continue` had nothing to find.
//
// Measured 2026-09-15 in a clean workspace: after a full session — a turn, a delegation, a custom
// command — `.loopzero/tui-session` did not exist. The only surviving writer was `/new`, which means
// `--continue` worked solely for someone who had first typed `/new`.
//
// The two questions stay separate, which is the whole point of the opt-in: READING the pointer is
// what makes this launch inherit a conversation; WRITING it is what makes the next launch able to.

import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { sessionPointerPath } from 'loopzero-agents/session'

import { createTuiSession } from '../../src/agent-session/tui-session.js'

const made: string[] = []
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true })
})

const CWD = '/tmp/pointer-is-written-project'

function newRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'session-pointer-'))
  made.push(dir)
  return dir
}

describe('the session pointer', () => {
  it('is written by a launch that does NOT resume, so --continue has something to find', async () => {
    const root = newRoot()
    const pointer = sessionPointerPath(CWD, root)
    const s = createTuiSession({ cwd: CWD, pointerRoot: root, resume: false })
    await s.pointerWritten
    expect(existsSync(pointer), 'nothing wrote the pointer').toBe(true)
    expect(readFileSync(pointer, 'utf8')).toBe(`${s.session()}\n`)
  })

  it('is not READ by that launch — the id is fresh even when a pointer already exists', async () => {
    const root = newRoot()
    const pointer = sessionPointerPath(CWD, root)
    const first = createTuiSession({ cwd: CWD, pointerRoot: root, resume: false })
    await first.pointerWritten
    const second = createTuiSession({ cwd: CWD, pointerRoot: root, resume: false })
    await second.pointerWritten
    expect(second.session()).not.toBe(first.session())
    expect(readFileSync(pointer, 'utf8').trim()).toBe(second.session())
  })

  it('is read when resume IS requested, and the id comes back unchanged', async () => {
    const root = newRoot()
    const pointer = sessionPointerPath(CWD, root)
    const first = createTuiSession({ cwd: CWD, pointerRoot: root, resume: false })
    await first.pointerWritten
    expect(existsSync(pointer)).toBe(true)
    const resumed = createTuiSession({ cwd: CWD, pointerRoot: root, resume: true }).session()
    expect(resumed).toBe(first.session())
  })
})

describe('the legacy pointer', () => {
  it('is read once when the framework has none, and migrated', async () => {
    const root = newRoot()
    const cwd = newRoot()
    mkdirSync(join(cwd, '.loopzero'))
    writeFileSync(join(cwd, '.loopzero', 'tui-session'), 'tui-legacy')
    const s = createTuiSession({ cwd, pointerRoot: root, resume: true })
    expect(s.session()).toBe('tui-legacy')
    expect(s.resumed).toBe(true)
    const pointer = sessionPointerPath(cwd, root)
    await s.pointerWritten
    expect(readFileSync(pointer, 'utf8')).toBe('tui-legacy\n')
  })

  it('never overrides a framework pointer', async () => {
    const root = newRoot()
    const cwd = newRoot()
    mkdirSync(join(cwd, '.loopzero'))
    writeFileSync(join(cwd, '.loopzero', 'tui-session'), 'tui-legacy')
    const first = createTuiSession({ cwd, pointerRoot: root, resume: false })
    await first.pointerWritten
    const s = createTuiSession({ cwd, pointerRoot: root, resume: true })
    expect(s.session()).toBe(first.session())
  })

  it('reports not resumed when nothing is stored', async () => {
    const s = createTuiSession({ cwd: newRoot(), pointerRoot: newRoot(), resume: true })
    expect(s.resumed).toBe(false)
    await s.pointerWritten
  })
})
