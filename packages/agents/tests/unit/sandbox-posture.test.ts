import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DockerSandbox,
  LinuxSandbox,
  LocalSandbox,
  SandboxNotAvailableError,
  writableRootsFor,
} from 'loopzero-sdk/sandbox'
import type { BwrapDetection, DockerRunner } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  assertHostToolsPosture,
  assertSandboxBackendReachable,
  buildSandboxBackendFor,
  CrabboxSandbox,
  isSandboxEnforced,
  MxcSandbox,
  narrowSandboxModeForSession,
  OpenShellSandbox,
  parseSandboxBackendKind,
  parseSandboxModeSetting,
  parseSessionSandboxScope,
  PodmanSandbox,
  readSshTargetSettings,
  SandboxPostureError,
  sandboxPostureReportLines,
  SshSandbox,
} from '../../src/sandbox-backends-entry.js'
import type {
  HostToolsPostureInput,
  PodmanProbeSpawn,
  SandboxSettingNames,
  SshTarget,
} from '../../src/sandbox-backends-entry.js'

const NAMES: SandboxSettingNames = {
  mode: 'APP_SANDBOX',
  sessions: 'APP_SANDBOX_SESSIONS',
  backend: 'APP_SANDBOX_BACKEND',
  hostTools: 'APP_HOST_TOOLS',
  ssh: {
    host: 'APP_SSH_HOST',
    user: 'APP_SSH_USER',
    port: 'APP_SSH_PORT',
    identityFile: 'APP_SSH_KEY',
    remoteWorkDir: 'APP_SSH_DIR',
    knownHostsFile: 'APP_SSH_KNOWN_HOSTS',
  },
}

const enforcedBwrap = (): BwrapDetection => ({ ok: true, bin: '/usr/bin/bwrap' })
const missingBwrap = (): BwrapDetection => ({ ok: false, reason: 'bwrap not found on PATH' })
const silent = (): void => undefined

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function tempDir(base: string = tmpdir()): string {
  mkdirSync(base, { recursive: true, mode: 0o700 })
  const dir = realpathSync(mkdtempSync(join(base, 'sandbox-posture-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A workspace outside `/tmp`, which the `workspace-write` sandbox leaves writable. */
function workspaceOutsideTmp(): { readonly workspace: string; readonly toolRoot: string } {
  const workspace = tempDir(join(homedir(), '.cache', 'loopzero-agents-tests'))
  const toolRoot = join(workspace, 'files')
  mkdirSync(toolRoot)
  return { workspace, toolRoot }
}

function refusal(run: () => unknown): SandboxPostureError {
  try {
    run()
  } catch (error) {
    if (error instanceof SandboxPostureError) return error
    throw error
  }
  throw new Error('expected a SandboxPostureError, nothing was thrown')
}

describe('parseSandboxModeSetting', () => {
  it('reads blank as the fallback and a mode as itself', () => {
    expect(
      parseSandboxModeSetting(undefined, { setting: NAMES.mode, fallback: 'workspace-write' }),
    ).toBe('workspace-write')
    expect(parseSandboxModeSetting('  ', { setting: NAMES.mode, fallback: 'read-only' })).toBe(
      'read-only',
    )
    expect(
      parseSandboxModeSetting(' danger-full-access ', {
        setting: NAMES.mode,
        fallback: 'read-only',
      }),
    ).toBe('danger-full-access')
  })

  it('refuses any other value, naming the setting and the three modes', () => {
    const error = refusal(() =>
      parseSandboxModeSetting('docker', { setting: NAMES.mode, fallback: 'workspace-write' }),
    )
    expect(error.setting).toBe('APP_SANDBOX')
    expect(error.code).toBe('sandbox_posture_refused')
    expect(error.message).toBe(
      'APP_SANDBOX must be one of read-only, workspace-write, danger-full-access; got "docker"',
    )
    expect(Object.hasOwn(error, 'cause')).toBe(false)
  })
})

describe('parseSessionSandboxScope', () => {
  it('reads blank and all as all, non-main as itself', () => {
    expect(parseSessionSandboxScope(undefined, NAMES.sessions)).toBe('all')
    expect(parseSessionSandboxScope(' all ', NAMES.sessions)).toBe('all')
    expect(parseSessionSandboxScope(' non-main ', NAMES.sessions)).toBe('non-main')
  })

  it('refuses any other value, naming the setting', () => {
    const error = refusal(() => parseSessionSandboxScope('agent', NAMES.sessions))
    expect(error.setting).toBe('APP_SANDBOX_SESSIONS')
    expect(error.message).toBe('APP_SANDBOX_SESSIONS must be one of all, non-main; got "agent"')
  })
})

describe('narrowSandboxModeForSession', () => {
  it('gives every session the chosen mode under all, and the main session under non-main', () => {
    expect(narrowSandboxModeForSession('danger-full-access', 'all', 'dm-1', 'main')).toBe(
      'danger-full-access',
    )
    expect(narrowSandboxModeForSession('danger-full-access', 'non-main', 'main', 'main')).toBe(
      'danger-full-access',
    )
  })

  it('never gives a non-main session more than workspace-write, nor more than read-only when that was chosen', () => {
    expect(narrowSandboxModeForSession('danger-full-access', 'non-main', 'dm-1', 'main')).toBe(
      'workspace-write',
    )
    expect(narrowSandboxModeForSession('workspace-write', 'non-main', 'dm-1', 'main')).toBe(
      'workspace-write',
    )
    expect(narrowSandboxModeForSession('read-only', 'non-main', 'dm-1', 'main')).toBe('read-only')
  })
})

describe('parseSandboxBackendKind', () => {
  it('reads blank as bwrap and each kind as itself', () => {
    expect(parseSandboxBackendKind(' ', NAMES.backend)).toBe('bwrap')
    for (const kind of ['bwrap', 'docker', 'podman', 'ssh', 'openshell', 'crabbox', 'mxc'] as const)
      expect(parseSandboxBackendKind(kind, NAMES.backend)).toBe(kind)
  })

  it('refuses any other value, naming the setting and the seven kinds', () => {
    const error = refusal(() => parseSandboxBackendKind('firecracker', NAMES.backend))
    expect(error.setting).toBe('APP_SANDBOX_BACKEND')
    expect(error.message).toBe(
      'APP_SANDBOX_BACKEND must be one of bwrap, docker, podman, ssh, openshell, crabbox, mxc; got "firecracker"',
    )
  })
})

/** A key file that exists; its content is a placeholder, never key material. */
function keyFile(): string {
  const path = join(tempDir(), 'id_test')
  writeFileSync(path, 'placeholder\n', { mode: 0o600 })
  return path
}

function sshValues(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    APP_SSH_HOST: 'build.example.com',
    APP_SSH_USER: 'agent',
    APP_SSH_KEY: keyFile(),
    APP_SSH_DIR: '/srv/work',
    ...overrides,
  }
}

describe('readSshTargetSettings', () => {
  it('reads the target, with the port and known_hosts file when set', () => {
    const knownHostsFile = keyFile()
    const values = sshValues({ APP_SSH_PORT: ' 2222 ', APP_SSH_KNOWN_HOSTS: knownHostsFile })
    expect(readSshTargetSettings(values, NAMES, { sshBin: '/usr/bin/ssh' })).toEqual({
      host: 'build.example.com',
      user: 'agent',
      identityFile: values.APP_SSH_KEY,
      remoteWorkDir: '/srv/work',
      port: 2222,
      knownHostsFile,
      sshBin: '/usr/bin/ssh',
    })
  })

  for (const setting of ['APP_SSH_HOST', 'APP_SSH_USER', 'APP_SSH_KEY', 'APP_SSH_DIR']) {
    it(`refuses a blank ${setting}, naming it`, () => {
      const error = refusal(() => readSshTargetSettings(sshValues({ [setting]: ' ' }), NAMES))
      expect(error.setting).toBe(setting)
      expect(error.message).toBe(`APP_SANDBOX_BACKEND=ssh needs ${setting}`)
    })
  }

  it('refuses a port that is not digits before anything else, naming the port setting', () => {
    const error = refusal(() => readSshTargetSettings({ APP_SSH_PORT: '22x' }, NAMES))
    expect(error.setting).toBe('APP_SSH_PORT')
    expect(error.message).toBe('APP_SSH_PORT must be a port number; got "22x"')
  })

  it('carries the validation refusal as the cause, naming the setting of the field it is about', () => {
    const error = refusal(() =>
      readSshTargetSettings(sshValues({ APP_SSH_DIR: 'relative' }), NAMES),
    )
    expect(error.setting).toBe('APP_SSH_DIR')
    expect(error.message).toMatch(
      /^APP_SANDBOX_BACKEND=ssh: SSH sandbox remoteWorkDir must be an absolute POSIX path/,
    )
    expect((error.cause as { code?: string }).code).toBe('invalid_ssh_sandbox_config')
  })

  it('names the key setting for a key file that does not exist', () => {
    expect(
      refusal(() =>
        readSshTargetSettings(sshValues({ APP_SSH_KEY: '/nonexistent/id_test' }), NAMES),
      ).setting,
    ).toBe('APP_SSH_KEY')
  })

  it('names the port setting for a port out of range', () => {
    const error = refusal(() => readSshTargetSettings(sshValues({ APP_SSH_PORT: '70000' }), NAMES))
    expect(error.message).toMatch(/port must be an integer from 1 to 65535/)
    expect(error.setting).toBe('APP_SSH_PORT')
  })

  it('names the host setting for a host that could be read as an option', () => {
    expect(
      refusal(() => readSshTargetSettings(sshValues({ APP_SSH_HOST: '-oProxyCommand' }), NAMES))
        .setting,
    ).toBe('APP_SSH_HOST')
  })
})

const noDocker: DockerRunner = () => Promise.reject(new Error('no docker in this test'))

describe('buildSandboxBackendFor', () => {
  it('builds the SDK backend for bwrap, kernel-confined where bubblewrap works', () => {
    const dir = tempDir()
    const sandbox = buildSandboxBackendFor('bwrap', 'workspace-write', dir, {
      names: NAMES,
      detect: enforcedBwrap,
      warn: silent,
    })
    expect(sandbox).toBeInstanceOf(LinuxSandbox)
    expect(isSandboxEnforced(sandbox)).toBe(true)
    const fallback = buildSandboxBackendFor('bwrap', 'workspace-write', dir, {
      names: NAMES,
      detect: missingBwrap,
      warn: silent,
    })
    expect(fallback).toBeInstanceOf(LocalSandbox)
    expect(isSandboxEnforced(fallback)).toBe(false)
  })

  it('builds labelled, enforced containers for docker and podman', () => {
    const dir = tempDir()
    const options = {
      names: NAMES,
      containerLabels: { 'app.sandbox': '1' },
      keepLastKey: 'dm-1',
      dockerRunner: noDocker,
      podmanRunner: noDocker,
    }
    const docker = buildSandboxBackendFor('docker', 'read-only', dir, options)
    const podman = buildSandboxBackendFor('podman', 'workspace-write', dir, options)
    expect(docker).toBeInstanceOf(DockerSandbox)
    expect(podman).toBeInstanceOf(PodmanSandbox)
    expect(isSandboxEnforced(docker)).toBe(true)
    expect(isSandboxEnforced(podman)).toBe(true)
  })

  for (const kind of ['docker', 'podman'] as const) {
    it(`gives a ${kind} container the labels, keeps its latest one and mounts the workspace by mode`, async () => {
      const dir = tempDir()
      const calls: string[][] = []
      const runner: DockerRunner = (args) => {
        calls.push([...args])
        return Promise.resolve({
          stdout: args[0] === 'ps' ? 'old\n' : '',
          stderr: '',
          code: 0,
          timedOut: false,
        })
      }
      for (const [mode, access] of [
        ['workspace-write', 'rw'],
        ['read-only', 'ro'],
      ] as const) {
        calls.length = 0
        const sandbox = buildSandboxBackendFor(kind, mode, dir, {
          names: NAMES,
          containerLabels: { 'app.sandbox': '1', 'app.session': 'dm-1' },
          keepLastKey: 'dm-1',
          dockerRunner: runner,
          podmanRunner: runner,
        })
        await sandbox.execute('true')
        const run = calls[0] ?? []
        expect(run[run.indexOf('-v') + 1]).toBe(`${dir}:/workspace:${access}`)
        expect(run).toEqual(
          expect.arrayContaining(['--label', 'app.sandbox=1', '--label', 'app.session=dm-1']),
        )
        expect(run).not.toContain('--rm')
        expect(calls.some((call) => call[0] === 'rm' && call.includes('old'))).toBe(true)
      }
    })

    it(`refuses danger-full-access on ${kind} rather than downgrading it`, () => {
      const error = refusal(() =>
        buildSandboxBackendFor(kind, 'danger-full-access', tempDir(), { names: NAMES }),
      )
      expect(error.setting).toBe('APP_SANDBOX_BACKEND')
      expect(error.message).toBe(
        `APP_SANDBOX_BACKEND=${kind} cannot honor APP_SANDBOX=danger-full-access: a container is always confined; choose workspace-write or read-only, or APP_SANDBOX_BACKEND=bwrap`,
      )
    })
  }

  it('builds an enforced ssh backend under workspace-write', () => {
    const target: SshTarget = {
      host: 'build.example.com',
      user: 'agent',
      identityFile: keyFile(),
      remoteWorkDir: '/srv/work',
    }
    const sandbox = buildSandboxBackendFor('ssh', 'workspace-write', '', {
      names: NAMES,
      sshTarget: target,
    })
    expect(sandbox).toBeInstanceOf(SshSandbox)
    expect(isSandboxEnforced(sandbox)).toBe(true)
  })

  for (const mode of ['read-only', 'danger-full-access'] as const) {
    it(`refuses ${mode} on ssh, naming the backend setting`, () => {
      const target: SshTarget = { host: 'h', user: 'u', identityFile: '/k', remoteWorkDir: '/w' }
      const error = refusal(() =>
        buildSandboxBackendFor('ssh', mode, '', { names: NAMES, sshTarget: target }),
      )
      expect(error.setting).toBe('APP_SANDBOX_BACKEND')
      expect(error.message).toBe(
        `APP_SANDBOX_BACKEND=ssh runs the shell on a remote host and cannot honor ${mode}; it needs APP_HOST_TOOLS=on and APP_SANDBOX=workspace-write`,
      )
    })
  }

  it('refuses ssh without a target', () => {
    expect(
      refusal(() => buildSandboxBackendFor('ssh', 'workspace-write', '', { names: NAMES })).setting,
    ).toBe('APP_SANDBOX_BACKEND')
  })
})

const podmanVersion = { status: 0, stdout: 'podman version 4.9.3\n', stderr: '' }
const rootlessPodman: PodmanProbeSpawn = (_bin, args) =>
  args[0] === '--version' ? podmanVersion : { status: 0, stdout: 'true\n', stderr: '' }
const rootfulPodman: PodmanProbeSpawn = (_bin, args) =>
  args[0] === '--version' ? podmanVersion : { status: 0, stdout: 'false\n', stderr: '' }
const missingPodman: PodmanProbeSpawn = () => ({
  status: null,
  stdout: '',
  stderr: '',
  error: Object.assign(new Error('spawn podman ENOENT'), { code: 'ENOENT' }),
})

describe('assertSandboxBackendReachable', () => {
  it('accepts a rootless podman, and does not probe bwrap or docker', () => {
    expect(() =>
      assertSandboxBackendReachable('podman', { names: NAMES, podmanProbe: rootlessPodman }),
    ).not.toThrow()
    expect(() => assertSandboxBackendReachable('bwrap', { names: NAMES })).not.toThrow()
    expect(() => assertSandboxBackendReachable('docker', { names: NAMES })).not.toThrow()
  })

  it('refuses a missing podman, keeping the typed cause', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('podman', { names: NAMES, podmanProbe: missingPodman }),
    )
    expect(error.setting).toBe('APP_SANDBOX_BACKEND')
    expect(error.message).toMatch(
      /^APP_SANDBOX_BACKEND=podman: Podman sandbox unavailable: podman was not found on PATH/,
    )
    expect(error.cause).toBeInstanceOf(SandboxNotAvailableError)
  })

  it('refuses a rootful podman', () => {
    expect(
      refusal(() =>
        assertSandboxBackendReachable('podman', { names: NAMES, podmanProbe: rootfulPodman }),
      ).message,
    ).toMatch(/runs rootful/)
  })

  const target: SshTarget = {
    host: 'build.example.com',
    user: 'agent',
    identityFile: '/k',
    remoteWorkDir: '/srv/work',
  }

  it('accepts an ssh target the probe accepts', () => {
    expect(() =>
      assertSandboxBackendReachable('ssh', {
        names: NAMES,
        sshTarget: target,
        sshProbe: () => ({ ok: true }),
      }),
    ).not.toThrow()
  })

  it('refuses an ssh target the probe rejects, naming the host setting', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('ssh', {
        names: NAMES,
        sshTarget: target,
        sshProbe: () => ({ ok: false, reason: 'Host key verification failed.' }),
      }),
    )
    expect(error.setting).toBe('APP_SSH_HOST')
    expect(error.message).toBe(
      'APP_SANDBOX_BACKEND=ssh cannot use its target: Host key verification failed.',
    )
  })

  it('refuses when the ssh client does not run and no probe replaces it', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('ssh', {
        names: NAMES,
        sshTarget: { ...target, sshBin: '/nonexistent/ssh-binary' },
      }),
    )
    expect(error.setting).toBe('APP_SANDBOX_BACKEND')
    expect(error.message).toBe(
      'APP_SANDBOX_BACKEND=ssh: /nonexistent/ssh-binary was not found on PATH',
    )
  })

  it('refuses ssh without a target', () => {
    expect(
      refusal(() =>
        assertSandboxBackendReachable('ssh', { names: NAMES, sshProbe: () => ({ ok: true }) }),
      ).setting,
    ).toBe('APP_SANDBOX_BACKEND')
  })
})

function posture(overrides: Partial<HostToolsPostureInput> = {}): HostToolsPostureInput {
  const { workspace, toolRoot } = workspaceOutsideTmp()
  return {
    hostTools: true,
    chosenMode: 'workspace-write',
    enforced: true,
    toolRoot,
    workspace,
    protectedPaths: [],
    names: NAMES,
    detect: missingBwrap,
    ...overrides,
  }
}

describe('assertHostToolsPosture', () => {
  it('checks nothing with host tools off, even an unenforced sandbox and a protected path in the tool root', () => {
    const input = posture({ hostTools: false, enforced: false })
    expect(() =>
      assertHostToolsPosture({
        ...input,
        protectedPaths: [{ path: input.toolRoot, setting: 'APP_STATE_DIR' }],
      }),
    ).not.toThrow()
  })

  it('accepts an enforced sandbox with protected paths outside every writable root', () => {
    const input = posture()
    expect(() =>
      assertHostToolsPosture({
        ...input,
        protectedPaths: [{ path: join(input.workspace, 'state'), setting: 'APP_STATE_DIR' }],
      }),
    ).not.toThrow()
  })

  for (const mode of ['workspace-write', 'read-only'] as const) {
    it(`refuses an unenforced sandbox under ${mode}, naming the mode setting and the detection`, () => {
      const error = refusal(() =>
        assertHostToolsPosture(posture({ chosenMode: mode, enforced: false })),
      )
      expect(error.setting).toBe('APP_SANDBOX')
      expect(error.message).toMatch(
        new RegExp(
          `^APP_HOST_TOOLS=on needs an enforced sandbox \\(APP_SANDBOX=${mode}\\): .*bwrap not found on PATH`,
        ),
      )
      expect(error.message).toMatch(
        /or set APP_SANDBOX=danger-full-access to run the shell unconfined on purpose$/,
      )
    })
  }

  it('accepts an unenforced sandbox under danger-full-access, chosen on purpose', () => {
    expect(() =>
      assertHostToolsPosture(posture({ chosenMode: 'danger-full-access', enforced: false })),
    ).not.toThrow()
  })

  it('refuses a workspace under a root the bwrap shell can write besides the tool root', () => {
    const workspace = tempDir()
    const toolRoot = join(workspace, 'files')
    mkdirSync(toolRoot)
    const roots = writableRootsFor('workspace-write', toolRoot) ?? []
    const covering = roots.find(
      (root) => root !== toolRoot && workspace.startsWith(realpathSync(root)),
    )
    expect(
      covering,
      `this test needs ${tmpdir()} under a writable root (${roots.join(', ')})`,
    ).toBeDefined()
    const error = refusal(() => assertHostToolsPosture(posture({ workspace, toolRoot })))
    expect(error.setting).toBe('APP_HOST_TOOLS')
    expect(error.message).toBe(
      `APP_HOST_TOOLS=on refuses the workspace ${workspace}: it lies under ${covering}, which the sandboxed shell can write`,
    )
  })

  it('does not refuse that workspace on a container backend, whose shell writes only the tool root', () => {
    const workspace = tempDir()
    const toolRoot = join(workspace, 'files')
    mkdirSync(toolRoot)
    expect(() =>
      assertHostToolsPosture(posture({ workspace, toolRoot, backendKind: 'docker' })),
    ).not.toThrow()
  })

  it('refuses a protected path inside the tool root, naming its own setting', () => {
    const input = posture()
    const path = join(input.toolRoot, 'state')
    const error = refusal(() =>
      assertHostToolsPosture({ ...input, protectedPaths: [{ path, setting: 'APP_STATE_DIR' }] }),
    )
    expect(error.setting).toBe('APP_STATE_DIR')
    expect(error.message).toBe(
      `APP_HOST_TOOLS=on refuses APP_STATE_DIR ${path}: it lies under ${input.toolRoot}, which the host tools can write`,
    )
  })

  it('refuses a protected path that reaches the tool root through a symlink', () => {
    const input = posture()
    const link = join(input.workspace, 'state-link')
    symlinkSync(input.toolRoot, link)
    expect(
      refusal(() =>
        assertHostToolsPosture({
          ...input,
          protectedPaths: [{ path: join(link, 'state'), setting: 'APP_STATE_DIR' }],
        }),
      ).setting,
    ).toBe('APP_STATE_DIR')
  })

  it('refuses a protected path under another bwrap writable root', () => {
    const input = posture()
    const roots = writableRootsFor('workspace-write', input.toolRoot) ?? []
    const other = roots.find((root) => root !== input.toolRoot)
    expect(
      other,
      `this test needs a writable root besides the tool root (${roots.join(', ')})`,
    ).toBeDefined()
    const path = join(tempDir(), 'tools.json')
    const error = refusal(() =>
      assertHostToolsPosture({ ...input, protectedPaths: [{ path, setting: 'APP_TOOLS_FILE' }] }),
    )
    expect(error.setting).toBe('APP_TOOLS_FILE')
    expect(error.message).toMatch(/which the host tools can write$/)
  })

  it('accepts a workspace that is itself the tool root, which the shell may write', () => {
    const { workspace } = workspaceOutsideTmp()
    expect(() => assertHostToolsPosture(posture({ workspace, toolRoot: workspace }))).not.toThrow()
  })

  it('refuses a protected path inside the tool root when the tool root is given through a symlink', () => {
    const input = posture({ backendKind: 'docker' })
    const link = join(input.workspace, 'files-link')
    symlinkSync(input.toolRoot, link)
    const error = refusal(() =>
      assertHostToolsPosture({
        ...input,
        toolRoot: link,
        protectedPaths: [{ path: join(input.toolRoot, 'state'), setting: 'APP_STATE_DIR' }],
      }),
    )
    expect(error.setting).toBe('APP_STATE_DIR')
    expect(error.message).toContain(`it lies under ${link}`)
  })

  it('accepts a protected path under /tmp on a container backend', () => {
    const input = posture({ backendKind: 'podman' })
    expect(() =>
      assertHostToolsPosture({
        ...input,
        protectedPaths: [{ path: join(tempDir(), 'tools.json'), setting: 'APP_TOOLS_FILE' }],
      }),
    ).not.toThrow()
  })

  it('refuses a protected path in the tool root under danger-full-access, and accepts one outside it', () => {
    const input = posture({ chosenMode: 'danger-full-access', enforced: false })
    const inside = join(input.toolRoot, 'state')
    expect(
      refusal(() =>
        assertHostToolsPosture({
          ...input,
          protectedPaths: [{ path: inside, setting: 'APP_STATE_DIR' }],
        }),
      ).setting,
    ).toBe('APP_STATE_DIR')
    const outside = join(tempDir(), 'tools.json')
    expect(() =>
      assertHostToolsPosture({
        ...input,
        protectedPaths: [{ path: outside, setting: 'APP_TOOLS_FILE' }],
      }),
    ).not.toThrow()
  })

  it('refuses a protected path that goes through a symlink loop, naming its setting', () => {
    const input = posture()
    const loop = join(input.workspace, 'loop')
    symlinkSync(loop, loop)
    const error = refusal(() =>
      assertHostToolsPosture({
        ...input,
        protectedPaths: [{ path: join(loop, 'state'), setting: 'APP_STATE_DIR' }],
      }),
    )
    expect(error.setting).toBe('APP_STATE_DIR')
    expect(error.message).toMatch(/^APP_HOST_TOOLS=on refuses APP_STATE_DIR .*symlink/)
  })
})

describe('sandboxPostureReportLines', () => {
  it('reports an unconfined shell under danger-full-access and nothing under a confined mode', () => {
    const sandbox = new LocalSandbox({ workDir: tempDir() })
    expect(sandboxPostureReportLines('danger-full-access', sandbox)).toEqual([
      'sandbox: off (danger-full-access), shell_exec runs unconfined',
    ])
    expect(sandboxPostureReportLines('workspace-write', sandbox)).toEqual([])
  })

  it('reports the ssh backend with its remote directory and the tools it turns off', () => {
    const sandbox = new SshSandbox({
      host: 'build.example.com',
      user: 'agent',
      identityFile: keyFile(),
      remoteWorkDir: '/srv/work',
    })
    const [line] = sandboxPostureReportLines('workspace-write', sandbox)
    expect(line).toBe(
      `sandbox: ssh backend, shell_exec and the file tools act on ${sandbox.describe()}; apply_patch, view_image, read_pdf and extract_document are off (they act only on the local tool root)`,
    )
  })
})

describe('the openshell, crabbox and mxc backends', () => {
  const openshell = { sandboxName: 'app-main' }
  const crabbox = { leaseId: 'cbx_0123456789ab', repoDir: '/repo' }
  const mxc = { executorPath: 'C:\\mxc\\wxc-exec.exe' }

  it('builds an OpenShellSandbox under workspace-write and counts it as enforced', () => {
    const sandbox = buildSandboxBackendFor('openshell', 'workspace-write', '/unused', {
      names: NAMES,
      openshell,
    })
    expect(sandbox).toBeInstanceOf(OpenShellSandbox)
    expect(isSandboxEnforced(sandbox)).toBe(true)
  })

  it('refuses read-only for openshell, which a remote sandbox cannot be held to from here', () => {
    const error = refusal(() =>
      buildSandboxBackendFor('openshell', 'read-only', '/unused', { names: NAMES, openshell }),
    )
    expect(error.message).toBe(
      'APP_SANDBOX_BACKEND=openshell runs the shell on another machine and cannot honor read-only; it needs APP_HOST_TOOLS=on and APP_SANDBOX=workspace-write',
    )
  })

  it('refuses openshell without its settings, naming the backend setting', () => {
    expect(
      refusal(() =>
        buildSandboxBackendFor('openshell', 'workspace-write', '/unused', { names: NAMES }),
      ).setting,
    ).toBe('APP_SANDBOX_BACKEND')
  })

  it('carries an invalid openshell setting as the typed cause', () => {
    const error = refusal(() =>
      buildSandboxBackendFor('openshell', 'workspace-write', '/unused', {
        names: NAMES,
        openshell: { sandboxName: 'BAD' },
      }),
    )
    expect(error.cause).toBeInstanceOf(Error)
    expect(error.message).toContain('APP_SANDBOX_BACKEND=openshell: OpenShell sandboxName must be')
  })

  it('builds a CrabboxSandbox under workspace-write and counts it as enforced', () => {
    const sandbox = buildSandboxBackendFor('crabbox', 'workspace-write', '/unused', {
      names: NAMES,
      crabbox,
    })
    expect(sandbox).toBeInstanceOf(CrabboxSandbox)
    expect(isSandboxEnforced(sandbox)).toBe(true)
  })

  it('builds an MxcSandbox over the work directory, read-only under read-only', () => {
    const dir = tempDir()
    const sandbox = buildSandboxBackendFor('mxc', 'read-only', dir, {
      names: NAMES,
      mxc,
    }) as MxcSandbox
    expect(sandbox).toBeInstanceOf(MxcSandbox)
    expect(isSandboxEnforced(sandbox)).toBe(true)
    expect(sandbox.buildRequest('ver', tempDir(), 1000).filesystem.readonlyPaths).toContain(dir)
  })

  it('refuses danger-full-access for mxc rather than downgrading it', () => {
    expect(
      refusal(() =>
        buildSandboxBackendFor('mxc', 'danger-full-access', '/w', { names: NAMES, mxc }),
      ).message,
    ).toContain('a ProcessContainer is always confined')
  })

  it('refuses a start whose openshell probe fails, quoting the reason', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('openshell', {
        names: NAMES,
        openshell,
        openshellProbe: () => ({ ok: false, reason: 'no active gateway' }),
      }),
    )
    expect(error.message).toBe('APP_SANDBOX_BACKEND=openshell cannot be used: no active gateway')
  })

  it('refuses a start whose crabbox provider lacks the capabilities', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('crabbox', {
        names: NAMES,
        crabbox,
        crabboxProbe: () => ({ ok: false, reason: 'lacks claim-owned exec' }),
      }),
    )
    expect(error.message).toBe('APP_SANDBOX_BACKEND=crabbox cannot be used: lacks claim-owned exec')
  })

  it('refuses mxc on a host that is not Windows with the real probe', () => {
    const error = refusal(() =>
      assertSandboxBackendReachable('mxc', { names: NAMES, mxcExecutorPath: mxc.executorPath }),
    )
    expect(
      process.platform === 'win32' || error.message.includes('runs only on Windows hosts'),
    ).toBe(true)
  })

  it('says where the openshell shell runs and that it does not see the tool root', () => {
    const sandbox = buildSandboxBackendFor('openshell', 'workspace-write', '/unused', {
      names: NAMES,
      openshell,
    })
    expect(sandboxPostureReportLines('workspace-write', sandbox)).toEqual([
      'sandbox: shell_exec and the file tools act on openshell:app-main:/sandbox, seeded once from the local tool root; apply_patch, view_image, read_pdf and extract_document are off (they act only on the local tool root)',
    ])
  })

  it('says the file tools stay on the local tool root when the openshell sandbox mirrors it', () => {
    const sandbox = buildSandboxBackendFor('openshell', 'workspace-write', '/unused', {
      names: NAMES,
      openshell: { ...openshell, mirrorFrom: '/srv/app/files' },
    })
    expect(sandboxPostureReportLines('workspace-write', sandbox)).toEqual([
      'sandbox: shell_exec runs on openshell:app-main:/sandbox, mirrored from the local tool root before and after each command; the file tools act on the local tool root',
    ])
  })
})
