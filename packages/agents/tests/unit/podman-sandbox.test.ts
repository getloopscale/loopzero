import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DockerSandbox, SandboxNotAvailableError } from 'loopzero-sdk/sandbox'
import type { DockerRunner } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  assertRootlessPodman,
  DEFAULT_PODMAN_IMAGE,
  detectPodman,
  listPodmanSandboxContainers,
  PodmanCommandError,
  PodmanSandbox,
  removePodmanSandboxContainers,
} from '../../src/sandbox-backends-entry.js'
import type { PodmanProbeSpawn } from '../../src/sandbox-backends-entry.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'podman-sandbox-test-'))
  dirs.push(dir)
  return dir
}

function recorder(stdout = ''): { runner: DockerRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: DockerRunner = (args) => {
    calls.push([...args])
    return Promise.resolve({ stdout, stderr: '', code: 0, timedOut: false })
  }
  return { runner, calls }
}

/** The container name is random per run; replace it so two argvs compare. */
function withoutName(args: readonly string[]): string[] {
  const out = [...args]
  const at = out.indexOf('--name')
  if (at >= 0) out[at + 1] = '<name>'
  return out
}

describe('PodmanSandbox argument construction', () => {
  it('runs the exact DockerSandbox argv plus --userns=keep-id, so mounts, network and limits match docker', async () => {
    const dir = workspace()
    const podman = recorder()
    const docker = recorder()
    const shared = { workDir: dir, image: 'img:1', labels: { 'app.sandbox': '1' } }
    await new PodmanSandbox({ ...shared, runner: podman.runner }).execute('echo hi')
    await new DockerSandbox({ ...shared, runner: docker.runner }).execute('echo hi')

    const podmanRun = withoutName(podman.calls[0] ?? [])
    const dockerRun = withoutName(docker.calls[0] ?? [])
    expect(podmanRun.slice(0, 2)).toEqual(['run', '--userns=keep-id'])
    expect(podmanRun.filter((arg) => arg !== '--userns=keep-id')).toEqual(dockerRun)
    expect(podmanRun).toEqual(
      expect.arrayContaining([
        '--read-only',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--pids-limit',
        '512',
        '--network',
        'none',
      ]),
    )
    expect(podmanRun[podmanRun.indexOf('-v') + 1]).toBe(`${dir}:/workspace:rw`)
  })

  it('mounts the workspace read-only and opens the network only when asked', async () => {
    const { runner, calls } = recorder()
    await new PodmanSandbox({
      workDir: workspace(),
      readOnlyWorkspace: true,
      network: true,
      runner,
    }).execute('true')
    const run = calls[0] ?? []
    expect(run[run.indexOf('-v') + 1]).toMatch(/:\/workspace:ro$/)
    expect(run[run.indexOf('--network') + 1]).toBe('bridge')
  })

  it('defaults to a fully qualified image, which podman resolves without asking', async () => {
    const { runner, calls } = recorder()
    await new PodmanSandbox({ workDir: workspace(), runner }).execute('true')
    expect(calls[0]).toContain(DEFAULT_PODMAN_IMAGE)
    expect(DEFAULT_PODMAN_IMAGE).toBe('docker.io/library/alpine:3')
  })

  it('adds --userns only to run, leaving rm and ps untouched', async () => {
    const calls: string[][] = []
    const runner: DockerRunner = (args) => {
      calls.push([...args])
      return Promise.resolve({ stdout: '', stderr: '', code: 0, timedOut: false })
    }
    await new PodmanSandbox({ workDir: workspace(), runner, keepLast: { key: 's1' } }).execute(
      'true',
    )
    const others = calls.filter((call) => call[0] !== 'run')
    expect(others.length).toBeGreaterThan(0)
    for (const call of others) expect(call).not.toContain('--userns=keep-id')
  })

  it('offers no terminal, since the Docker Engine API it attaches through is not podman', () => {
    expect(
      new PodmanSandbox({ workDir: workspace(), runner: recorder().runner }).openTerminal,
    ).toBeUndefined()
  })

  it('reports a podman that cannot start as SandboxNotAvailableError', async () => {
    const sandbox = new PodmanSandbox({
      workDir: workspace(),
      podmanBin: '/nonexistent/podman-binary',
    })
    await expect(sandbox.execute('true')).rejects.toBeInstanceOf(SandboxNotAvailableError)
  })
})

describe('detectPodman and assertRootlessPodman', () => {
  const missing: PodmanProbeSpawn = () => ({
    status: null,
    stdout: '',
    stderr: '',
    error: Object.assign(new Error('spawn podman ENOENT'), { code: 'ENOENT' }),
  })
  const installed =
    (rootless: string): PodmanProbeSpawn =>
    (_bin, args) =>
      args[0] === '--version'
        ? { status: 0, stdout: 'podman version 4.9.3\n', stderr: '' }
        : { status: 0, stdout: `${rootless}\n`, stderr: '' }

  it('says podman is missing, naming the binary, and never throws', () => {
    expect(detectPodman('podman', missing)).toEqual({
      ok: false,
      reason: 'podman was not found on PATH',
    })
  })

  it('finds a real binary that is absent from this machine as missing', () => {
    expect(detectPodman('loopzero-no-such-podman-binary')).toEqual({
      ok: false,
      reason: 'loopzero-no-such-podman-binary was not found on PATH',
    })
  })

  it('reads the version and whether podman runs rootless', () => {
    expect(detectPodman('podman', installed('true'))).toEqual({
      ok: true,
      bin: 'podman',
      version: 'podman version 4.9.3',
      rootless: true,
    })
  })

  it('refuses a missing podman with a typed error', () => {
    expect(() => assertRootlessPodman('podman', missing)).toThrow(SandboxNotAvailableError)
    expect(() => assertRootlessPodman('podman', missing)).toThrow(
      /Podman sandbox unavailable: podman was not found on PATH/,
    )
  })

  it('refuses a rootful podman with a typed error', () => {
    expect(() => assertRootlessPodman('podman', installed('false'))).toThrow(/runs rootful/)
  })

  it('accepts a rootless podman', () => {
    expect(assertRootlessPodman('podman', installed('true')).rootless).toBe(true)
  })
})

describe('podman container listing', () => {
  const ps = JSON.stringify([
    {
      Id: 'abc',
      Names: ['loopzero-sbx-1'],
      State: 'running',
      Image: 'docker.io/library/alpine:3',
      Labels: { 'app.sandbox': '1', 'app.session': 'main' },
    },
    {
      Id: 'def',
      Names: ['loopzero-sbx-2'],
      State: 'exited',
      Image: 'docker.io/library/alpine:3',
      Labels: null,
    },
  ])

  it('lists by label filter from podman ps --format json', async () => {
    const { runner, calls } = recorder(ps)
    const found = await listPodmanSandboxContainers({ 'app.sandbox': '1' }, { runner })
    expect(calls[0]).toEqual(['ps', '-a', '--filter', 'label=app.sandbox=1', '--format', 'json'])
    expect(found).toEqual([
      {
        id: 'abc',
        name: 'loopzero-sbx-1',
        state: 'running',
        image: 'docker.io/library/alpine:3',
        labels: { 'app.sandbox': '1', 'app.session': 'main' },
      },
      {
        id: 'def',
        name: 'loopzero-sbx-2',
        state: 'exited',
        image: 'docker.io/library/alpine:3',
        labels: {},
      },
    ])
  })

  it('refuses an empty label set, which would select every container on the host', async () => {
    await expect(listPodmanSandboxContainers({}, { runner: recorder().runner })).rejects.toThrow(
      /At least one label/,
    )
  })

  it('removes the stopped ones and leaves a running one unless asked', async () => {
    const { runner, calls } = recorder(ps)
    const kept = await removePodmanSandboxContainers({ 'app.sandbox': '1' }, { runner })
    expect(calls[1]).toEqual(['rm', '-f', 'def'])
    expect(kept.skippedRunning.map((c) => c.id)).toEqual(['abc'])
    calls.length = 0
    const all = await removePodmanSandboxContainers(
      { 'app.sandbox': '1' },
      { runner, includeRunning: true },
    )
    expect(calls[1]).toEqual(['rm', '-f', 'abc', 'def'])
    expect(all.removed).toHaveLength(2)
  })

  it('turns a failed podman ps into PodmanCommandError carrying its stderr', async () => {
    const runner: DockerRunner = () =>
      Promise.resolve({ stdout: '', stderr: 'cannot connect', code: 125, timedOut: false })
    const error = await listPodmanSandboxContainers({ 'app.sandbox': '1' }, { runner }).catch(
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(PodmanCommandError)
    expect(error).toMatchObject({
      code: 'sandbox_podman_error',
      subcommand: 'ps',
      exitCode: 125,
      stderr: 'cannot connect',
    })
  })
})
