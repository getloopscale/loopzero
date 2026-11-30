import { rmSync } from 'node:fs'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { backup } from '../../src/backup/index.js'

const scratch: string[] = []
afterEach(async () => {
  for (const dir of scratch.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function dir(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  scratch.push(path)
  return path
}

describe('a file that goes away while a running instance is backed up', () => {
  // A writer that replaces a file atomically leaves `<name>.<pid>.<random>.tmp` for a moment and
  // renames it. A backup of a running instance listed that name, then failed with ENOENT on it.
  it('is left out of the backup, and the files that are still there are copied', async () => {
    const root = await dir('host-backup-vanish-')
    const out = join(await dir('host-backup-vanish-out-'), 'backup')
    await writeFile(join(root, 'a-kept.txt'), 'kept')
    await writeFile(join(root, 'b-note.md.123.abc.tmp'), 'half written')
    await writeFile(join(root, 'c-kept.txt'), 'also kept')

    const manifest = await backup({
      roots: { state: root },
      out,
      // The first copy is the moment the writer renames its temporary file away.
      onFileCopied: (path) => {
        if (path === 'state/a-kept.txt') rmSync(join(root, 'b-note.md.123.abc.tmp'))
      },
    })

    expect(manifest.files.map((file) => file.path)).toEqual([
      'state/a-kept.txt',
      'state/c-kept.txt',
    ])
    expect((await readdir(join(out, 'state'))).sort((x, y) => x.localeCompare(y))).toEqual([
      'a-kept.txt',
      'c-kept.txt',
    ])
  })

  it('still fails on a file that is there and cannot be read', async () => {
    const root = await dir('host-backup-unreadable-')
    const out = join(await dir('host-backup-unreadable-out-'), 'backup')
    await writeFile(join(root, 'secret.txt'), 'x', { mode: 0o000 })

    await expect(backup({ roots: { state: root }, out })).rejects.toThrow(/EACCES|permission/i)
  })
})
