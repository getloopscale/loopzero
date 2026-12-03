import { spawnSync } from 'node:child_process'

import type { DockerRunner } from 'loopzero-agents/sandbox'
import { DockerSandbox } from 'loopzero-agents/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { createDockerBackend, MAIN_SESSION_KEY, readSandboxBackend, SESSION_LABEL } from '../src/sandbox/sandbox-mode.js'
import { resolveToolSettings, toolSettingsForSession } from '../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'
import { enforced } from './tool-start-fixtures.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function recorder(): { runner: DockerRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: DockerRunner = (args) => {
    calls.push([...args])
    return Promise.resolve({ stdout: '', stderr: '', code: 0, timedOut: false })
  }
  return { runner, calls }
}

function mountOf(call: string[]): string | undefined {
  return call[call.indexOf('-v') + 1]
}

describe('readSandboxBackend', () => {
  it('defaults to the host sandbox and accepts docker, podman and ssh', () => {
    expect(readSandboxBackend({})).toBe('bwrap')
    expect(readSandboxBackend({ LOOPCLAW_SANDBOX_BACKEND: ' docker ' })).toBe('docker')
    expect(readSandboxBackend({ LOOPCLAW_SANDBOX_BACKEND: 'podman' })).toBe('podman')
    expect(readSandboxBackend({ LOOPCLAW_SANDBOX_BACKEND: 'ssh' })).toBe('ssh')
  })

  it('refuses an unknown value, listing the accepted ones', () => {
    expect(() => readSandboxBackend({ LOOPCLAW_SANDBOX_BACKEND: 'firecracker' })).toThrow(/one of bwrap, docker, podman, ssh, openshell, crabbox, mxc; got "firecracker"/)
    expect(() => resolveToolSettings({ LOOPCLAW_SANDBOX_BACKEND: 'lxc' }, '/nonexistent')).toThrow(LoopClawConfigError)
  })
})

describe('LOOPCLAW_SANDBOX_BACKEND=docker', () => {
  function settingsFor(sandbox: string | undefined, dockerRunner: DockerRunner) {
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'docker', ...(sandbox === undefined ? {} : { LOOPCLAW_SANDBOX: sandbox }) }
    return { env, settings: resolveToolSettings(env, workspace.path, { detect: enforced, dockerRunner }) }
  }

  it('builds a DockerSandbox mounting the tool root read-write under workspace-write', async () => {
    const { runner, calls } = recorder()
    const { settings } = settingsFor(undefined, runner)
    expect(settings.sandbox).toBeInstanceOf(DockerSandbox)
    await settings.sandbox.execute('true')
    expect(mountOf(calls[0] ?? [])).toBe(`${settings.toolRoot}:/workspace:rw`)
    expect(calls[0]).toEqual(expect.arrayContaining(['--label', 'loopclaw.sandbox=1', '--label', 'loopclaw.session=main']))
    expect(calls[0]).not.toContain('--rm')
    expect(calls[0]).toEqual(expect.arrayContaining(['--label', 'loopclaw.sandbox=1']))
  })

  it('keeps the latest container of a session and removes the earlier exited ones (keepLast)', async () => {
    const calls: string[][] = []
    const runner: DockerRunner = (args) => {
      calls.push([...args])
      const stdout = args[0] === 'ps' ? 'old\n' : ''
      return Promise.resolve({ stdout, stderr: '', code: 0, timedOut: false })
    }
    const { settings } = settingsFor(undefined, runner)
    await settings.sandbox.execute('true')
    expect(calls[0]).not.toContain('--rm')
    expect(calls.some((call) => call[0] === 'rm' && call.includes('old'))).toBe(true)
  })

  it('mounts the tool root read-only for a read-only session', async () => {
    const { runner, calls } = recorder()
    const { env, settings } = settingsFor('workspace-write', runner)
    const session = toolSettingsForSession(settings, { ...env, LOOPCLAW_SANDBOX_SESSIONS: 'non-main' }, MAIN_SESSION_KEY, {
      dockerRunner: runner,
    })
    expect(session).toBe(settings)
    const readOnly = settingsFor('read-only', runner).settings
    await readOnly.sandbox.execute('touch x')
    expect(mountOf(calls[0] ?? [])).toBe(`${readOnly.toolRoot}:/workspace:ro`)
  })

  it('pins the docker options: labels name the sandbox and its session, readOnlyWorkspace follows the mode', async () => {
    const { runner, calls } = recorder()
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    for (const [mode, access] of [
      ['workspace-write', 'rw'],
      ['read-only', 'ro'],
    ] as const) {
      calls.length = 0
      await createDockerBackend(mode, workspace.path, { dockerRunner: runner }, 'chat-7').execute('true')
      const run = calls[0] ?? []
      expect(mountOf(run)).toBe(`${workspace.path}:/workspace:${access}`)
      expect(run).toEqual(expect.arrayContaining(['--label', 'loopclaw.sandbox=1', '--label', 'loopclaw.session=chat-7']))
    }
  })

  it('refuses danger-full-access, naming it, rather than downgrading', () => {
    const { runner } = recorder()
    expect(() => settingsFor('danger-full-access', runner)).toThrow(/cannot honor LOOPCLAW_SANDBOX=danger-full-access/)
  })
})

const dockerUp = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0

// A cold runner may pull the image before the first container starts; the 5 s default is too short.
const DOCKER_COLD_START_TIMEOUT_MS = 120_000

/** Containers this test's session started: the backend keeps the latest one of a session on purpose. */
function sessionContainers(session: string): string[] {
  const listed = spawnSync('docker', ['ps', '-aq', '--filter', `label=${SESSION_LABEL}=${session}`], { encoding: 'utf8' })
  return listed.stdout.split('\n').filter((id) => id !== '')
}

describe.skipIf(!dockerUp)('docker backend against a real daemon (skipped: `docker info` fails)', () => {
  it('runs shell_exec in the image and refuses a write under read-only', async () => {
    const workspace = makeHostToolsWorkspace()
    cleanups.push(() => workspace.remove())
    // A session of its own, so the cleanup removes this test's containers and never a running loopclaw's.
    const session = `test-${String(process.pid)}-${String(Date.now())}`
    cleanups.push(() => {
      const ids = sessionContainers(session)
      if (ids.length > 0) spawnSync('docker', ['rm', '-f', ...ids], { stdio: 'ignore' })
    })
    const rw = createDockerBackend('workspace-write', workspace.path, {}, session)
    const os = await rw.execute('cat /etc/os-release')
    expect(os.stdout).toMatch(/Alpine/)
    const ro = createDockerBackend('read-only', workspace.path, {}, session)
    const write = await ro.execute('echo hi > /workspace/f.txt')
    expect(write.exitCode).not.toBe(0)
    expect(write.stderr).toMatch(/Read-only file system/)
  }, DOCKER_COLD_START_TIMEOUT_MS)
})
