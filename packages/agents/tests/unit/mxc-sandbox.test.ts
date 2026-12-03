import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import { SandboxNotAvailableError, SandboxSecurityError } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  buildMxcCommandLine,
  buildMxcContainerRequest,
  buildMxcEnvironment,
  MXC_SCHEMA_VERSION,
  mxcBaselineReadonlyPaths,
  mxcExecutorArgs,
  MxcSandbox,
  probeMxcExecutor,
  validateMxcConfig,
} from '../../src/sandbox-backends-entry.js'
import type { MxcContainerRequest, MxcProbeSpawn } from '../../src/sandbox-backends-entry.js'
import { scriptedSpawn } from './cli-spawn-fixture.js'

/**
 * The fields, types and enums of MXC's stable request schema `mxc-config.schema.0.7.0-alpha.json`
 * that a request from this backend uses, recorded on 2026-12-03 from
 * https://github.com/microsoft/mxc/blob/ca5c0f408b6186efdcf4238facd19394dd6bac9a/schemas/stable/mxc-config.schema.0.7.0-alpha.json.
 * Every object there sets `additionalProperties: false` at the top level; `process` requires
 * `commandLine` and `process.env` is an array of strings.
 */
const SCHEMA_0_7_0_ALPHA = {
  topLevel: [
    'version',
    '$schema',
    '_comment',
    'appContainer',
    'containerId',
    'containment',
    'lifecycle',
    'process',
    'filesystem',
    'fallback',
    'network',
    'ui',
    'processContainer',
    'lxc',
    'seatbelt',
  ],
  containment: ['process', 'processcontainer', 'lxc', 'bubblewrap', 'seatbelt'],
  lifecycle: ['destroyOnExit', 'preservePolicy'],
  process: ['commandLine', 'cwd', 'env', 'timeout'],
  filesystem: ['readwritePaths', 'readonlyPaths', 'deniedPaths'],
  networkDefaultPolicy: ['allow', 'block'],
  networkEnforcementMode: ['capabilities', 'firewall', 'both'],
  network: [
    'defaultPolicy',
    'enforcementMode',
    'allowedHosts',
    'blockedHosts',
    'allowLocalNetwork',
    'proxy',
  ],
  ui: ['disable', 'clipboard', 'injection'],
  uiClipboard: ['none', 'read', 'write', 'all'],
  processContainer: ['leastPrivilege', 'capabilities', 'ui'],
  processContainerUi: ['isolation', 'desktopSystemControl', 'systemSettings', 'ime'],
  processContainerUiIsolation: ['desktop', 'handles', 'atoms', 'container'],
} as const

/** `wxc-exec --probe` answers in the shape OpenClaw's readiness check parses (tier, warnings, error). */
const PROBE_READY =
  '{"tier":"appcontainer-bfs","warnings":["base-container unavailable on this build"]}'
const PROBE_NO_TIER =
  '{"warnings":[],"error":"ProcessContainer is not supported on this Windows build"}'

const HOST_ENV = {
  SystemRoot: 'C:\\Windows',
  ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  PATH: 'C:\\Windows\\System32',
  USERNAME: 'agent',
  AWS_SECRET_ACCESS_KEY: 'must-not-reach-the-container',
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'mxc-test-'))
  dirs.push(dir)
  return dir
}

function keysWithin(record: object, allowed: readonly string[]): string[] {
  return Object.keys(record).filter((key) => !allowed.includes(key))
}

function request(
  overrides: Partial<Parameters<typeof buildMxcContainerRequest>[0]> = {},
): MxcContainerRequest {
  return buildMxcContainerRequest({
    containerId: 'loopzero-mxc-test',
    commandLine: 'cmd.exe /d /s /c "echo hi"',
    cwd: 'C:\\work',
    env: ['PATH=C:\\Windows\\System32'],
    timeoutMs: 30_000,
    readonlyPaths: ['C:\\Program Files'],
    readwritePaths: ['C:\\work', 'C:\\Temp\\x'],
    network: 'none',
    ...overrides,
  })
}

describe('the MXC request', () => {
  it('uses only fields and enum values the 0.7.0-alpha schema defines', () => {
    const r = request()
    expect(r.version).toBe(MXC_SCHEMA_VERSION)
    expect(keysWithin(r, SCHEMA_0_7_0_ALPHA.topLevel)).toEqual([])
    expect(SCHEMA_0_7_0_ALPHA.containment).toContain(r.containment)
    expect(keysWithin(r.lifecycle, SCHEMA_0_7_0_ALPHA.lifecycle)).toEqual([])
    expect(keysWithin(r.process, SCHEMA_0_7_0_ALPHA.process)).toEqual([])
    expect(keysWithin(r.filesystem, SCHEMA_0_7_0_ALPHA.filesystem)).toEqual([])
    expect(keysWithin(r.network, SCHEMA_0_7_0_ALPHA.network)).toEqual([])
    expect(SCHEMA_0_7_0_ALPHA.networkDefaultPolicy).toContain(r.network.defaultPolicy)
    expect(SCHEMA_0_7_0_ALPHA.networkEnforcementMode).toContain(r.network.enforcementMode)
    expect(keysWithin(r.ui, SCHEMA_0_7_0_ALPHA.ui)).toEqual([])
    expect(SCHEMA_0_7_0_ALPHA.uiClipboard).toContain(r.ui.clipboard)
    expect(keysWithin(r.processContainer, SCHEMA_0_7_0_ALPHA.processContainer)).toEqual([])
    expect(keysWithin(r.processContainer.ui, SCHEMA_0_7_0_ALPHA.processContainerUi)).toEqual([])
    expect(SCHEMA_0_7_0_ALPHA.processContainerUiIsolation).toContain(
      r.processContainer.ui.isolation,
    )
  })

  it('carries the schema types: an integer timeout and an env array of NAME=value strings', () => {
    const r = request({ timeoutMs: 1500.7 })
    expect(Number.isInteger(r.process.timeout)).toBe(true)
    expect(r.process.env.every((entry) => typeof entry === 'string' && entry.includes('='))).toBe(
      true,
    )
  })

  it('blocks the network and grants no capability by default', () => {
    const r = request()
    expect(r.network.defaultPolicy).toBe('block')
    expect(r.processContainer.capabilities).toEqual([])
  })

  it('grants internetClient only with network default', () => {
    const r = request({ network: 'default' })
    expect(r.network.defaultPolicy).toBe('allow')
    expect(r.processContainer.capabilities).toEqual(['internetClient'])
  })

  it('drops a read-only path that is also granted read-write, comparing as Windows does', () => {
    const r = request({
      readonlyPaths: ['c:/work/', 'C:\\Program Files'],
      readwritePaths: ['C:\\work'],
    })
    expect(r.filesystem.readonlyPaths).toEqual(['C:\\Program Files'])
  })

  it('destroys the container on exit', () => {
    expect(request().lifecycle).toEqual({ destroyOnExit: true, preservePolicy: false })
  })

  it('travels base64-encoded after --config-base64', () => {
    const r = request()
    const [flag, encoded] = mxcExecutorArgs(r)
    expect(flag).toBe('--config-base64')
    expect(JSON.parse(Buffer.from(encoded ?? '', 'base64').toString('utf8'))).toEqual(r)
  })
})

describe('the MXC command line and environment', () => {
  it('runs the script through ComSpec with AutoRun off and one outer quote pair', () => {
    expect(buildMxcCommandLine('echo "a b"', HOST_ENV)).toBe(
      'C:\\Windows\\System32\\cmd.exe /d /s /c "echo "a b""',
    )
  })

  it('falls back to cmd.exe without ComSpec', () => {
    expect(buildMxcCommandLine('ver', {})).toBe('cmd.exe /d /s /c "ver"')
  })

  it('copies only the OS variables from the host, never a credential', () => {
    const env = buildMxcEnvironment({}, HOST_ENV)
    expect(env).toContain('USERNAME=agent')
    expect(env.some((entry) => entry.startsWith('AWS_SECRET_ACCESS_KEY='))).toBe(false)
  })

  it('lets the caller override a variable case-insensitively and drops a name containing =', () => {
    const env = buildMxcEnvironment({ path: 'D:\\bin', 'A=B': 'x' }, HOST_ENV)
    expect(env.filter((entry) => entry.toLowerCase().startsWith('path='))).toEqual(['path=D:\\bin'])
    expect(env.some((entry) => entry.startsWith('A=B'))).toBe(false)
  })

  it('names Program Files, System32 and SysWOW64 as the read-only baseline', () => {
    expect(mxcBaselineReadonlyPaths(HOST_ENV)).toEqual([
      'C:\\Program Files',
      'C:\\Program Files (x86)',
      'C:\\Windows\\System32',
      'C:\\Windows\\SysWOW64',
    ])
  })
})

describe('probeMxcExecutor', () => {
  const answering =
    (stdout: string, status = 0): MxcProbeSpawn =>
    () => ({ status, stdout, stderr: '' })

  it('refuses a host that is not Windows without running anything', () => {
    let ran = false
    const probe = probeMxcExecutor('C:\\mxc\\wxc-exec.exe', {
      platform: 'linux',
      probe: () => {
        ran = true
        return { status: 0, stdout: PROBE_READY, stderr: '' }
      },
    })
    expect(probe).toEqual({
      ok: false,
      reason: 'MXC ProcessContainer runs only on Windows hosts; this host is linux',
    })
    expect(ran).toBe(false)
  })

  it('accepts a selected isolation tier and keeps its warnings', () => {
    expect(
      probeMxcExecutor('C:\\mxc\\wxc-exec.exe', {
        platform: 'win32',
        probe: answering(PROBE_READY),
      }),
    ).toEqual({
      ok: true,
      tier: 'appcontainer-bfs',
      warnings: ['base-container unavailable on this build'],
    })
  })

  it('refuses a check that exits 0 without a tier, quoting its error', () => {
    const probe = probeMxcExecutor('C:\\mxc\\wxc-exec.exe', {
      platform: 'win32',
      probe: answering(PROBE_NO_TIER),
    })
    expect(probe).toEqual({
      ok: false,
      reason:
        'MXC cannot select an isolation tier on this host: ProcessContainer is not supported on this Windows build',
    })
  })

  it('refuses output that is not JSON', () => {
    expect(
      probeMxcExecutor('C:\\mxc\\wxc-exec.exe', {
        platform: 'win32',
        probe: answering('usage: wxc-exec'),
      }).ok,
    ).toBe(false)
  })
})

describe('MxcSandbox', () => {
  it('refuses a relative executor path', () => {
    expect(() => validateMxcConfig({ executorPath: 'wxc-exec.exe', workDir: '/w' })).toThrow(
      ConfigurationError,
    )
  })

  it('refuses to run on a host that is not Windows', async () => {
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\mxc\\wxc-exec.exe',
      workDir: tempDir(),
      platform: 'linux',
    })
    await expect(sandbox.execute('ver')).rejects.toThrow(SandboxNotAvailableError)
  })

  it('starts the executor with the encoded request and returns its streams and status', async () => {
    const workDir = tempDir()
    const { spawn: fake, calls } = scriptedSpawn(() => ({
      stdout: 'hi\r\n',
      stderr: 'warn',
      code: 3,
    }))
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\mxc\\wxc-exec.exe',
      workDir,
      platform: 'win32',
      hostEnv: HOST_ENV,
      spawn: fake,
    })
    const result = await sandbox.execute('echo hi')
    expect(result).toEqual({ stdout: 'hi\r\n', stderr: 'warn', exitCode: 3, timedOut: false })
    const sent = JSON.parse(
      Buffer.from(calls[0]?.args[1] ?? '', 'base64').toString('utf8'),
    ) as MxcContainerRequest
    expect(calls[0]?.bin).toBe('C:\\mxc\\wxc-exec.exe')
    expect(sent.process.commandLine).toBe('C:\\Windows\\System32\\cmd.exe /d /s /c "echo hi"')
    expect(sent.process.cwd).toBe(workDir)
    expect(sent.filesystem.readwritePaths[0]).toBe(workDir)
  })

  it('grants the workspace read-only under readOnlyWorkspace', () => {
    const workDir = tempDir()
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\x.exe',
      workDir,
      readOnlyWorkspace: true,
      hostEnv: HOST_ENV,
    })
    const r = sandbox.buildRequest('ver', tempDir(), 1000)
    expect(r.filesystem.readonlyPaths).toContain(workDir)
    expect(r.filesystem.readwritePaths).not.toContain(workDir)
  })

  it('starts the executor without the host credentials', async () => {
    const { spawn: fake, calls } = scriptedSpawn(() => ({ code: 0 }))
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\x.exe',
      workDir: tempDir(),
      platform: 'win32',
      hostEnv: HOST_ENV,
      spawn: fake,
    })
    await sandbox.execute('ver')
    expect(calls[0]?.options.env?.AWS_SECRET_ACCESS_KEY).toBeUndefined()
    expect(calls[0]?.options.env?.ComSpec).toBe(HOST_ENV.ComSpec)
  })

  it('removes the per-command temp directory after the run', async () => {
    const tempRoot = tempDir()
    const { spawn: fake, calls } = scriptedSpawn(() => ({ code: 0 }))
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\x.exe',
      workDir: tempDir(),
      platform: 'win32',
      hostEnv: HOST_ENV,
      tempRoot,
      spawn: fake,
    })
    await sandbox.execute('ver')
    const sent = JSON.parse(
      Buffer.from(calls[0]?.args[1] ?? '', 'base64').toString('utf8'),
    ) as MxcContainerRequest
    const temp = sent.filesystem.readwritePaths.find((path) => path.startsWith(tempRoot)) ?? ''
    expect(temp).not.toBe('')
    expect(() => readFileSync(temp)).toThrow(/ENOENT/)
  })

  it('refuses an additional path that does not exist', () => {
    const sandbox = new MxcSandbox({
      executorPath: 'C:\\x.exe',
      workDir: tempDir(),
      additionalReadonlyPaths: ['/does/not/exist'],
      hostEnv: HOST_ENV,
    })
    expect(() => sandbox.buildRequest('ver', tempDir(), 1000)).toThrow(/does not exist/)
  })

  it('writes an upload into the workspace on the host', async () => {
    const workDir = tempDir()
    await new MxcSandbox({ executorPath: 'C:\\x.exe', workDir }).uploadFile('a/b.txt', 'hello')
    expect(readFileSync(join(workDir, 'a/b.txt'), 'utf8')).toBe('hello')
  })

  it('refuses an upload through a symlink that leads outside the workspace', async () => {
    const workDir = tempDir()
    const outside = tempDir()
    symlinkSync(outside, join(workDir, 'link'))
    await expect(
      new MxcSandbox({ executorPath: 'C:\\x.exe', workDir }).uploadFile('link/x.txt', 'x'),
    ).rejects.toThrow(SandboxSecurityError)
    expect(() => readFileSync(join(outside, 'x.txt'))).toThrow(/ENOENT/)
  })

  it('refuses any upload under readOnlyWorkspace', async () => {
    const workDir = tempDir()
    mkdirSync(join(workDir, 'a'))
    await expect(
      new MxcSandbox({ executorPath: 'C:\\x.exe', workDir, readOnlyWorkspace: true }).uploadFile(
        'a/x',
        'x',
      ),
    ).rejects.toThrow(/read-only/)
  })

  it('reports no network unless network default is chosen', () => {
    expect(new MxcSandbox({ executorPath: 'C:\\x.exe', workDir: '/w' }).networkPolicy).toEqual({
      mode: 'none',
    })
    expect(
      new MxcSandbox({ executorPath: 'C:\\x.exe', workDir: '/w', network: 'default' })
        .networkPolicy,
    ).toEqual({ mode: 'unrestricted' })
  })
})
