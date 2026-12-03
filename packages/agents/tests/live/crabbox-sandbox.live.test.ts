import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

import {
  CrabboxSandbox,
  mintCrabboxLeaseId,
  probeCrabbox,
  SshFilesystem,
} from '../../src/sandbox-backends-entry.js'

/**
 * `CrabboxSandbox` against the real Crabbox CLI. Runs only with LOOPZERO_LIVE_CRABBOX=1; the CLI is
 * `crabbox` on PATH or LOOPZERO_CRABBOX_BIN, and it is skipped when that binary does not run.
 *
 * The capability check runs offline and needs no account. The lease lifecycle (warmup, exec, stop)
 * allocates a real machine on a provider that advertises claim-owned exec, which in Crabbox 0.84.0
 * is direct Daytona only; it runs only with LOOPZERO_LIVE_CRABBOX_LEASE=1 and Crabbox already
 * authenticated for that provider (for Daytona, DAYTONA_API_KEY in the environment). It costs
 * provider usage, and the lease is stopped at the end.
 */
const LIVE = process.env.LOOPZERO_LIVE_CRABBOX === '1'
const LEASE_LIVE = process.env.LOOPZERO_LIVE_CRABBOX_LEASE === '1'
const BIN = process.env.LOOPZERO_CRABBOX_BIN ?? 'crabbox'
const PROVIDER = process.env.LOOPZERO_CRABBOX_PROVIDER ?? 'daytona'

const repoDir = mkdtempSync(join(tmpdir(), 'crabbox-live-repo-'))
const target = {
  leaseId: mintCrabboxLeaseId(),
  repoDir,
  crabboxBin: BIN,
  provider: PROVIDER,
  ttl: '30m',
  idleTimeout: '10m',
}
const firstProbe = LIVE ? probeCrabbox(target) : undefined
const binaryRuns =
  firstProbe !== undefined && (firstProbe.ok || !firstProbe.reason.includes('was not found'))
if (LIVE && !binaryRuns)
  console.warn(
    `crabbox live test skipped: ${firstProbe?.ok === false ? firstProbe.reason : 'no probe'}`,
  )

afterAll(() => rmSync(repoDir, { recursive: true, force: true }))

describe.skipIf(!binaryRuns)('the real crabbox capability check', () => {
  it(`reports both capabilities for ${PROVIDER}`, () => {
    expect(probeCrabbox(target)).toEqual({
      ok: true,
      capability: { provider: PROVIDER, execution: true, currentRepoStop: true },
    })
  })

  it('refuses local-container, which lacks claim-owned exec', () => {
    const probe = probeCrabbox({ ...target, provider: 'local-container' })
    expect(probe.ok).toBe(false)
  })
})

describe.skipIf(!binaryRuns || !LEASE_LIVE)('CrabboxSandbox on a real lease', () => {
  writeFileSync(join(repoDir, 'from-host.txt'), 'seeded from the host\n')
  const sandbox = new CrabboxSandbox({ ...target, seedFrom: repoDir })
  const files = new SshFilesystem({ channel: sandbox })
  afterAll(async () => {
    await sandbox.remove()
  }, 600_000)

  it('warms the lease up and runs a command in the remote directory', async () => {
    const result = await sandbox.execute('pwd; exit 5')
    expect(result).toEqual({
      stdout: '/workspace/loopzero\n',
      stderr: '',
      exitCode: 5,
      timedOut: false,
    })
  }, 900_000)

  it('seeds the remote directory from the repository directory', async () => {
    expect((await sandbox.execute('cat from-host.txt')).stdout).toBe('seeded from the host\n')
  }, 120_000)

  it('lets a command read what a file tool wrote, and a file tool read what a command wrote', async () => {
    await files.writeFile('tools/written.txt', 'by write_file\n')
    expect((await sandbox.execute('cat tools/written.txt')).stdout).toBe('by write_file\n')
    await sandbox.execute('printf "by shell_exec\\n" > shell-made.txt')
    expect(await files.readFile('shell-made.txt')).toBe('by shell_exec\n')
  }, 120_000)

  it('uploads a file the next command reads', async () => {
    await sandbox.uploadFile('a.txt', 'hello')
    expect((await sandbox.execute('cat a.txt')).stdout).toBe('hello')
  }, 120_000)
})
