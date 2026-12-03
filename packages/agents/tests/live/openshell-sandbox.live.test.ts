import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  OpenShellSandbox,
  probeOpenShell,
  SshFilesystem,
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
 * deletes it at the end.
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
