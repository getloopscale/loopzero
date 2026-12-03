import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import { SandboxNotAvailableError, SandboxSecurityError } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  CRABBOX_LEASE_ID_PATTERN,
  CrabboxCommandError,
  crabboxExecArgs,
  CrabboxLeaseRetiredError,
  CrabboxSandbox,
  crabboxWarmupArgs,
  mintCrabboxLeaseId,
  parseCrabboxCapability,
  parseCrabboxInspection,
  probeCrabbox,
  validateCrabboxConfig,
  SshFilesystem,
} from '../../src/sandbox-backends-entry.js'
import type { CrabboxProbeSpawn } from '../../src/sandbox-backends-entry.js'
import { scriptedSpawn } from './cli-spawn-fixture.js'
import type { CliAnswer, SpawnCall } from './cli-spawn-fixture.js'

const LEASE = 'cbx_0123456789ab'

/** `crabbox exec --check` as crabbox 0.84.0 printed it on 2026-12-03 (also the documented example). */
const RECORDED_DAYTONA_CHECK =
  '{"provider":"daytona","target":"linux","execution":true,"currentRepoStop":true}\n'
/** The same check for a provider without the capabilities (crabbox 0.84.0, 2026-12-03). */
const RECORDED_LOCAL_CONTAINER_CHECK =
  '{"provider":"local-container","target":"linux","execution":false,"currentRepoStop":false}\n'
/** `crabbox exec` for a lease with no claim, crabbox 0.84.0 (exit 2). */
const RECORDED_NO_CLAIM = `exec requires an existing, resource-bound repository claim for ${LEASE}\n`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A Crabbox whose lease warms up and inspects as `state`; `exec` runs the box command on this machine. */
function crabbox(
  options: {
    state?: string
    check?: string
    overrides?: (call: SpawnCall) => CliAnswer | undefined
  } = {},
) {
  return scriptedSpawn((call) => {
    const override = options.overrides?.(call)
    if (override !== undefined) return override
    const [sub] = call.args
    if (sub === 'exec' && call.args.includes('--check'))
      return { stdout: options.check ?? RECORDED_DAYTONA_CHECK }
    if (sub === 'exec') {
      const command = call.args.slice(call.args.indexOf('--') + 1)
      return spawn(command[0] ?? '/bin/sh', command.slice(1), { detached: true, stdio: 'pipe' })
    }
    if (sub === 'warmup') return { stdout: 'ssh -i token-bearing-secret box\n' }
    if (sub === 'inspect') {
      const state = options.state ?? 'started'
      return { stdout: JSON.stringify({ id: LEASE, state, ready: state === 'started' }) }
    }
    if (sub === 'stop') return { stdout: '' }
    return { stderr: `unexpected ${call.args.join(' ')}`, code: 64 }
  })
}

function sandbox(
  spawnFake: ReturnType<typeof crabbox>['spawn'],
  remoteWorkDir: string,
  extra: Partial<ConstructorParameters<typeof CrabboxSandbox>[0]> = {},
) {
  return new CrabboxSandbox({
    leaseId: LEASE,
    repoDir: tempDir('crabbox-repo-'),
    remoteWorkDir,
    spawn: spawnFake,
    ...extra,
  })
}

describe('validateCrabboxConfig', () => {
  it('refuses a lease id outside the fixed cbx_ form', () => {
    expect(() => validateCrabboxConfig({ leaseId: 'cbx_XYZ', repoDir: '/repo' })).toThrow(
      ConfigurationError,
    )
  })

  it('refuses a relative repository directory', () => {
    expect(() => validateCrabboxConfig({ leaseId: LEASE, repoDir: 'repo' })).toThrow(
      /repoDir must be an absolute path/,
    )
  })

  it('refuses a ttl that crabbox would not parse', () => {
    expect(() =>
      validateCrabboxConfig({ leaseId: LEASE, repoDir: '/repo', ttl: '2 hours' }),
    ).toThrow(/ttl/)
  })

  it('mints ids the pattern accepts', () => {
    expect(mintCrabboxLeaseId()).toMatch(CRABBOX_LEASE_ID_PATTERN)
  })
})

describe('the crabbox protocol', () => {
  it('warms the fixed lease up with the loopzero slug and keeps it', () => {
    expect(
      crabboxWarmupArgs({
        leaseId: LEASE,
        repoDir: '/r',
        provider: 'daytona',
        machineClass: 'small',
        ttl: '2h',
        idleTimeout: '30m',
      }),
    ).toEqual([
      'warmup',
      '--provider',
      'daytona',
      '--class',
      'small',
      '--lease-id',
      LEASE,
      '--slug',
      'loopzero-sandbox',
      '--keep',
      '--ttl',
      '2h',
      '--idle-timeout',
      '30m',
    ])
  })

  it('runs a script literally through /bin/sh -c with its positional arguments', () => {
    expect(crabboxExecArgs(LEASE, 'echo "$1"', ['a b'])).toEqual([
      'exec',
      '--id',
      LEASE,
      '--',
      '/bin/sh',
      '-c',
      'echo "$1"',
      'loopzero-crabbox',
      'a b',
    ])
  })

  it('reads the recorded capability check', () => {
    expect(parseCrabboxCapability(RECORDED_DAYTONA_CHECK)).toEqual({
      provider: 'daytona',
      execution: true,
      currentRepoStop: true,
    })
  })

  it('refuses a capability check without both booleans', () => {
    expect(() => parseCrabboxCapability('{"execution":true}')).toThrow(CrabboxCommandError)
  })

  it('treats started, running and ready as ready', () => {
    for (const state of ['started', 'running', 'ready']) {
      expect(parseCrabboxInspection(JSON.stringify({ id: LEASE, state }), LEASE).ready).toBe(true)
    }
  })

  it('refuses an inspection that describes another lease', () => {
    expect(() =>
      parseCrabboxInspection(JSON.stringify({ id: 'cbx_aaaaaaaaaaaa', state: 'started' }), LEASE),
    ).toThrow(/requested lease/)
  })
})

describe('CrabboxSandbox', () => {
  it('checks, warms up, inspects and creates the remote directory before the first command', async () => {
    const remote = join(tempDir('crabbox-box-'), 'work')
    const { spawn: fake, calls } = crabbox()
    const box = sandbox(fake, remote, { provider: 'daytona' })
    const result = await box.execute('pwd; echo err >&2; exit 4')
    expect(result).toEqual({ stdout: `${remote}\n`, stderr: 'err\n', exitCode: 4, timedOut: false })
    expect(
      calls.map((call) => call.args[0] + (call.args.includes('--check') ? ' --check' : '')),
    ).toEqual(['exec --check', 'warmup', 'inspect', 'exec', 'exec'])
    expect(calls[0]?.args).toEqual(['exec', '--check', '--provider', 'daytona'])
  })

  it('runs every crabbox call from the repository that owns the claim', async () => {
    const { spawn: fake, calls } = crabbox()
    const repoDir = tempDir('crabbox-repo-')
    const box = new CrabboxSandbox({
      leaseId: LEASE,
      repoDir,
      remoteWorkDir: tempDir('crabbox-box-'),
      spawn: fake,
    })
    await box.execute('true')
    expect(new Set(calls.map((call) => call.options.cwd))).toEqual(new Set([repoDir]))
  })

  it('provisions once for several commands', async () => {
    const { spawn: fake, calls } = crabbox()
    const box = sandbox(fake, tempDir('crabbox-box-'))
    await box.execute('true')
    await box.execute('true')
    expect(calls.filter((call) => call.args[0] === 'warmup')).toHaveLength(1)
  })

  it('refuses a provider without the capabilities before allocating anything', async () => {
    const { spawn: fake, calls } = crabbox({ check: RECORDED_LOCAL_CONTAINER_CHECK })
    const box = sandbox(fake, tempDir('crabbox-box-'), { provider: 'local-container' })
    await expect(box.execute('true')).rejects.toThrow(SandboxNotAvailableError)
    expect(calls.some((call) => call.args[0] === 'warmup')).toBe(false)
  })

  it('never quotes warmup output, which can carry tokens', async () => {
    const { spawn: fake } = crabbox({
      overrides: (call) =>
        call.args[0] === 'warmup'
          ? { stdout: 'ssh -i token-bearing-secret box', stderr: 'token-bearing-secret', code: 1 }
          : undefined,
    })
    const error = await sandbox(fake, tempDir('crabbox-box-'))
      .execute('true')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CrabboxCommandError)
    expect((error as Error).message).not.toContain('token-bearing-secret')
  })

  it('raises CrabboxLeaseRetiredError when warmup fails on a released lease', async () => {
    const { spawn: fake } = crabbox({
      state: 'released',
      overrides: (call) => (call.args[0] === 'warmup' ? { code: 1 } : undefined),
    })
    await expect(sandbox(fake, tempDir('crabbox-box-')).execute('true')).rejects.toThrow(
      CrabboxLeaseRetiredError,
    )
  })

  it('refuses a lease that is not ready, naming its state', async () => {
    const { spawn: fake } = crabbox({ state: 'provisioning' })
    await expect(sandbox(fake, tempDir('crabbox-box-')).execute('true')).rejects.toThrow(
      /not ready \(state provisioning\)/,
    )
  })

  it('raises CrabboxCommandError with the recorded claim error when exec is refused', async () => {
    const { spawn: fake } = crabbox({
      overrides: (call) =>
        call.args[0] === 'exec' && !call.args.includes('--check')
          ? { stderr: RECORDED_NO_CLAIM, code: 2 }
          : undefined,
    })
    await expect(sandbox(fake, tempDir('crabbox-box-')).execute('true')).rejects.toThrow(
      /resource-bound repository claim/,
    )
  })

  it('kills the box command on timeout and reports 124', async () => {
    const remote = tempDir('crabbox-box-')
    const { spawn: fake } = crabbox()
    const box = sandbox(fake, remote)
    await box.ensureReady()
    const result = await box.execute('sleep 1; touch survived', { timeoutMs: 200 })
    expect(result).toMatchObject({ exitCode: 124, timedOut: true })
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(() => readFileSync(join(remote, 'survived'))).toThrow(/ENOENT/)
  })

  it('uploads a file into the remote directory through exec stdin', async () => {
    const remote = tempDir('crabbox-box-')
    const { spawn: fake } = crabbox()
    await sandbox(fake, remote).uploadFile('d/x.txt', Buffer.from([0, 1, 2]))
    expect([...readFileSync(join(remote, 'd/x.txt'))]).toEqual([0, 1, 2])
  })

  it('refuses an upload outside the remote directory before calling crabbox', async () => {
    const { spawn: fake, calls } = crabbox()
    await expect(
      sandbox(fake, '/workspace/loopzero').uploadFile('/etc/passwd', 'x'),
    ).rejects.toThrow(SandboxSecurityError)
    expect(calls).toEqual([])
  })

  it('releases the lease with a repository-scoped stop', async () => {
    const { spawn: fake, calls } = crabbox()
    await sandbox(fake, '/workspace/loopzero').remove()
    expect(calls.map((call) => call.args)).toEqual([['stop', '--current-repo', '--id', LEASE]])
  })
})

describe('probeCrabbox', () => {
  const answering =
    (stdout: string, status = 0): CrabboxProbeSpawn =>
    () => ({ status, stdout, stderr: '' })

  it('accepts a provider that advertises both capabilities', () => {
    expect(
      probeCrabbox(
        { leaseId: LEASE, repoDir: '/repo', provider: 'daytona' },
        answering(RECORDED_DAYTONA_CHECK),
      ),
    ).toEqual({
      ok: true,
      capability: { provider: 'daytona', execution: true, currentRepoStop: true },
    })
  })

  it('refuses one that lacks them, naming the provider', () => {
    const probe = probeCrabbox(
      { leaseId: LEASE, repoDir: '/repo', provider: 'local-container' },
      answering(RECORDED_LOCAL_CONTAINER_CHECK),
    )
    expect(probe.ok).toBe(false)
    expect(probe.ok ? '' : probe.reason).toContain(
      'Crabbox provider local-container lacks claim-owned exec',
    )
  })

  it('says the CLI is missing when it cannot be spawned', () => {
    const missing: CrabboxProbeSpawn = () => ({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
    })
    expect(probeCrabbox({ leaseId: LEASE, repoDir: '/repo' }, missing)).toEqual({
      ok: false,
      reason: 'crabbox was not found on PATH',
    })
  })

  it('runs the check from the repository directory', () => {
    let cwd = ''
    probeCrabbox({ leaseId: LEASE, repoDir: '/the/repo' }, (_bin, _args, dir) => {
      cwd = dir
      return { status: 0, stdout: RECORDED_DAYTONA_CHECK, stderr: '' }
    })
    expect(cwd).toBe('/the/repo')
  })
})

describe('CrabboxSandbox with an SshFilesystem on the same lease', () => {
  function shared() {
    const remote = join(tempDir('crabbox-box-'), 'work')
    const local = tempDir('crabbox-local-')
    writeFileSync(join(local, 'seeded.txt'), 'from the host\n')
    const box = sandbox(crabbox().spawn, remote, { seedFrom: local })
    return { box, files: new SshFilesystem({ channel: box }), local }
  }

  it('seeds the remote directory from the local workspace on first use', async () => {
    const { box } = shared()
    expect((await box.execute('cat seeded.txt')).stdout).toBe('from the host\n')
  })

  it('lets a command read what a file tool wrote', async () => {
    const { box, files } = shared()
    await files.writeFile('dir/written.txt', 'by the file tool\n')
    expect((await box.execute('cat dir/written.txt')).stdout).toBe('by the file tool\n')
  })

  it('lets a file tool read what a command wrote', async () => {
    const { box, files } = shared()
    await box.execute('printf "by the shell\\n" > made.txt')
    expect(await files.readFile('made.txt')).toBe('by the shell\n')
    expect(await files.list('.')).toEqual(['made.txt', 'seeded.txt'])
  })

  it('works on the remote copy: the local workspace is not changed', async () => {
    const { box, files, local } = shared()
    await files.writeFile('seeded.txt', 'edited remotely\n')
    expect((await box.execute('cat seeded.txt')).stdout).toBe('edited remotely\n')
    expect(readFileSync(join(local, 'seeded.txt'), 'utf8')).toBe('from the host\n')
  })

  it('claims the lease from repoDir for the file operations too', async () => {
    const { spawn: fake, calls } = crabbox()
    const repoDir = tempDir('crabbox-repo-')
    const box = sandbox(fake, join(tempDir('crabbox-box-'), 'work'), { repoDir })
    await new SshFilesystem({ channel: box }).writeFile('a.txt', 'x')
    const execs = calls.filter((call) => call.args[0] === 'exec' && !call.args.includes('--check'))
    expect(execs.length).toBeGreaterThan(0)
    expect(new Set(execs.map((call) => call.options.cwd))).toEqual(new Set([repoDir]))
  })
})
