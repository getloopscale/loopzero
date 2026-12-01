import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { DockerRunner } from 'loopzero-agents/sandbox'
import { SandboxNotAvailableError } from 'loopzero-agents/sandbox'
import { PodmanSandbox, SshFilesystem, SshSandbox } from 'loopzero-agents/sandbox-backends'
import type { PodmanProbeSpawn, SshSpawn, SshTarget } from 'loopzero-agents/sandbox-backends'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { withInteractiveShell } from '../src/tools/interactive-shell.js'
import { checkHostToolsPosture, resolveToolSettings } from '../src/tools/tool-settings.js'
import type { ToolDeps } from '../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'
import { enforced } from './tool-start-fixtures.js'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function workspace(): string {
  const ws = makeHostToolsWorkspace()
  cleanups.push(() => ws.remove())
  return ws.path
}

function refusal(run: () => unknown): LoopClawConfigError {
  try {
    run()
  } catch (error) {
    if (error instanceof LoopClawConfigError) return error
    throw error
  }
  throw new Error('expected a LoopClawConfigError, nothing was thrown')
}

function recorder(): { runner: DockerRunner; calls: string[][] } {
  const calls: string[][] = []
  const runner: DockerRunner = (args) => {
    calls.push([...args])
    return Promise.resolve({ stdout: '', stderr: '', code: 0, timedOut: false })
  }
  return { runner, calls }
}

const rootlessPodman: PodmanProbeSpawn = (_bin, args) =>
  args[0] === '--version' ? { status: 0, stdout: 'podman version 4.9.3\n', stderr: '' } : { status: 0, stdout: 'true\n', stderr: '' }
const rootfulPodman: PodmanProbeSpawn = (_bin, args) =>
  args[0] === '--version' ? { status: 0, stdout: 'podman version 4.9.3\n', stderr: '' } : { status: 0, stdout: 'false\n', stderr: '' }
const missingPodman: PodmanProbeSpawn = () => ({ status: null, stdout: '', stderr: '', error: Object.assign(new Error('spawn podman ENOENT'), { code: 'ENOENT' }) })

describe('LOOPCLAW_SANDBOX_BACKEND=podman', () => {
  const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'podman' }

  it('builds a rootless PodmanSandbox mounting the tool root read-write with loopclaw labels', async () => {
    const { runner, calls } = recorder()
    const settings = resolveToolSettings(env, workspace(), { detect: enforced, podmanRunner: runner, podmanProbe: rootlessPodman })
    expect(settings.sandbox).toBeInstanceOf(PodmanSandbox)
    expect(settings.sandboxEnforced).toBe(true)
    await settings.sandbox.execute('true')
    const run = calls[0] ?? []
    expect(run.slice(0, 2)).toEqual(['run', '--userns=keep-id'])
    expect(run[run.indexOf('-v') + 1]).toBe(`${settings.toolRoot}:/workspace:rw`)
    expect(run).toEqual(expect.arrayContaining(['--network', 'none', '--cap-drop', 'ALL', '--label', 'loopclaw.sandbox=1', '--label', 'loopclaw.session=main']))
  })

  it('mounts the tool root read-only under LOOPCLAW_SANDBOX=read-only', async () => {
    const { runner, calls } = recorder()
    const settings = resolveToolSettings({ ...env, LOOPCLAW_SANDBOX: 'read-only' }, workspace(), { podmanRunner: runner, podmanProbe: rootlessPodman })
    await settings.sandbox.execute('true')
    const run = calls[0] ?? []
    expect(run[run.indexOf('-v') + 1]).toBe(`${settings.toolRoot}:/workspace:ro`)
  })

  it('refuses to start when podman is missing, naming the variable and keeping the typed cause', () => {
    const error = refusal(() => resolveToolSettings(env, workspace(), { podmanProbe: missingPodman }))
    expect(error.variable).toBe('LOOPCLAW_SANDBOX_BACKEND')
    expect(error.message).toMatch(/LOOPCLAW_SANDBOX_BACKEND=podman: Podman sandbox unavailable: podman was not found on PATH/)
    expect(error.cause).toBeInstanceOf(SandboxNotAvailableError)
  })

  it('refuses to start on a rootful podman', () => {
    expect(refusal(() => resolveToolSettings(env, workspace(), { podmanProbe: rootfulPodman })).message).toMatch(/runs rootful/)
  })

  it('refuses danger-full-access rather than downgrading it', () => {
    const error = refusal(() => resolveToolSettings({ ...env, LOOPCLAW_SANDBOX: 'danger-full-access' }, workspace(), { podmanProbe: rootlessPodman }))
    expect(error.message).toMatch(/podman cannot honor LOOPCLAW_SANDBOX=danger-full-access/)
  })

  it('passes the host-tools posture check, which treats the container like docker', () => {
    const settings = resolveToolSettings(env, workspace(), { podmanRunner: recorder().runner, podmanProbe: rootlessPodman })
    expect(() => checkHostToolsPosture(settings, [])).not.toThrow()
  })

  it('turns the interactive shell off, naming the backend', async () => {
    const settings = await withInteractiveShell(resolveToolSettings(env, workspace(), { podmanRunner: recorder().runner, podmanProbe: rootlessPodman }))
    expect(settings.offTools).toContainEqual({ name: 'interactive_shell', reason: 'LOOPCLAW_SANDBOX_BACKEND=podman has no interactive shell' })
  })
})

describe('LOOPCLAW_SANDBOX_BACKEND=ssh', () => {
  function sshEnv(overrides: Record<string, string> = {}): Record<string, string> {
    const key = join(workspace(), 'id_test')
    writeFileSync(key, 'PRIVATE-KEY-MATERIAL', { mode: 0o600 })
    return {
      LOOPCLAW_HOST_TOOLS: 'on',
      LOOPCLAW_SANDBOX_BACKEND: 'ssh',
      LOOPCLAW_SANDBOX_SSH_HOST: 'build.example.org',
      LOOPCLAW_SANDBOX_SSH_USER: 'agent',
      LOOPCLAW_SANDBOX_SSH_PORT: '2222',
      LOOPCLAW_SANDBOX_SSH_KEY: key,
      LOOPCLAW_SANDBOX_SSH_REMOTE_DIR: '/srv/work',
      ...overrides,
    }
  }

  const probes: SshTarget[] = []
  const reachable: ToolDeps = {
    sshProbe: (target) => {
      probes.push(target)
      return { ok: true }
    },
  }

  for (const variable of ['LOOPCLAW_SANDBOX_SSH_HOST', 'LOOPCLAW_SANDBOX_SSH_USER', 'LOOPCLAW_SANDBOX_SSH_KEY', 'LOOPCLAW_SANDBOX_SSH_REMOTE_DIR']) {
    it(`refuses to start without ${variable}, naming it`, () => {
      const error = refusal(() => resolveToolSettings(sshEnv({ [variable]: '' }), workspace(), reachable))
      expect(error.variable).toBe(variable)
      expect(error.message).toBe(`LOOPCLAW_SANDBOX_BACKEND=ssh needs ${variable}`)
    })
  }

  it('refuses a port that is not a number', () => {
    expect(refusal(() => resolveToolSettings(sshEnv({ LOOPCLAW_SANDBOX_SSH_PORT: '22x' }), workspace(), reachable)).variable).toBe('LOOPCLAW_SANDBOX_SSH_PORT')
  })

  it('refuses a key file that does not exist, naming the key variable', () => {
    const error = refusal(() => resolveToolSettings(sshEnv({ LOOPCLAW_SANDBOX_SSH_KEY: '/nonexistent/id_ed25519' }), workspace(), reachable))
    expect(error.variable).toBe('LOOPCLAW_SANDBOX_SSH_KEY')
    expect(error.message).toMatch(/identityFile \/nonexistent\/id_ed25519 is not readable/)
  })

  it('refuses a relative remote directory, naming its variable', () => {
    expect(refusal(() => resolveToolSettings(sshEnv({ LOOPCLAW_SANDBOX_SSH_REMOTE_DIR: 'work' }), workspace(), reachable)).variable).toBe(
      'LOOPCLAW_SANDBOX_SSH_REMOTE_DIR',
    )
  })

  it('refuses to start when the probe of the target fails, quoting its reason', () => {
    const error = refusal(() =>
      resolveToolSettings(sshEnv(), workspace(), { sshProbe: () => ({ ok: false, reason: 'ssh to agent@build.example.org:2222 failed (exit 255): Host key verification failed.' }) }),
    )
    expect(error.message).toMatch(/cannot use its target: .*Host key verification failed\./)
  })

  it('refuses read-only, which a remote host cannot be held to', () => {
    expect(refusal(() => resolveToolSettings(sshEnv({ LOOPCLAW_SANDBOX: 'read-only' }), workspace(), reachable)).message).toMatch(
      /ssh runs the shell on a remote host and cannot honor read-only/,
    )
  })

  it('refuses danger-full-access', () => {
    expect(refusal(() => resolveToolSettings(sshEnv({ LOOPCLAW_SANDBOX: 'danger-full-access' }), workspace(), reachable)).message).toMatch(
      /cannot honor danger-full-access/,
    )
  })

  it('refuses a start with host tools off, whose mode is read-only', () => {
    expect(() => resolveToolSettings(sshEnv({ LOOPCLAW_HOST_TOOLS: '' }), workspace(), reachable)).toThrow(/cannot honor read-only/)
  })

  it('builds an SshSandbox from the settings, probes the target once and says where the shell runs', () => {
    probes.length = 0
    const env = sshEnv()
    const settings = resolveToolSettings(env, workspace(), reachable)
    expect(settings.sandbox).toBeInstanceOf(SshSandbox)
    expect(settings.sandboxEnforced).toBe(true)
    expect(probes).toEqual([
      { host: 'build.example.org', user: 'agent', port: 2222, identityFile: env.LOOPCLAW_SANDBOX_SSH_KEY, remoteWorkDir: '/srv/work' },
    ])
    const line = settings.offLines.find((l) => l.startsWith('sandbox: ssh backend'))
    expect(line).toBe(
      'sandbox: ssh backend, shell_exec and the file tools act on agent@build.example.org:2222:/srv/work; apply_patch, view_image, read_pdf and extract_document are off (they act only on the local tool root)',
    )
    expect(settings.filesystem).toBeInstanceOf(SshFilesystem)
    expect(settings.filesystem?.basePath).toBe('/srv/work')
    // The local tool root's repository is not the one the tools see, so no local coding worker.
    expect(settings.gitRepository).toBe(false)
    expect(settings.offLines.join('\n')).not.toContain(env.LOOPCLAW_SANDBOX_SSH_KEY)
  })

  it('runs shell_exec through ssh with host key checking on and the configured key, user and port', async () => {
    const calls: { command: string; args: readonly string[] }[] = []
    const sshSpawn: SshSpawn = (command, args, options) => {
      calls.push({ command, args })
      return spawn('sh', ['-c', 'echo remote-out; exit 3'], options)
    }
    const env = sshEnv()
    const settings = resolveToolSettings(env, workspace(), { ...reachable, sshSpawn })
    const result = await settings.sandbox.execute('ls')
    expect(result).toMatchObject({ stdout: 'remote-out\n', exitCode: 3, timedOut: false })
    const args = calls[0]?.args ?? []
    expect(calls[0]?.command).toBe('ssh')
    expect(args).toEqual(expect.arrayContaining(['StrictHostKeyChecking=yes', '-i', env.LOOPCLAW_SANDBOX_SSH_KEY, '-p', '2222', '-l', 'agent']))
    expect(args.slice(-3, -1)).toEqual(['--', 'build.example.org'])
  })

  it('passes the host-tools posture check and turns the interactive shell off', async () => {
    const settings = resolveToolSettings(sshEnv(), workspace(), reachable)
    expect(() => checkHostToolsPosture(settings, [])).not.toThrow()
    const withShell = await withInteractiveShell(settings)
    expect(withShell.offTools).toContainEqual({ name: 'interactive_shell', reason: 'LOOPCLAW_SANDBOX_BACKEND=ssh has no interactive shell' })
  })
})

describe('LOOPCLAW_SANDBOX_BACKEND=ssh tool list', () => {
  it('binds the file tools to the remote filesystem and leaves off the ones bound to the local root', async () => {
    const key = join(workspace(), 'id_test')
    writeFileSync(key, 'PRIVATE-KEY-MATERIAL', { mode: 0o600 })
    const env = {
      LOOPCLAW_HOST_TOOLS: 'on',
      LOOPCLAW_SANDBOX_BACKEND: 'ssh',
      LOOPCLAW_SANDBOX_SSH_HOST: 'build.example.org',
      LOOPCLAW_SANDBOX_SSH_USER: 'agent',
      LOOPCLAW_SANDBOX_SSH_KEY: key,
      LOOPCLAW_SANDBOX_SSH_REMOTE_DIR: '/srv/work',
    }
    const commands: string[] = []
    const sshSpawn: SshSpawn = (_command, args, options) => {
      commands.push(args[args.length - 1] ?? '')
      // A remote `stat` and `read` that answer for a 6-byte file named in the command.
      return spawn('sh', ['-c', 'cat >/dev/null; case "$1" in *" stat "*) echo "6|1700000000|f" ;; *) printf "remote" ;; esac', 'sh', args[args.length - 1] ?? ''], options)
    }
    const { buildTools } = await import('../src/tools/tool-registry.js')
    const tools = buildTools(resolveToolSettings(env, workspace(), { sshProbe: () => ({ ok: true }), sshSpawn }))
    const names = tools.map((t) => t.name)
    for (const name of ['apply_patch', 'view_image', 'read_pdf', 'extract_document', 'screenshot_logbook']) expect(names).not.toContain(name)
    expect(names).toEqual(expect.arrayContaining(['read_file', 'write_file', 'edit_file', 'list_dir', 'git_diff', 'shell_exec']))
    const readFile = tools.find((t) => t.name === 'read_file')
    const result = JSON.parse(String(await readFile?.handler({ path: 'notes.txt' } as never, undefined as never))) as { ok: boolean; content: string }
    expect(result).toMatchObject({ ok: true })
    expect(result.content).toContain('remote')
    expect(commands.some((c) => c.includes(" read '/srv/work' 'notes.txt'"))).toBe(true)
  })
})
