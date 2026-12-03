import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  REMOTE_SEED_MARKER,
  RemoteWorkspaceSeedError,
  seedRemoteWorkspace,
  tarArchive,
} from '../../src/sandbox-backends-entry.js'
import type { RemoteShellChannel, SshRunResult } from '../../src/sandbox-backends-entry.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A channel whose "remote" machine is this one: each script runs under a real `/bin/sh`. */
function localChannel(remoteWorkDir: string, scripts: string[] = []): RemoteShellChannel {
  return {
    remoteWorkDir,
    describe: () => `local:${remoteWorkDir}`,
    runShellScript: (script, args, opts) => {
      scripts.push(script)
      const r = spawnSync('/bin/sh', ['-c', script, 'test-channel', ...args], {
        input: opts.input ?? '',
        timeout: opts.timeoutMs,
      })
      const result: SshRunResult = {
        stdout: r.stdout.toString('utf8'),
        stdoutBytes: r.stdout,
        stderr: r.stderr.toString('utf8'),
        code: r.status,
        timedOut: false,
        aborted: false,
      }
      return Promise.resolve(result)
    },
  }
}

function workspace(): string {
  const local = tempDir('seed-local-')
  writeFileSync(join(local, 'notes.txt'), 'from the host\n')
  mkdirSync(join(local, 'src', '.git'), { recursive: true })
  writeFileSync(join(local, 'src', 'main.ts'), 'export {}\n')
  writeFileSync(join(local, 'src', '.git', 'config'), '[core]\n')
  mkdirSync(join(local, '.git'))
  writeFileSync(join(local, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  return local
}

describe('seedRemoteWorkspace', () => {
  it('copies the local workspace into an empty remote directory', async () => {
    const remote = join(tempDir('seed-remote-'), 'work')
    expect(await seedRemoteWorkspace(localChannel(remote), workspace())).toBe('seeded')
    expect(readFileSync(join(remote, 'notes.txt'), 'utf8')).toBe('from the host\n')
    expect(readFileSync(join(remote, 'src', 'main.ts'), 'utf8')).toBe('export {}\n')
  })

  it('leaves .git out at every depth', async () => {
    const remote = tempDir('seed-remote-')
    await seedRemoteWorkspace(localChannel(remote), workspace())
    expect(existsSync(join(remote, '.git'))).toBe(false)
    expect(existsSync(join(remote, 'src', '.git'))).toBe(false)
  })

  it('removes its marker once the copy is complete', async () => {
    const remote = tempDir('seed-remote-')
    await seedRemoteWorkspace(localChannel(remote), workspace())
    expect(existsSync(join(remote, REMOTE_SEED_MARKER))).toBe(false)
  })

  it('keeps a remote directory that already holds a workspace, without building an archive', async () => {
    const remote = tempDir('seed-remote-')
    writeFileSync(join(remote, 'notes.txt'), 'edited in the sandbox\n')
    let archived = false
    const result = await seedRemoteWorkspace(localChannel(remote), workspace(), {
      archive: () => {
        archived = true
        return Buffer.alloc(0)
      },
    })
    expect(result).toBe('kept')
    expect(archived).toBe(false)
    expect(readFileSync(join(remote, 'notes.txt'), 'utf8')).toBe('edited in the sandbox\n')
  })

  it('redoes a seed that was cut off, which left its marker behind', async () => {
    const remote = tempDir('seed-remote-')
    writeFileSync(join(remote, REMOTE_SEED_MARKER), '')
    writeFileSync(join(remote, 'notes.txt'), 'half writ')
    expect(await seedRemoteWorkspace(localChannel(remote), workspace())).toBe('seeded')
    expect(readFileSync(join(remote, 'notes.txt'), 'utf8')).toBe('from the host\n')
    expect(existsSync(join(remote, REMOTE_SEED_MARKER))).toBe(false)
  })

  it('reports a failed extraction as the extract step, keeping the marker for a retry', async () => {
    const remote = tempDir('seed-remote-')
    const error = await seedRemoteWorkspace(localChannel(remote), workspace(), {
      archive: () => Buffer.from('not a tar archive'),
    }).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(RemoteWorkspaceSeedError)
    expect((error as RemoteWorkspaceSeedError).step).toBe('extract')
    expect(existsSync(join(remote, REMOTE_SEED_MARKER))).toBe(true)
  })

  it('reports an unreachable remote directory as the state step', async () => {
    const blocker = join(tempDir('seed-remote-'), 'file')
    writeFileSync(blocker, '')
    const error = await seedRemoteWorkspace(localChannel(join(blocker, 'work')), workspace()).catch(
      (caught: unknown) => caught,
    )
    expect((error as RemoteWorkspaceSeedError).step).toBe('state')
  })

  it('refuses a relative local directory before contacting the sandbox', async () => {
    const scripts: string[] = []
    const error = await seedRemoteWorkspace(
      localChannel(tempDir('seed-remote-'), scripts),
      'relative/dir',
    ).catch((caught: unknown) => caught)
    expect((error as RemoteWorkspaceSeedError).step).toBe('archive')
    expect(scripts).toEqual([])
  })
})

describe('tarArchive', () => {
  it('refuses a workspace larger than the limit', () => {
    const local = tempDir('seed-local-')
    writeFileSync(join(local, 'big.bin'), Buffer.alloc(64 * 1024))
    expect(() => tarArchive(local, 16 * 1024)).toThrow(/archives to more than 16384 bytes/)
  })
})
