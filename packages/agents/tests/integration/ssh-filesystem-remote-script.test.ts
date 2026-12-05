import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  FileNotFoundError,
  FilesystemError,
  FilesystemReadOnlyError,
  FilesystemSecurityError,
  StaleFileError,
} from 'loopzero-sdk/filesystem'
import { afterEach, describe, expect, it } from 'vitest'

import { SshFilesystem } from '../../src/sandbox-backends-entry.js'
import type { SshSpawn, SshTarget } from '../../src/sandbox-backends-entry.js'

/**
 * The remote half of `SshFilesystem`, run on this machine through a stand-in `ssh` that runs the
 * remote command line in a shell (see `ssh-sandbox-remote-wrapper.test.ts`). Every operation's
 * script, its confinement check and its byte handling run for real; OpenSSH itself is proven by
 * `apps/loopclaw/tests/live/sandbox-ssh.live.test.ts`.
 */
// eslint-disable-next-line sonarjs/no-os-command-from-path -- probing whether util-linux setsid is on PATH is the point
const hasSetsid = spawnSync('setsid', ['--version'], { stdio: 'ignore' }).status === 0

const FAKE_SSH = `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
shift 2
exec setsid sh -c "$1"
`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(options: { readOnly?: boolean; maxFileBytes?: number } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'ssh-fs-test-'))
  dirs.push(base)
  const sshBin = join(base, 'fake-ssh')
  writeFileSync(sshBin, FAKE_SSH)
  chmodSync(sshBin, 0o755)
  const identityFile = join(base, 'id_test')
  writeFileSync(identityFile, 'not a real key', { mode: 0o600 })
  const remoteDir = join(base, 'remote')
  mkdirSync(remoteDir)
  const target: SshTarget = {
    host: 'localhost',
    user: 'agent',
    identityFile,
    remoteWorkDir: remoteDir,
    sshBin,
  }
  let spawns = 0
  const counting: SshSpawn = (command, args, opts) => {
    spawns++
    return spawn(command, [...args], opts)
  }
  const fs = new SshFilesystem({ target, spawn: counting, ...options })
  return { fs, base, remoteDir, spawnCount: () => spawns }
}

describe.skipIf(!hasSetsid)('SshFilesystem remote script (stand-in ssh, real shell)', () => {
  it('writes a file, creating its parents, and reads the same text back', async () => {
    const { fs, remoteDir } = fixture()
    const stat = await fs.writeFile('a/b/note.txt', 'h\u00e9llo\nw\u00f6rld\n')
    expect(stat).toMatchObject({ size: 14, isFile: true, isDirectory: false })
    expect(readFileSync(join(remoteDir, 'a/b/note.txt'), 'utf8')).toBe('h\u00e9llo\nw\u00f6rld\n')
    expect(await fs.readFile('a/b/note.txt')).toBe('h\u00e9llo\nw\u00f6rld\n')
  })

  it('reads a binary file with its NUL bytes intact', async () => {
    const { fs, remoteDir } = fixture()
    writeFileSync(join(remoteDir, 'bin'), Buffer.from([0x78, 0x00, 0x79, 0x0a]))
    expect(await fs.readFile('bin')).toBe('x\u0000y\n')
  })

  it('refuses a symlink that leads outside the directory, for read and for write', async () => {
    const { fs, base, remoteDir } = fixture()
    writeFileSync(join(base, 'secret'), 'outside')
    symlinkSync(join(base, 'secret'), join(remoteDir, 'link'))
    symlinkSync(base, join(remoteDir, 'up'))
    await expect(fs.readFile('link')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.readFile('up/secret')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.writeFile('up/new.txt', 'x')).rejects.toBeInstanceOf(FilesystemSecurityError)
    expect(readFileSync(join(base, 'secret'), 'utf8')).toBe('outside')
  })

  it('refuses a dangling symlink that points outside, so a write cannot create a file there', async () => {
    const { fs, base, remoteDir } = fixture()
    symlinkSync(join(base, 'created-outside'), join(remoteDir, 'dangling'))
    await expect(fs.writeFile('dangling', 'x')).rejects.toBeInstanceOf(FilesystemSecurityError)
  })

  it('follows a symlink that stays inside the directory', async () => {
    const { fs, remoteDir } = fixture()
    writeFileSync(join(remoteDir, 'real.txt'), 'inside')
    symlinkSync(join(remoteDir, 'real.txt'), join(remoteDir, 'alias.txt'))
    expect(await fs.readFile('alias.txt')).toBe('inside')
  })

  it('refuses an absolute path and a climbing path before connecting', async () => {
    const { fs, spawnCount } = fixture()
    await expect(fs.readFile('/etc/passwd')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.readFile('../x')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.readFile('a/../../x')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.readFile('a\0b')).rejects.toBeInstanceOf(FilesystemSecurityError)
    expect(spawnCount()).toBe(0)
  })

  it('reports a missing file as FileNotFoundError', async () => {
    const { fs } = fixture()
    await expect(fs.readFile('missing.txt')).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(fs.stat('missing.txt')).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(fs.list('missing')).rejects.toBeInstanceOf(FileNotFoundError)
  })

  it('reports a directory read and a file listing as FilesystemError', async () => {
    const { fs, remoteDir } = fixture()
    mkdirSync(join(remoteDir, 'dir'))
    writeFileSync(join(remoteDir, 'file'), 'x')
    await expect(fs.readFile('dir')).rejects.toBeInstanceOf(FilesystemError)
    await expect(fs.list('file')).rejects.toBeInstanceOf(FilesystemError)
  })

  it('refuses a file larger than maxFileBytes', async () => {
    const { fs, remoteDir } = fixture({ maxFileBytes: 10 })
    writeFileSync(join(remoteDir, 'ten'), '0123456789')
    writeFileSync(join(remoteDir, 'eleven'), '0123456789A')
    expect(await fs.readFile('ten')).toBe('0123456789')
    await expect(fs.readFile('eleven')).rejects.toThrow(/larger than 10 bytes/)
  })

  it('lists names, dotfiles included, and answers the next stat of each from the listing', async () => {
    const { fs, remoteDir, spawnCount } = fixture()
    mkdirSync(join(remoteDir, 'sub'))
    writeFileSync(join(remoteDir, 'b.txt'), 'bb')
    writeFileSync(join(remoteDir, '.hidden'), 'h')
    writeFileSync(join(remoteDir, 'name with space'), '')
    expect(await fs.list('.')).toEqual(['.hidden', 'b.txt', 'name with space', 'sub'])
    const before = spawnCount()
    expect(await fs.stat('sub')).toMatchObject({ isDirectory: true })
    expect(await fs.stat('b.txt')).toMatchObject({ isFile: true, size: 2 })
    expect(spawnCount()).toBe(before)
  })

  it('refuses a write whose expected mtime is stale', async () => {
    const { fs } = fixture()
    const first = await fs.writeFile('f.txt', 'one')
    await expect(
      fs.writeFile('f.txt', 'two', { expectedMtime: first.mtimeMs - 5_000 }),
    ).rejects.toBeInstanceOf(StaleFileError)
    await fs.writeFile('f.txt', 'two', { expectedMtime: first.mtimeMs })
    expect(await fs.readFile('f.txt')).toBe('two')
  })

  it('refuses every write when read-only', async () => {
    const { fs, remoteDir } = fixture({ readOnly: true })
    writeFileSync(join(remoteDir, 'kept.txt'), 'kept')
    await expect(fs.writeFile('f.txt', 'x')).rejects.toBeInstanceOf(FilesystemReadOnlyError)
    await expect(fs.deleteFile('kept.txt')).rejects.toBeInstanceOf(FilesystemReadOnlyError)
    await expect(fs.rename('kept.txt', 'moved.txt')).rejects.toBeInstanceOf(FilesystemReadOnlyError)
    expect(readFileSync(join(remoteDir, 'kept.txt'), 'utf8')).toBe('kept')
  })

  it('reads raw bytes into a fresh array, for the binary tools', async () => {
    const { fs, remoteDir } = fixture()
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff])
    writeFileSync(join(remoteDir, 'pic.png'), png)
    const first = await fs.readFileBytes('pic.png')
    const second = await fs.readFileBytes('pic.png')
    expect(Buffer.from(first).equals(png)).toBe(true)
    expect(first.buffer).not.toBe(second.buffer)
    await expect(fs.readFileBytes('absent.png')).rejects.toBeInstanceOf(FileNotFoundError)
  })

  it('deletes one file, and refuses a missing file, a directory and a link that leads outside', async () => {
    const { fs, base, remoteDir } = fixture()
    writeFileSync(join(remoteDir, 'old.txt'), 'old')
    mkdirSync(join(remoteDir, 'dir'))
    writeFileSync(join(base, 'secret'), 'outside')
    symlinkSync(base, join(remoteDir, 'up'))
    await fs.deleteFile('old.txt')
    expect(existsSync(join(remoteDir, 'old.txt'))).toBe(false)
    await expect(fs.deleteFile('old.txt')).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(fs.deleteFile('dir')).rejects.toBeInstanceOf(FilesystemError)
    await expect(fs.deleteFile('up/secret')).rejects.toBeInstanceOf(FilesystemSecurityError)
    expect(readFileSync(join(base, 'secret'), 'utf8')).toBe('outside')
  })

  it('renames a file over another, creating the parents, and confines both ends', async () => {
    const { fs, base, remoteDir } = fixture()
    writeFileSync(join(remoteDir, 'a.txt'), 'moved')
    writeFileSync(join(remoteDir, 'b.txt'), 'replaced')
    symlinkSync(base, join(remoteDir, 'up'))
    await fs.rename('a.txt', 'deep/dir/b.txt')
    expect(readFileSync(join(remoteDir, 'deep/dir/b.txt'), 'utf8')).toBe('moved')
    expect(existsSync(join(remoteDir, 'a.txt'))).toBe(false)
    await fs.rename('deep/dir/b.txt', 'b.txt')
    expect(readFileSync(join(remoteDir, 'b.txt'), 'utf8')).toBe('moved')
    const missing = fs.rename('absent.txt', 'c.txt')
    await expect(missing).rejects.toBeInstanceOf(FileNotFoundError)
    await expect(fs.rename('absent.txt', 'c.txt')).rejects.toThrow(/absent\.txt/)
    await expect(fs.rename('b.txt', 'up/escaped.txt')).rejects.toBeInstanceOf(
      FilesystemSecurityError,
    )
    await expect(fs.rename('up/secret', 'in.txt')).rejects.toBeInstanceOf(FilesystemSecurityError)
    await expect(fs.rename('b.txt', '../escaped.txt')).rejects.toBeInstanceOf(
      FilesystemSecurityError,
    )
    expect(existsSync(join(base, 'escaped.txt'))).toBe(false)
    expect(readFileSync(join(remoteDir, 'b.txt'), 'utf8')).toBe('moved')
  })
})
