import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  WorkspaceMirror,
  WorkspaceMirrorConflictError,
  WorkspaceMirrorError,
} from '../../src/sandbox-backends-entry.js'
import type { RemoteShellChannel, SshRunResult } from '../../src/sandbox-backends-entry.js'
import { readMirrorArchive } from '../../src/sandbox-backends/mirror-archive.js'
import { MirrorMerge } from '../../src/sandbox-backends/mirror-merge.js'

// `realpath` passes through, except that a test can make the next call answer late.
const realpathDelay = vi.hoisted(() => ({ nextMs: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      const delay = realpathDelay.nextMs
      realpathDelay.nextMs = 0
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay))
      return actual.realpath(...args)
    },
  }
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A channel whose "remote" machine is this one: each script runs under a real `/bin/sh` and `tar`. */
function localChannel(remoteWorkDir: string): RemoteShellChannel {
  return {
    remoteWorkDir,
    describe: () => `local:${remoteWorkDir}`,
    runShellScript: async (script, args, opts) => {
      const r = spawnSync('/bin/sh', ['-c', script, 'test-channel', ...args], {
        input: opts.input ?? '',
        timeout: opts.timeoutMs,
        maxBuffer: opts.maxOutputBytes + 1,
      })
      const stdout = r.stdout
      const result: SshRunResult = {
        stdout: stdout.toString('utf8'),
        stdoutBytes: stdout,
        stderr: r.stderr.toString('utf8'),
        code: r.status,
        timedOut: false,
        aborted: false,
      }
      return result
    },
  }
}

function put(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

function read(root: string, path: string): string {
  return readFileSync(join(root, path), 'utf8')
}

function setup(files: Record<string, string> = {}, options: { maxBytes?: number } = {}) {
  const local = tempDir('mirror-local-')
  const remote = join(tempDir('mirror-remote-'), 'sandbox')
  const recovery = tempDir('mirror-recovery-')
  put(local, files)
  const mirror = new WorkspaceMirror({
    channel: localChannel(remote),
    localDir: local,
    recoveryDir: recovery,
    ...options,
  })
  return { local, remote, mirror }
}

describe('WorkspaceMirror upload', () => {
  it('gives the command the local files with their permission bits', async () => {
    const { local, remote, mirror } = setup({ 'src/a.txt': 'local a\n', 'run.sh': 'echo hi\n' })
    chmodSync(join(local, 'run.sh'), 0o750)
    const { value } = await mirror.around(async () => ({
      a: read(remote, 'src/a.txt'),
      mode: statSync(join(remote, 'run.sh')).mode & 0o777,
    }))
    expect(value).toEqual({ a: 'local a\n', mode: 0o750 })
  })

  it('leaves .git at every depth, root hooks and links on the host', async () => {
    const { local, remote, mirror } = setup({
      '.git/HEAD': 'ref\n',
      'nested/.GIT/config': 'secret\n',
      'hooks/pre-commit': 'trusted\n',
      'git-hooks/x': 'trusted\n',
      'lib/hooks/kept.txt': 'not a root hook\n',
    })
    symlinkSync('/etc/passwd', join(local, 'link'))
    const seen = await mirror.around(async () =>
      ['.git', 'nested/.GIT', 'hooks', 'git-hooks', 'link', 'lib/hooks/kept.txt'].map((p) =>
        existsSync(join(remote, p)),
      ),
    )
    expect(seen.value).toEqual([false, false, false, false, false, true])
  })

  it('replaces what the remote directory held before the command', async () => {
    const { remote, mirror } = setup({ 'kept.txt': 'host\n' })
    put(remote, { 'stale.txt': 'left by an earlier sandbox\n', '.hidden': 'x' })
    const { value } = await mirror.around(async () => [
      existsSync(join(remote, 'stale.txt')),
      existsSync(join(remote, '.hidden')),
    ])
    expect(value).toEqual([false, false])
  })

  it('refuses a workspace larger than maxBytes before running the command', async () => {
    const { mirror } = setup({ 'big.bin': 'x'.repeat(2048) }, { maxBytes: 1024 })
    let ran = false
    const error = await mirror
      .around(async () => {
        ran = true
      })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WorkspaceMirrorError)
    expect((error as WorkspaceMirrorError).step).toBe('snapshot')
    expect(ran).toBe(false)
  })

  it('refuses a remote directory that is a symlink, without running the command', async () => {
    const { local, mirror, remote } = setup({ 'a.txt': 'a' })
    mkdirSync(join(remote, '..'), { recursive: true })
    symlinkSync(local, remote)
    const error = await mirror.around(async () => 'ran').catch((e: unknown) => e)
    expect((error as WorkspaceMirrorError).step).toBe('upload')
    expect(read(local, 'a.txt')).toBe('a')
  })
})

describe('WorkspaceMirror copy back', () => {
  it('brings back a file the command created, with its mode', async () => {
    const { local, remote, mirror } = setup()
    await mirror.around(async () => {
      put(remote, { 'out/report.txt': 'made in the sandbox\n' })
      chmodSync(join(remote, 'out/report.txt'), 0o700)
    })
    expect(read(local, 'out/report.txt')).toBe('made in the sandbox\n')
    expect(statSync(join(local, 'out/report.txt')).mode & 0o777).toBe(0o700)
  })

  it('brings back an edit and a chmod the command made', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'before\n', 'b.sh': 'echo\n' })
    await mirror.around(async () => {
      writeFileSync(join(remote, 'a.txt'), 'after\n')
      chmodSync(join(remote, 'b.sh'), 0o755)
    })
    expect(read(local, 'a.txt')).toBe('after\n')
    expect(statSync(join(local, 'b.sh')).mode & 0o777).toBe(0o755)
  })

  it('deletes on the host a file and a directory the command deleted', async () => {
    const { local, remote, mirror } = setup({ 'gone.txt': 'x', 'dir/a': 'a', 'dir/sub/b': 'b' })
    await mirror.around(async () => {
      rmSync(join(remote, 'gone.txt'))
      rmSync(join(remote, 'dir'), { recursive: true })
    })
    expect(existsSync(join(local, 'gone.txt'))).toBe(false)
    expect(existsSync(join(local, 'dir'))).toBe(false)
  })

  it('keeps a host deletion made while the command ran', async () => {
    const { local, mirror } = setup({ 'host-deletes.txt': 'x' })
    await mirror.around(async () => unlinkSync(join(local, 'host-deletes.txt')))
    expect(existsSync(join(local, 'host-deletes.txt'))).toBe(false)
  })

  it('keeps a host edit and a host addition made while the command ran', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    const { conflicts } = await mirror.around(async () => {
      put(local, { 'a.txt': 'host edit\n', 'new.txt': 'host new\n' })
      put(remote, { 'c.txt': 'sandbox new\n' })
    })
    expect(conflicts).toEqual([])
    expect([read(local, 'a.txt'), read(local, 'new.txt'), read(local, 'c.txt')]).toEqual([
      'host edit\n',
      'host new\n',
      'sandbox new\n',
    ])
  })

  it('keeps the host version when both sides edit a file, and saves the sandbox version aside', async () => {
    const { local, remote, mirror } = setup({ 'dir/a': 'base\n' })
    const { conflicts } = await mirror.around(async () => {
      put(local, { 'dir/a': 'host\n' })
      put(remote, { 'dir/a': 'sandbox\n' })
    })
    expect(read(local, 'dir/a')).toBe('host\n')
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]).toMatchObject({
      path: 'dir/a',
      reason: 'changed on the host and in the sandbox',
    })
    expect(readFileSync(conflicts[0]?.sandboxCopy ?? '', 'utf8')).toBe('sandbox\n')
  })

  it('reports no conflict when both sides make the same edit', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    const { conflicts } = await mirror.around(async () => {
      put(local, { 'a.txt': 'same\n' })
      put(remote, { 'a.txt': 'same\n' })
    })
    expect(conflicts).toEqual([])
    expect(read(local, 'a.txt')).toBe('same\n')
  })

  it('keeps a host edit of a file the sandbox deleted, as a conflict', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    const { conflicts } = await mirror.around(async () => {
      put(local, { 'a.txt': 'host\n' })
      rmSync(join(remote, 'a.txt'))
    })
    expect(read(local, 'a.txt')).toBe('host\n')
    expect(conflicts).toEqual([
      { path: 'a.txt', reason: 'deleted in the sandbox and changed on the host' },
    ])
  })

  it('keeps a file the host added inside a directory the sandbox deleted, and deletes the rest', async () => {
    const { local, remote, mirror } = setup({ 'dir/old.txt': 'base\n' })
    const { conflicts } = await mirror.around(async () => {
      put(local, { 'dir/host-new.txt': 'host\n' })
      rmSync(join(remote, 'dir'), { recursive: true })
    })
    expect(conflicts).toEqual([])
    expect(existsSync(join(local, 'dir/old.txt'))).toBe(false)
    expect(read(local, 'dir/host-new.txt')).toBe('host\n')
  })

  it('replaces a file with a directory and a directory with a file', async () => {
    const { local, remote, mirror } = setup({ 'was-file': 'f', 'was-dir/x': 'x' })
    await mirror.around(async () => {
      rmSync(join(remote, 'was-file'))
      put(remote, { 'was-file/inner.txt': 'inner\n' })
      rmSync(join(remote, 'was-dir'), { recursive: true })
      writeFileSync(join(remote, 'was-dir'), 'now a file\n')
    })
    expect(read(local, 'was-file/inner.txt')).toBe('inner\n')
    expect(read(local, 'was-dir')).toBe('now a file\n')
  })

  it('never copies .git back and leaves the host repository alone', async () => {
    const { local, remote, mirror } = setup({ '.git/HEAD': 'ref: refs/heads/main\n', 'a.txt': 'a' })
    await mirror.around(async () => {
      put(remote, {
        '.git/HEAD': 'ref: refs/heads/evil\n',
        'sub/.git/config': 'x',
        'hooks/post': 'x',
      })
    })
    expect(read(local, '.git/HEAD')).toBe('ref: refs/heads/main\n')
    expect(existsSync(join(local, 'sub/.git'))).toBe(false)
    expect(existsSync(join(local, 'hooks'))).toBe(false)
  })

  it('keeps the host file when the sandbox swaps it for a symlink, and creates no link', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'host\n' })
    const { conflicts } = await mirror.around(async () => {
      rmSync(join(remote, 'a.txt'))
      symlinkSync('/etc/passwd', join(remote, 'a.txt'))
      symlinkSync('/etc/passwd', join(remote, 'new-link'))
    })
    expect(lstatSync(join(local, 'a.txt')).isFile()).toBe(true)
    expect(read(local, 'a.txt')).toBe('host\n')
    expect(existsSync(join(local, 'new-link'))).toBe(false)
    expect(conflicts.map((c) => c.path)).toEqual(['a.txt'])
  })

  it('never writes through a host symlink the sandbox wrote a file over', async () => {
    const { local, remote, mirror } = setup()
    const outside = tempDir('mirror-outside-')
    symlinkSync(outside, join(local, 'escape'))
    const { conflicts } = await mirror.around(async () => put(remote, { 'escape/pwned.txt': 'x' }))
    expect(existsSync(join(outside, 'pwned.txt'))).toBe(false)
    expect(lstatSync(join(local, 'escape')).isSymbolicLink()).toBe(true)
    expect(conflicts.map((c) => c.path)).toContain('escape/pwned.txt')
  })

  it('copies back what a command that threw left, then rethrows its error', async () => {
    const { local, remote, mirror } = setup()
    const error = await mirror
      .around(async () => {
        put(remote, { 'partial.txt': 'written before the failure\n' })
        throw new Error('ssh dropped')
      })
      .catch((e: unknown) => e)
    expect((error as Error).message).toBe('ssh dropped')
    expect(read(local, 'partial.txt')).toBe('written before the failure\n')
  })

  it('reports conflicts with the command error as cause when the command threw', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base' })
    const error = await mirror
      .around(async () => {
        put(local, { 'a.txt': 'host' })
        put(remote, { 'a.txt': 'sandbox' })
        throw new Error('ssh dropped')
      })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WorkspaceMirrorConflictError)
    expect(((error as Error).cause as Error).message).toBe('ssh dropped')
  })

  it('copies nothing back when the sandbox sends more than maxBytes', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base' }, { maxBytes: 64 * 1024 })
    const error = await mirror
      .around(async () => {
        put(remote, { 'a.txt': 'changed', 'big.bin': 'y'.repeat(128 * 1024) })
      })
      .catch((e: unknown) => e)
    expect((error as WorkspaceMirrorError).step).toBe('download')
    expect(read(local, 'a.txt')).toBe('base')
    expect(existsSync(join(local, 'big.bin'))).toBe(false)
  })

  it('fails the copy back when the command removed the remote directory, changing nothing', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'a' })
    const error = await mirror
      .around(async () => rmSync(remote, { recursive: true }))
      .catch((e: unknown) => e)
    expect((error as WorkspaceMirrorError).step).toBe('download')
    expect(read(local, 'a.txt')).toBe('a')
  })

  it('runs two mirrored commands on the same directory one after the other', async () => {
    const { remote, mirror } = setup({ 'n.txt': '0' })
    const order: string[] = []
    const step = (name: string) => async () => {
      order.push(`${name}:start`)
      await new Promise((resolve) => setTimeout(resolve, 30))
      writeFileSync(join(remote, 'n.txt'), name)
      order.push(`${name}:end`)
    }
    await Promise.all([mirror.around(step('first')), mirror.around(step('second'))])
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end'])
  })

  it('keeps the call order when the first call resolves its directory last', async () => {
    const { remote, mirror } = setup({ 'n.txt': '0' })
    const order: string[] = []
    const step = (name: string) => async () => {
      order.push(name)
      writeFileSync(join(remote, 'n.txt'), name)
    }
    realpathDelay.nextMs = 50
    await Promise.all([mirror.around(step('first')), mirror.around(step('second'))])
    expect(order).toEqual(['first', 'second'])
  })
})

/** One ustar header block for `name` of `type` with `size` bytes of data. */
function header(name: string, type: string, size: number): Buffer {
  const h = Buffer.alloc(512)
  h.write(name, 0, 'utf8')
  h.write('0000644\0', 100)
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124)
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('00', 263)
  h.fill(0x20, 148, 156)
  let sum = 0
  for (const byte of h) sum += byte
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return h
}

function member(name: string, data: string): Buffer {
  const body = Buffer.alloc(Math.ceil(data.length / 512) * 512)
  body.write(data)
  return Buffer.concat([header(name, '0', data.length), body])
}

/**
 * Lets a test play an editor saving a host file at one exact step of the copy back: `fileIsBase` is
 * the check the merge makes right before it moves a host file, and again right after.
 */
function onBaseCheck(react: (file: string, call: number) => void): void {
  const merge = MirrorMerge.prototype as unknown as {
    fileIsBase: (file: string, path: string) => Promise<boolean>
  }
  const original = merge.fileIsBase
  let call = 0
  vi.spyOn(merge, 'fileIsBase').mockImplementation(async function (
    this: unknown,
    file: string,
    path: string,
  ) {
    const answer = await original.call(this, file, path)
    call += 1
    react(file, call)
    return answer
  })
}

describe('a host save racing the copy back', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('keeps a save that lands between the check and the move, and reports it', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    // The first check passes on the base version; the editor saves right after it.
    onBaseCheck((_file, call) => {
      if (call === 1) writeFileSync(join(local, 'a.txt'), 'saved by the editor\n')
    })

    const { conflicts } = await mirror.around(async () => {
      writeFileSync(join(remote, 'a.txt'), 'sandbox\n')
    })

    expect(read(local, 'a.txt')).toBe('saved by the editor\n')
    expect(conflicts.map((c) => c.path)).toEqual(['a.txt'])
    expect(conflicts[0]?.reason).toContain(
      'saved on the host while the sandbox version was being copied back',
    )
    expect(readFileSync(conflicts[0]?.sandboxCopy ?? '', 'utf8')).toBe('sandbox\n')
  })

  it('keeps a save that lands after the move and before the sandbox version is installed', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    // The second check reads the moved-aside base; the editor writes the path in that gap.
    onBaseCheck((_file, call) => {
      if (call === 2) writeFileSync(join(local, 'a.txt'), 'saved in the gap\n')
    })

    const { conflicts } = await mirror.around(async () => {
      writeFileSync(join(remote, 'a.txt'), 'sandbox\n')
    })

    expect(read(local, 'a.txt')).toBe('saved in the gap\n')
    expect(conflicts.map((c) => c.path)).toEqual(['a.txt'])
    expect(readFileSync(conflicts[0]?.sandboxCopy ?? '', 'utf8')).toBe('sandbox\n')
  })

  it('puts back a save made to a file the sandbox deleted, between the check and the move', async () => {
    const { local, remote, mirror } = setup({ 'gone.txt': 'base\n' })
    onBaseCheck((_file, call) => {
      if (call === 1) writeFileSync(join(local, 'gone.txt'), 'saved before the delete\n')
    })

    const { conflicts } = await mirror.around(async () => {
      rmSync(join(remote, 'gone.txt'))
    })

    expect(read(local, 'gone.txt')).toBe('saved before the delete\n')
    expect(conflicts.map((c) => c.path)).toEqual(['gone.txt'])
    expect(conflicts[0]?.reason).toContain('deleted in the sandbox and saved on the host')
  })

  it('leaves no staging directory behind once a race is settled', async () => {
    const { local, remote, mirror } = setup({ 'a.txt': 'base\n' })
    onBaseCheck((_file, call) => {
      if (call === 1) writeFileSync(join(local, 'a.txt'), 'saved by the editor\n')
    })

    await mirror.around(async () => {
      writeFileSync(join(remote, 'a.txt'), 'sandbox\n')
    })

    expect(readdirSync(local)).toEqual(['a.txt'])
  })
})

describe('the sandbox archive reader', () => {
  it('reads files, implied directories and links without creating anything', () => {
    const archive = Buffer.concat([
      member('./a/b.txt', 'hello'),
      header('./ln', '2', 0),
      Buffer.alloc(1024),
    ])
    const entries = readMirrorArchive(archive)
    expect([...entries.keys()].sort((a, b) => a.localeCompare(b))).toEqual(['a', 'a/b.txt', 'ln'])
    expect(entries.get('a/b.txt')).toMatchObject({ kind: 'file', mode: 0o644 })
    expect(entries.get('ln')).toEqual({ kind: 'other' })
  })

  it('fails on a member that climbs out of the workspace', () => {
    const archive = Buffer.concat([member('../escape.txt', 'x'), Buffer.alloc(1024)])
    expect(() => readMirrorArchive(archive)).toThrow(/climbs out of the workspace/)
  })

  it('fails on an absolute member name', () => {
    const archive = Buffer.concat([member('/etc/cron.d/x', 'x'), Buffer.alloc(1024)])
    expect(() => readMirrorArchive(archive)).toThrow(/not relative to the workspace/)
  })

  it('fails on a corrupted header', () => {
    const archive = Buffer.concat([member('a.txt', 'x'), Buffer.alloc(1024)])
    archive[0] = 0x7a
    expect(() => readMirrorArchive(archive)).toThrow(/bad checksum/)
  })
})
