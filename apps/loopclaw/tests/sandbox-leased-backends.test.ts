import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CrabboxSandbox, MxcSandbox, OpenShellSandbox, SshFilesystem } from 'loopzero-agents/sandbox-backends'
import type { CrabboxProbe, CrabboxTarget, MxcProbe, OpenShellProbe, OpenShellTarget, SshSpawn } from 'loopzero-agents/sandbox-backends'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readCrabboxTarget, readMxcSettings, readOpenShellTarget } from '../src/sandbox/sandbox-mode.js'
import { readSessionFeatureSettings } from '../src/sessions/session-features.js'
import { resolveToolSettings, toolSettingsForProject } from '../src/tools/tool-settings.js'
import type { ToolDeps } from '../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from './host-tools-workspace.js'
import { enforced, runControlTurn, startForTools, stop } from './tool-start-fixtures.js'
import type { ToolStart } from './tool-start-fixtures.js'

const cleanups: (() => void)[] = []
const started: ToolStart[] = []
afterEach(async () => {
  for (const start of started.splice(0)) await stop(start)
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function workspace(): string {
  const ws = makeHostToolsWorkspace()
  cleanups.push(() => ws.remove())
  return ws.path
}

async function start(env: Record<string, string>, cwd: string, deps: ToolDeps): Promise<ToolStart> {
  const result = await startForTools(env, cwd, deps)
  started.push(result)
  return result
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

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A CLI answer printed by a real child, so the backend reads real streams. */
function printed(stdout: string): ReturnType<SshSpawn> {
  return spawn('/bin/sh', ['-c', 'printf %s "$1"', 'cli', stdout], { stdio: 'pipe' })
}

/** `openshell sandbox ssh-config` as OpenShell 0.1.11 printed it on 2026-12-03. */
const RECORDED_SSH_CONFIG = `Host openshell-lz-probe-1.default
    User sandbox
    StrictHostKeyChecking yes
    ProxyCommand /usr/local/bin/openshell ssh-proxy --gateway-name lzlive --name lz-probe-1 --workspace default
`

/** An OpenShell gateway whose sandbox is Ready; `ssh` runs the remote command on this machine. */
const localOpenShell: SshSpawn = (bin, args) => {
  if (bin === 'ssh') return spawn('/bin/sh', ['-c', args.at(-1) ?? ''], { detached: true, stdio: 'pipe' })
  const sub = args.slice(args.indexOf('sandbox') + 1)
  if (sub[0] === 'get') return printed(JSON.stringify({ name: sub[1], phase: 'Ready' }))
  if (sub[0] === 'ssh-config') return printed(RECORDED_SSH_CONFIG)
  return spawn('/bin/sh', ['-c', 'echo "unexpected $*" >&2; exit 64', 'cli', ...args], { stdio: 'pipe' })
}

/** A Crabbox lease on direct Daytona that is ready; `exec` runs the box command on this machine. */
const localCrabbox: SshSpawn = (_bin, args) => {
  if (args[0] === 'exec' && args.includes('--check')) return printed('{"provider":"daytona","target":"linux","execution":true,"currentRepoStop":true}\n')
  if (args[0] === 'exec') {
    const command = args.slice(args.indexOf('--') + 1)
    return spawn(command[0] ?? '/bin/sh', command.slice(1), { detached: true, stdio: 'pipe' })
  }
  if (args[0] === 'warmup') return printed('')
  if (args[0] === 'inspect') return printed(JSON.stringify({ id: args[args.indexOf('--id') + 1], state: 'started', ready: true }))
  return spawn('/bin/sh', ['-c', 'echo "unexpected $*" >&2; exit 64', 'cli', ...args], { stdio: 'pipe' })
}

const openshellUp = (): OpenShellProbe => ({ ok: true, version: 'openshell 0.1.11' })
const openshellDown = (): OpenShellProbe => ({ ok: false, reason: 'the gateway did not answer: connection refused' })
const crabboxUp = (target: CrabboxTarget): CrabboxProbe => ({ ok: true, capability: { provider: target.provider ?? 'daytona', execution: true, currentRepoStop: true } })
const crabboxDown = (): CrabboxProbe => ({ ok: false, reason: 'provider local-container cannot run commands on a lease this repository claimed' })
const mxcUp = (): MxcProbe => ({ ok: true, tier: 'appcontainer-bfs', warnings: [] })
const mxcDown = (): MxcProbe => ({ ok: false, reason: 'MXC runs only on Windows; this host is linux' })

describe('LOOPCLAW_SANDBOX_BACKEND=openshell', () => {
  const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'openshell', LOOPCLAW_SANDBOX_OPENSHELL_GATEWAY: 'lab' }

  it('starts with a mirrored OpenShellSandbox by default and reports that the file tools stay local', async () => {
    const result = await start(env, workspace(), { detect: enforced, openshellProbe: openshellUp })
    expect(result.error).toBeUndefined()
    expect(result.output()).toMatch(/sandbox: shell_exec runs on openshell@lab:loopclaw-main-[0-9a-f]{8}:\/sandbox, mirrored from the local tool root before and after each command; the file tools act on the local tool root/)
  })

  it('starts with a seeded OpenShellSandbox in remote mode and reports that the file tools act there', async () => {
    const result = await start({ ...env, LOOPCLAW_SANDBOX_OPENSHELL_MODE: 'remote' }, workspace(), { detect: enforced, openshellProbe: openshellUp })
    expect(result.error).toBeUndefined()
    expect(result.output()).toMatch(/sandbox: shell_exec and the file tools act on openshell@lab:loopclaw-main-[0-9a-f]{8}:\/sandbox, seeded once/)
  })

  it('refuses a workspace mode other than mirror or remote, naming the variable', () => {
    const error = refusal(() => resolveToolSettings({ ...env, LOOPCLAW_SANDBOX_OPENSHELL_MODE: 'sync' }, workspace(), { openshellProbe: openshellUp }))
    expect(error.variable).toBe('LOOPCLAW_SANDBOX_OPENSHELL_MODE')
    expect(error.message).toBe('LOOPCLAW_SANDBOX_OPENSHELL_MODE must be mirror or remote; got "sync"')
  })

  it('refuses the start when the probe fails, naming the variable, before any runner is built', async () => {
    const result = await start(env, workspace(), { detect: enforced, openshellProbe: openshellDown })
    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect((result.error as LoopClawConfigError).variable).toBe('LOOPCLAW_SANDBOX_BACKEND')
    expect(result.error?.message).toContain('LOOPCLAW_SANDBOX_BACKEND=openshell cannot be used: the gateway did not answer')
    expect(result.builds()).toBe(0)
  })

  it('derives a distinct sandbox name per session', () => {
    const main = readOpenShellTarget({}, 'main').sandboxName
    const other = readOpenShellTarget({}, 'telegram:42').sandboxName
    expect(main).toMatch(/^loopclaw-main-[0-9a-f]{8}$/)
    expect(other).toMatch(/^loopclaw-telegram-42-[0-9a-f]{8}$/)
  })

  it('turns git_diff off, since the remote shell never sees the local repository', () => {
    const root = workspace()
    execFileSync('git', ['init', '-q', join(root, 'files')])
    expect(resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on' }, root, { detect: enforced }).gitRepository).toBe(true)
    expect(resolveToolSettings(env, root, { detect: enforced, openshellProbe: openshellUp }).gitRepository).toBe(false)
  })

  it('accepts LOOPCLAW_PROJECTS in mirror mode, where each project directory is mirrored into its own sandbox', () => {
    const settings = readSessionFeatureSettings({ ...env, LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${workspace()}` })
    expect(settings.projects.map((project) => project.id)).toEqual(['notes'])
  })

  it('refuses LOOPCLAW_PROJECTS in remote mode, whose sandbox never sees the project directory', () => {
    const error = refusal(() =>
      readSessionFeatureSettings({ ...env, LOOPCLAW_SANDBOX_OPENSHELL_MODE: 'remote', LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${workspace()}` }),
    )
    expect(error.variable).toBe('LOOPCLAW_PROJECTS')
    expect(error.message).toContain('over openshell the shell runs on another machine')
  })

  it('refuses LOOPCLAW_PROJECTS with a fixed sandbox name, which every project would share', () => {
    const error = refusal(() =>
      readSessionFeatureSettings({ ...env, LOOPCLAW_SANDBOX_OPENSHELL_NAME: 'shared', LOOPCLAW_SESSION_TOOLS: 'on', LOOPCLAW_PROJECTS: `notes=${workspace()}` }),
    )
    expect(error.variable).toBe('LOOPCLAW_PROJECTS')
    expect(error.message).toContain('LOOPCLAW_SANDBOX_OPENSHELL_NAME')
  })

  it('gives each project its own mirrored sandbox, kept across turns, apart from the main one', () => {
    const settings = resolveToolSettings(env, workspace(), { detect: enforced, openshellProbe: openshellUp })
    const notes = tempDir('loopclaw-project-notes-')
    const site = tempDir('loopclaw-project-site-')

    const first = toolSettingsForProject(settings, env, notes).sandbox
    const again = toolSettingsForProject(settings, env, notes).sandbox
    const other = toolSettingsForProject(settings, env, site).sandbox

    expect(first).toBe(again)
    expect(first).toBeInstanceOf(OpenShellSandbox)
    expect((first as OpenShellSandbox).mirrorDir).toBe(notes)
    expect((other as OpenShellSandbox).mirrorDir).toBe(site)
    const names = [settings.sandbox, first, other].map((box) => (box as OpenShellSandbox).describe())
    expect(new Set(names).size).toBe(3)
  })

  it("copies a project command's write back into the project directory", async () => {
    const remote = join(tempDir('loopclaw-openshell-project-'), 'sandbox')
    const mirrorEnv = { ...env, LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR: remote }
    const settings = resolveToolSettings(mirrorEnv, workspace(), { detect: enforced, openshellProbe: openshellUp, openshellSpawn: localOpenShell })
    const project = tempDir('loopclaw-project-')

    await toolSettingsForProject(settings, mirrorEnv, project).sandbox.execute('printf "in the project\\n" > made.txt')

    expect(readFileSync(join(project, 'made.txt'), 'utf8')).toBe('in the project\n')
  })

  it('passes the configured fields through and keeps an explicit name', () => {
    const policy = join(workspace(), 'policy.yaml')
    writeFileSync(policy, 'version: 1\n')
    const target: OpenShellTarget = readOpenShellTarget({
      LOOPCLAW_SANDBOX_OPENSHELL_NAME: 'shared-box',
      LOOPCLAW_SANDBOX_OPENSHELL_FROM: 'base',
      LOOPCLAW_SANDBOX_OPENSHELL_POLICY: policy,
      LOOPCLAW_SANDBOX_OPENSHELL_PROVIDERS: 'anthropic, github',
      LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR: '/sandbox/work',
    })
    expect(target).toEqual({
      sandboxName: 'shared-box',
      from: 'base',
      policy,
      providers: ['anthropic', 'github'],
      remoteWorkDir: '/sandbox/work',
    })
  })

  it('refuses a sandbox name the CLI would read as a flag', () => {
    const error = refusal(() => readOpenShellTarget({ LOOPCLAW_SANDBOX_OPENSHELL_NAME: '--help' }))
    expect(error.variable).toBe('LOOPCLAW_SANDBOX_BACKEND')
    expect(error.message).toContain('LOOPCLAW_SANDBOX_BACKEND=openshell')
  })

  it('refuses read-only, which a remote shell cannot honor', () => {
    const error = refusal(() => resolveToolSettings({ ...env, LOOPCLAW_SANDBOX: 'read-only' }, workspace(), { openshellProbe: openshellUp }))
    expect(error.message).toContain('openshell runs the shell on another machine and cannot honor read-only')
  })
})

describe('LOOPCLAW_SANDBOX_BACKEND=crabbox', () => {
  const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'crabbox', LOOPCLAW_SANDBOX_CRABBOX_PROVIDER: 'daytona' }

  it('starts with a CrabboxSandbox and reports that the shell runs on it', async () => {
    const result = await start(env, workspace(), { detect: enforced, crabboxProbe: crabboxUp })
    expect(result.error).toBeUndefined()
    expect(result.output()).toMatch(/sandbox: shell_exec and the file tools act on crabbox:daytona\/default:cbx_[0-9a-f]{12}:\/workspace\/loopzero, seeded once/)
  })

  it('refuses the start when the provider lacks claim-owned exec', async () => {
    const result = await start(env, workspace(), { detect: enforced, crabboxProbe: crabboxDown })
    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect(result.error?.message).toContain('LOOPCLAW_SANDBOX_BACKEND=crabbox cannot be used: provider local-container')
    expect(result.builds()).toBe(0)
  })

  it('derives the same lease id for the same workspace and session, and another for another session', () => {
    const first = readCrabboxTarget({}, '/srv/ws', 'main').leaseId
    expect(readCrabboxTarget({}, '/srv/ws', 'main').leaseId).toBe(first)
    expect(readCrabboxTarget({}, '/srv/ws', 'telegram:42').leaseId).not.toBe(first)
    expect(readCrabboxTarget({}, '/srv/other', 'main').leaseId).not.toBe(first)
    expect(first).toMatch(/^cbx_[0-9a-f]{12}$/)
  })

  it('claims the lease from the tool root', () => {
    const settings = resolveToolSettings(env, workspace(), { detect: enforced, crabboxProbe: crabboxUp })
    expect(settings.sandbox).toBeInstanceOf(CrabboxSandbox)
    expect(readCrabboxTarget(env, settings.toolRoot).repoDir).toBe(settings.toolRoot)
  })

  it('refuses a lease id Crabbox would not accept', () => {
    const error = refusal(() => readCrabboxTarget({ LOOPCLAW_SANDBOX_CRABBOX_LEASE_ID: 'cbx_short' }, '/srv/ws'))
    expect(error.message).toContain('LOOPCLAW_SANDBOX_BACKEND=crabbox')
  })
})

describe('LOOPCLAW_SANDBOX_BACKEND=mxc', () => {
  const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'mxc', LOOPCLAW_SANDBOX_MXC_EXECUTOR: 'C:\\mxc\\wxc-exec.exe' }

  it('starts with an MxcSandbox when the executor answers', async () => {
    const result = await start(env, workspace(), { detect: enforced, mxcProbe: mxcUp })
    expect(result.error).toBeUndefined()
    expect(resolveToolSettings(env, workspace(), { mxcProbe: mxcUp }).sandbox).toBeInstanceOf(MxcSandbox)
  })

  it('refuses the start on a host the executor does not run on', async () => {
    const result = await start(env, workspace(), { detect: enforced, mxcProbe: mxcDown })
    expect(result.error).toBeInstanceOf(LoopClawConfigError)
    expect(result.error?.message).toContain('LOOPCLAW_SANDBOX_BACKEND=mxc cannot be used: MXC runs only on Windows')
    expect(result.builds()).toBe(0)
  })

  it('needs the executor path', () => {
    const error = refusal(() => readMxcSettings({}))
    expect(error.variable).toBe('LOOPCLAW_SANDBOX_MXC_EXECUTOR')
  })

  it('reads the network setting and the ;-separated grants', () => {
    expect(readMxcSettings({ ...env, LOOPCLAW_SANDBOX_MXC_NETWORK: 'default', LOOPCLAW_SANDBOX_MXC_READONLY_PATHS: 'C:\\tools; C:\\sdk', LOOPCLAW_SANDBOX_MXC_READWRITE_PATHS: 'D:\\cache' })).toEqual({
      executorPath: 'C:\\mxc\\wxc-exec.exe',
      network: 'default',
      additionalReadonlyPaths: ['C:\\tools', 'C:\\sdk'],
      additionalReadwritePaths: ['D:\\cache'],
    })
  })

  it('refuses a network value other than none or default', () => {
    expect(refusal(() => readMxcSettings({ ...env, LOOPCLAW_SANDBOX_MXC_NETWORK: 'allowlist' })).variable).toBe('LOOPCLAW_SANDBOX_MXC_NETWORK')
  })

  it('refuses danger-full-access, since a ProcessContainer is always confined', () => {
    const error = refusal(() => resolveToolSettings({ ...env, LOOPCLAW_SANDBOX: 'danger-full-access' }, workspace(), { mxcProbe: mxcUp }))
    expect(error.message).toContain('mxc')
  })
})

describe('the file tools and the shell share the remote directory', () => {
  const cases = [
    {
      backend: 'openshell',
      env: (remote: string) => ({ LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR: remote, LOOPCLAW_SANDBOX_OPENSHELL_MODE: 'remote' }),
      deps: { openshellProbe: openshellUp, openshellSpawn: localOpenShell },
    },
    {
      backend: 'crabbox',
      env: (remote: string) => ({ LOOPCLAW_SANDBOX_CRABBOX_REMOTE_DIR: remote }),
      deps: { crabboxProbe: crabboxUp, crabboxSpawn: localCrabbox },
    },
  ] as const

  for (const { backend, env, deps } of cases) {
    function settingsOf() {
      const root = workspace()
      mkdirSync(join(root, 'files'), { recursive: true })
      writeFileSync(join(root, 'files', 'from-host.txt'), 'seeded\n')
      const remote = join(tempDir(`loopclaw-${backend}-box-`), 'work')
      const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: backend, ...env(remote) }, root, { detect: enforced, ...deps })
      if (settings.filesystem === undefined) throw new Error(`${backend}: no remote filesystem was wired`)
      return { settings, files: settings.filesystem, root }
    }

    it(`${backend}: gives the file tools a filesystem on the sandbox's own directory`, () => {
      const { settings, files } = settingsOf()
      expect(files).toBeInstanceOf(SshFilesystem)
      expect(files.describe()).toBe((settings.sandbox as OpenShellSandbox | CrabboxSandbox).describe())
    })

    it(`${backend}: seeds the remote directory from the tool root`, async () => {
      const { settings } = settingsOf()
      expect((await settings.sandbox.execute('cat from-host.txt')).stdout).toBe('seeded\n')
    })

    it(`${backend}: a command reads what a file tool wrote`, async () => {
      const { settings, files } = settingsOf()
      await files.writeFile('notes/a.txt', 'written by write_file\n')
      expect((await settings.sandbox.execute('cat notes/a.txt')).stdout).toBe('written by write_file\n')
    })

    it(`${backend}: a file tool reads what a command wrote, and the tool root is left alone`, async () => {
      const { settings, files, root } = settingsOf()
      await settings.sandbox.execute('printf "by shell_exec\\n" > out.txt')
      expect(await files.readFile('out.txt')).toBe('by shell_exec\n')
      expect(() => readFileSync(join(root, 'files', 'out.txt'))).toThrow(/ENOENT/)
    })
  }
})

describe('LOOPCLAW_SANDBOX_BACKEND=openshell in its default mirror mode, through startLoopClaw', () => {
  type Tool = { readonly name: string; readonly handler: (input: never) => unknown }

  async function controlTools(): Promise<{ readonly tools: readonly Tool[]; readonly toolRoot: string }> {
    const root = workspace()
    const remote = join(tempDir('loopclaw-openshell-mirror-'), 'sandbox')
    const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'openshell', LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR: remote }
    const result = await start(env, root, { detect: enforced, openshellProbe: openshellUp, openshellSpawn: localOpenShell })
    const options = await runControlTurn(result)
    return { tools: options.tools as readonly Tool[], toolRoot: join(root, 'files') }
  }

  function tool(tools: readonly Tool[], name: string): Tool {
    const found = tools.find((t) => t.name === name)
    if (found === undefined) throw new Error(`the /control agent has no ${name}; it has ${tools.map((t) => t.name).join(', ')}`)
    return found
  }

  it('keeps apply_patch on, since the file tools act on the local tool root', async () => {
    const { tools } = await controlTools()
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['write_file', 'edit_file', 'apply_patch', 'shell_exec']))
  })

  it('writes with write_file into the local tool root, and the next command reads it', async () => {
    const { tools, toolRoot } = await controlTools()
    await tool(tools, 'write_file').handler({ path: 'notes/a.txt', content: 'written locally\n' } as never)
    expect(readFileSync(join(toolRoot, 'notes/a.txt'), 'utf8')).toBe('written locally\n')
    expect(String(await tool(tools, 'shell_exec').handler({ command: 'cat notes/a.txt' } as never))).toContain('written locally')
  })

  it('keeps the host version of a file both sides changed and tells the agent where the sandbox version is', async () => {
    const { tools, toolRoot } = await controlTools()
    await tool(tools, 'write_file').handler({ path: 'both.txt', content: 'base\n' } as never)
    // The fake sandbox runs on this machine, so the command can also play the host editing the file.
    const command = `printf "sandbox\\n" > both.txt; printf "host\\n" > ${JSON.stringify(join(toolRoot, 'both.txt'))}; echo ran`
    const outcome = JSON.parse(String(await tool(tools, 'shell_exec').handler({ command } as never))) as { ok: boolean; stdout: string; stderr: string; exit_code: number }
    expect(readFileSync(join(toolRoot, 'both.txt'), 'utf8')).toBe('host\n')
    expect(outcome).toMatchObject({ ok: true, stdout: 'ran\n', exit_code: 0 })
    expect(outcome.stderr).toContain('kept the host version of "both.txt"')
    expect(outcome.stderr).toContain('the sandbox version was saved at')
  })

  it("copies a command's write back into the local tool root", async () => {
    const { tools, toolRoot } = await controlTools()
    await tool(tools, 'shell_exec').handler({ command: 'printf "by shell_exec\\n" > out.txt' } as never)
    expect(readFileSync(join(toolRoot, 'out.txt'), 'utf8')).toBe('by shell_exec\n')
  })
})
