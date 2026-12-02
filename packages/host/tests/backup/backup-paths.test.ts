import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  assertDisjoint,
  BackupError,
  isEmptyOrAbsent,
  realOrResolved,
} from '../../src/backup/index.js'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

async function scratch(): Promise<string> {
  const d = await realpath(await mkdtemp(join(tmpdir(), 'host-backup-paths-')))
  dirs.push(d)
  return d
}

describe('realOrResolved', () => {
  it('follows a symbolic link of an existing path', async () => {
    const base = await scratch()
    await mkdir(join(base, 'real'))
    await symlink(join(base, 'real'), join(base, 'link'))
    expect(realOrResolved(join(base, 'link'))).toBe(join(base, 'real'))
  })

  it('resolves a path that does not exist yet through its nearest existing ancestor', async () => {
    const base = await scratch()
    await mkdir(join(base, 'real'))
    await symlink(join(base, 'real'), join(base, 'link'))
    expect(realOrResolved(join(base, 'link', 'later', 'out'))).toBe(
      join(base, 'real', 'later', 'out'),
    )
  })
})

describe('assertDisjoint', () => {
  it('accepts siblings that share a name prefix', async () => {
    const base = await scratch()
    expect(() => {
      assertDisjoint([
        ['state', join(base, 'state')],
        ['state copy', join(base, 'state-copy')],
      ])
    }).not.toThrow()
  })

  it('refuses a directory nested in another, naming both labels and paths', async () => {
    const base = await scratch()
    const outer = join(base, 'state')
    const inner = join(outer, 'workspace')
    expect(() => {
      assertDisjoint([
        ['STATE_DIR', outer],
        ['WORKSPACE', inner],
      ])
    }).toThrow(
      new BackupError(`STATE_DIR ${outer} and WORKSPACE ${inner} overlap`, { path: outer }),
    )
  })

  it('compares real paths, so a link into another directory overlaps it', async () => {
    const base = await scratch()
    await mkdir(join(base, 'state'))
    await symlink(join(base, 'state'), join(base, 'alias'))
    expect(() => {
      assertDisjoint([
        ['a', join(base, 'state')],
        ['b', join(base, 'alias', 'nested')],
      ])
    }).toThrow(BackupError)
  })
})

describe('isEmptyOrAbsent', () => {
  it('is true for a missing path and for an empty directory', async () => {
    const base = await scratch()
    await mkdir(join(base, 'empty'))
    expect(await isEmptyOrAbsent(join(base, 'missing'))).toBe(true)
    expect(await isEmptyOrAbsent(join(base, 'empty'))).toBe(true)
  })

  it('is false for a directory with an entry, a file, and a link to an empty directory', async () => {
    const base = await scratch()
    await mkdir(join(base, 'full'))
    await writeFile(join(base, 'full', 'x'), '1')
    await writeFile(join(base, 'file'), '1')
    await mkdir(join(base, 'empty'))
    await symlink(join(base, 'empty'), join(base, 'link'))
    expect(await isEmptyOrAbsent(join(base, 'full'))).toBe(false)
    expect(await isEmptyOrAbsent(join(base, 'file'))).toBe(false)
    expect(await isEmptyOrAbsent(join(base, 'link'))).toBe(false)
  })
})
