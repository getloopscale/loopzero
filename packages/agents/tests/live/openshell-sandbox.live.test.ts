import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  OpenShellSandbox,
  probeOpenShell,
  SshFilesystem,
  WorkspaceMirrorConflictError,
} from '../../src/sandbox-backends-entry.js'
import type { OpenShellTarget } from '../../src/sandbox-backends-entry.js'

/**
 * `OpenShellSandbox` against a real OpenShell gateway. Runs only with LOOPZERO_LIVE_OPENSHELL=1, and
 * skips when the CLI or its gateway does not answer.
 *
 * The CLI is `openshell` on PATH or LOOPZERO_OPENSHELL_BIN; LOOPZERO_OPENSHELL_GATEWAY names a
 * registered gateway, otherwise the CLI's active one is used. A local gateway needs no account: the
 * OpenShell release tarballs (CLI, `openshell-gateway`, `openshell-driver-docker`) run as the user,
 * with Docker as the compute driver. The test creates one sandbox with a unique `lz-live-*` name and
 * deletes it at the end. A second sandbox mirrors a local directory around each command.
 */
const LIVE = process.env.LOOPZERO_LIVE_OPENSHELL === '1'
const BIN = process.env.LOOPZERO_OPENSHELL_BIN ?? 'openshell'
const GATEWAY = process.env.LOOPZERO_OPENSHELL_GATEWAY

const target: OpenShellTarget = {
  sandboxName: `lz-live-${randomBytes(4).toString('hex')}`,
  openshellBin: BIN,
  ...(GATEWAY === undefined || GATEWAY === '' ? {} : { gateway: GATEWAY }),
  cliTimeoutMs: 120_000,
}
/** The local workspace the sandbox is seeded from: one file, and a `.git` the seed leaves out. */
const seedDir = mkdtempSync(join(tmpdir(), 'openshell-live-seed-'))
writeFileSync(join(seedDir, 'from-host.txt'), 'seeded from the host\n')
mkdirSync(join(seedDir, '.git'))
writeFileSync(join(seedDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')

const probe = LIVE
  ? probeOpenShell(target)
  : { ok: false as const, reason: 'LOOPZERO_LIVE_OPENSHELL is not 1' }
if (LIVE && !probe.ok) console.warn(`openshell live test skipped: ${probe.reason}`)

describe.skipIf(!probe.ok)('OpenShellSandbox against a real gateway', () => {
  const sandbox = new OpenShellSandbox({ ...target, seedFrom: seedDir })
  const files = new SshFilesystem({ channel: sandbox })
  afterAll(async () => {
    await sandbox.remove()
    rmSync(seedDir, { recursive: true, force: true })
  }, 180_000)

  it('seeds /sandbox from the local workspace, without .git', async () => {
    const result = await sandbox.execute('cat from-host.txt; test -e .git; echo "git=$?"')
    expect(result.stdout).toBe('seeded from the host\ngit=1\n')
  }, 600_000)

  it('lets a command read what a file tool wrote', async () => {
    await files.writeFile('tools/written.txt', 'by write_file\n')
    expect((await sandbox.execute('cat tools/written.txt')).stdout).toBe('by write_file\n')
  }, 120_000)

  it('lets a file tool read what a command wrote, leaving the local workspace alone', async () => {
    await sandbox.execute('printf "by shell_exec\\n" > shell-made.txt')
    expect(await files.readFile('shell-made.txt')).toBe('by shell_exec\n')
    expect(await files.list('tools')).toEqual(['written.txt'])
    expect(() => readFileSync(join(seedDir, 'shell-made.txt'))).toThrow(/ENOENT/)
  }, 120_000)

  it('runs a command in /sandbox with its exit status', async () => {
    const result = await sandbox.execute('pwd; echo to-stderr >&2; exit 7')
    expect(result).toEqual({
      stdout: '/sandbox\n',
      stderr: 'to-stderr\n',
      exitCode: 7,
      timedOut: false,
    })
  }, 600_000)

  it('does not run the command on this machine', async () => {
    const result = await sandbox.execute('cat /proc/1/cgroup >/dev/null; hostname')
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).not.toBe((await import('node:os')).hostname())
  }, 120_000)

  it('keeps the system read-only for the sandbox user', async () => {
    const result = await sandbox.execute('touch /etc/loopzero-live')
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toMatch(/Permission denied|Read-only file system/)
  }, 120_000)

  it('uploads a file the next command reads byte for byte', async () => {
    await sandbox.uploadFile('dir/data.bin', Buffer.from([0, 255, 10, 13]))
    const result = await sandbox.execute('od -An -tu1 dir/data.bin | tr -s " " | sed "s/^ //"')
    expect(result.stdout.trim()).toBe('0 255 10 13')
  }, 120_000)

  it('kills the remote command when the deadline passes', async () => {
    const result = await sandbox.execute('sleep 3; touch /sandbox/survived', { timeoutMs: 1_000 })
    expect(result).toMatchObject({ exitCode: 124, timedOut: true })
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    expect((await sandbox.execute('test -e /sandbox/survived')).exitCode).toBe(1)
  }, 120_000)

  it('reuses the same sandbox from a second instance', async () => {
    await sandbox.execute('echo kept > /sandbox/kept.txt')
    const again = new OpenShellSandbox(target)
    try {
      expect((await again.execute('cat /sandbox/kept.txt')).stdout).toBe('kept\n')
    } finally {
      await again.dispose()
    }
  }, 120_000)
})

describe.skipIf(!probe.ok)(
  'OpenShellSandbox mirroring a local workspace against a real gateway',
  () => {
    const local = mkdtempSync(join(tmpdir(), 'openshell-live-mirror-'))
    writeFileSync(join(local, 'from-host.txt'), 'host v1\n')
    mkdirSync(join(local, '.git'))
    writeFileSync(join(local, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const sandbox = new OpenShellSandbox({
      ...target,
      sandboxName: `lz-live-m-${randomBytes(4).toString('hex')}`,
      mirrorFrom: local,
    })
    afterAll(async () => {
      await sandbox.remove()
      rmSync(local, { recursive: true, force: true })
    }, 180_000)

    it('shows the command the local workspace, without .git', async () => {
      const result = await sandbox.execute('cat from-host.txt; test -e .git; echo "git=$?"')
      expect(result.stdout).toBe('host v1\ngit=1\n')
    }, 600_000)

    it('shows the command a local edit made since the last command', async () => {
      writeFileSync(join(local, 'from-host.txt'), 'host v2\n')
      expect((await sandbox.execute('cat from-host.txt')).stdout).toBe('host v2\n')
    }, 120_000)

    it("lands the command's write in the local workspace, with its mode", async () => {
      await sandbox.execute(
        'mkdir -p out && printf "#!/bin/sh\\necho ok\\n" > out/run.sh && chmod 750 out/run.sh',
      )
      expect(readFileSync(join(local, 'out/run.sh'), 'utf8')).toBe('#!/bin/sh\necho ok\n')
      expect(statSync(join(local, 'out/run.sh')).mode & 0o777).toBe(0o750)
    }, 120_000)

    it('deletes locally what the command deleted', async () => {
      writeFileSync(join(local, 'sandbox-deletes.txt'), 'x')
      await sandbox.execute('rm sandbox-deletes.txt')
      expect(existsSync(join(local, 'sandbox-deletes.txt'))).toBe(false)
    }, 120_000)

    it('deletes in the sandbox what the host deleted, and never brings it back', async () => {
      writeFileSync(join(local, 'host-deletes.txt'), 'x')
      expect((await sandbox.execute('cat host-deletes.txt')).stdout).toBe('x')
      rmSync(join(local, 'host-deletes.txt'))
      const result = await sandbox.execute('test -e host-deletes.txt; echo "exists=$?"')
      expect(result.stdout).toBe('exists=1\n')
      expect(existsSync(join(local, 'host-deletes.txt'))).toBe(false)
    }, 120_000)

    it('keeps the host version when both sides change a file, and saves the sandbox version', async () => {
      writeFileSync(join(local, 'both.txt'), 'base\n')
      const running = sandbox.execute('printf "sandbox\\n" > both.txt; sleep 4; echo done')
      await new Promise((resolve) => setTimeout(resolve, 2_000))
      writeFileSync(join(local, 'both.txt'), 'host\n')
      const error = await running.catch((e: unknown) => e)
      expect(error).toBeInstanceOf(WorkspaceMirrorConflictError)
      const conflict = error as WorkspaceMirrorConflictError
      expect(conflict.result).toMatchObject({ stdout: 'done\n', exitCode: 0 })
      expect(conflict.conflicts.map((c) => c.path)).toEqual(['both.txt'])
      expect(readFileSync(join(local, 'both.txt'), 'utf8')).toBe('host\n')
      const copy = conflict.conflicts[0]?.sandboxCopy ?? ''
      expect(readFileSync(copy, 'utf8')).toBe('sandbox\n')
      rmSync(join(copy, '..'), { recursive: true, force: true })
    }, 120_000)

    it('leaves the local .git alone and never copies a sandbox .git back', async () => {
      await sandbox.execute(
        'mkdir -p .git sub/.git && echo evil > .git/HEAD && echo x > sub/.git/config',
      )
      expect(readFileSync(join(local, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
      expect(existsSync(join(local, 'sub', '.git'))).toBe(false)
    }, 120_000)

    it('keeps the executable bit of a local file in the sandbox', async () => {
      writeFileSync(join(local, 'tool.sh'), 'echo ran\n')
      chmodSync(join(local, 'tool.sh'), 0o755)
      expect((await sandbox.execute('./tool.sh')).stdout).toBe('ran\n')
    }, 120_000)
  },
)
