import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { backup, BackupError, restore } from '../../src/backup/index.js'

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})

async function scratch(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'host-restore-legacy-'))
  dirs.push(d)
  return d
}

/** A backup of two roots whose manifest is rewritten without `roots`, as an app wrote it before the package. */
async function legacyBackup(base: string): Promise<{ out: string; manifestText: string }> {
  const state = join(base, 'state')
  const workspace = join(base, 'workspace')
  await mkdir(state, { recursive: true })
  await mkdir(workspace, { recursive: true })
  await writeFile(join(state, 'pairing.json'), '{"paired":true}')
  await writeFile(join(workspace, 'notes.md'), 'kept')
  const out = join(base, 'out')
  await backup({ roots: { state, workspace }, out })
  const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8')) as Record<
    string,
    unknown
  >
  delete manifest.roots
  const manifestText = JSON.stringify(manifest, null, 2)
  await writeFile(join(out, 'manifest.json'), manifestText)
  return { out, manifestText }
}

describe('restore of a manifest written without roots', () => {
  it('restores it when legacyRoots names the roots, and leaves the manifest unchanged', async () => {
    const base = await scratch()
    const { out, manifestText } = await legacyBackup(base)
    const targets = { state: join(base, 'ts'), workspace: join(base, 'tw') }

    await restore({ from: out, roots: targets, legacyRoots: ['state', 'workspace'] })

    expect(await readFile(join(targets.state, 'pairing.json'), 'utf8')).toBe('{"paired":true}')
    expect(await readFile(join(targets.workspace, 'notes.md'), 'utf8')).toBe('kept')
    expect(await readFile(join(out, 'manifest.json'), 'utf8')).toBe(manifestText)
  })

  it('refuses it without legacyRoots, as a manifest that is not version 1', async () => {
    const base = await scratch()
    const { out } = await legacyBackup(base)
    const targets = { state: join(base, 'ts'), workspace: join(base, 'tw') }

    await expect(restore({ from: out, roots: targets })).rejects.toThrow(BackupError)
    await expect(restore({ from: out, roots: targets })).rejects.toThrow(
      /is not a version 1 backup manifest/,
    )
  })
})
