import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import { SandboxNotAvailableError, SandboxSecurityError } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  buildOpenShellSshArgs,
  OpenShellCommandError,
  OpenShellSandbox,
  openShellCreateArgs,
  openShellGlobalArgs,
  parseOpenShellPhase,
  prepareOpenShellSshConfig,
  probeOpenShell,
  validateOpenShellConfig,
  SshFilesystem,
} from '../../src/sandbox-backends-entry.js'
import type { OpenShellProbeSpawn } from '../../src/sandbox-backends-entry.js'
import { scriptedSpawn } from './cli-spawn-fixture.js'
import type { CliAnswer, SpawnCall } from './cli-spawn-fixture.js'

/**
 * `sandbox ssh-config` as `openshell` 0.1.11 printed it on 2026-12-03 for a local gateway named
 * `lzlive` (paths shortened). The backend only needs the Host alias and the ProxyCommand line.
 */
const RECORDED_SSH_CONFIG = `Host openshell-lz-probe-1.default
    User sandbox
    StrictHostKeyChecking yes
    UserKnownHostsFile "/home/u/.config/openshell/known_hosts/lzlive/openshell-lz-probe-1.default"
    GlobalKnownHostsFile /dev/null
    HostKeyAlias openshell-lz-probe-1.default
    HostKeyAlgorithms ssh-ed25519
    LogLevel ERROR
    ProxyCommand /usr/local/bin/openshell ssh-proxy --gateway-name lzlive --name lz-probe-1 --workspace default --known-hosts /home/u/.config/openshell/known_hosts/lzlive/openshell-lz-probe-1.default
`

/** `sandbox get` stderr for a missing sandbox, as `openshell` 0.1.11 printed it (exit 1). */
const RECORDED_NOT_FOUND = `Error:   × code: 'Some requested entity was not found', message: "sandbox not found"\n`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function remoteDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'openshell-remote-'))
  dirs.push(dir)
  return dir
}

/**
 * A gateway whose sandbox is `missing` until created, then `Ready`; `ssh` runs the remote command
 * on this machine in a new session, the way sshd starts it.
 */
function gateway(
  options: {
    missing?: boolean
    phases?: string[]
    overrides?: (call: SpawnCall) => CliAnswer | undefined
  } = {},
) {
  let exists = options.missing !== true
  const phases = [...(options.phases ?? [])]
  return scriptedSpawn((call) => {
    const override = options.overrides?.(call)
    if (override !== undefined) return override
    if (call.bin === 'ssh')
      return spawn('/bin/sh', ['-c', call.args.at(-1) ?? ''], { detached: true, stdio: 'pipe' })
    const sub = call.args.slice(call.args.indexOf('sandbox') + 1)
    if (sub[0] === 'get') {
      if (!exists) return { stderr: RECORDED_NOT_FOUND, code: 1 }
      return { stdout: JSON.stringify({ name: sub[1], phase: phases.shift() ?? 'Ready' }) }
    }
    if (sub[0] === 'create') {
      exists = true
      return { stdout: 'Sandbox allocated\n' }
    }
    if (sub[0] === 'ssh-config') return { stdout: RECORDED_SSH_CONFIG }
    if (sub[0] === 'delete')
      return exists ? { stdout: '' } : { stderr: RECORDED_NOT_FOUND, code: 1 }
    return { stderr: `unexpected ${call.args.join(' ')}`, code: 64 }
  })
}

function subcommands(calls: readonly SpawnCall[]): string[] {
  return calls
    .filter((call) => call.bin === 'openshell')
    .map((call) =>
      call.args.slice(call.args.indexOf('sandbox'), call.args.indexOf('sandbox') + 2).join(' '),
    )
}

describe('validateOpenShellConfig', () => {
  it('refuses a sandbox name that could be read as an option', () => {
    expect(() => validateOpenShellConfig({ sandboxName: '-rf' })).toThrow(ConfigurationError)
  })

  it('refuses a workspace outside OpenShell 19-character contract', () => {
    expect(() =>
      validateOpenShellConfig({ sandboxName: 'ok', workspace: 'a-very-long-workspace-name' }),
    ).toThrow(/workspace/)
  })

  it('refuses a relative policy path, naming the field', () => {
    expect(() => validateOpenShellConfig({ sandboxName: 'ok', policy: 'policy.yaml' })).toThrow(
      /policy must be an absolute path/,
    )
  })

  it('refuses a provider that starts with a dash', () => {
    expect(() => validateOpenShellConfig({ sandboxName: 'ok', providers: ['--gpu'] })).toThrow(
      /providers/,
    )
  })
})

describe('the openshell argv', () => {
  it('puts the gateway, endpoint and workspace flags before the subcommand', () => {
    expect(
      openShellGlobalArgs({
        sandboxName: 'x',
        gateway: 'lab',
        gatewayEndpoint: 'https://lab.example',
        workspace: 'research',
      }),
    ).toEqual([
      '--gateway',
      'lab',
      '--gateway-endpoint',
      'https://lab.example',
      '--workspace',
      'research',
    ])
  })

  it('creates detached, without auto providers by default, with one --provider per distinct name', () => {
    expect(
      openShellCreateArgs({
        sandboxName: 'x',
        from: 'openclaw',
        providers: ['openai', 'openai', 'nvidia'],
        gpu: true,
      }),
    ).toEqual([
      'sandbox',
      'create',
      '--name',
      'x',
      '--from',
      'openclaw',
      '--gpu',
      '--no-auto-providers',
      '--provider',
      'openai',
      '--provider',
      'nvidia',
      '--detach',
      '--',
      'sleep',
      'infinity',
    ])
  })

  it('reads the phase from sandbox get JSON and nothing from other output', () => {
    expect(parseOpenShellPhase('{"phase":"Provisioning"}')).toBe('Provisioning')
    expect(parseOpenShellPhase('{}')).toBeUndefined()
    expect(parseOpenShellPhase('not json')).toBeUndefined()
  })

  it('takes the Host alias from the recorded ssh-config', () => {
    expect(prepareOpenShellSshConfig(RECORDED_SSH_CONFIG).host).toBe('openshell-lz-probe-1.default')
  })

  it('hands a configured gateway endpoint to the ssh proxy as --server', () => {
    const { configText } = prepareOpenShellSshConfig(RECORDED_SSH_CONFIG, 'https://lab.example')
    expect(configText).toMatch(
      /ProxyCommand .* --known-hosts \S+ --server 'https:\/\/lab\.example'$/m,
    )
  })

  it('refuses a configuration with no Host', () => {
    expect(() => prepareOpenShellSshConfig('ProxyCommand x ssh-proxy\n')).toThrow(
      OpenShellCommandError,
    )
  })

  it('runs ssh through the printed file with no agent or forwarding', () => {
    const args = buildOpenShellSshArgs('/tmp/cfg', 'h.default', 'true')
    expect(args.slice(0, 3)).toEqual(['-F', '/tmp/cfg', '-T'])
    expect(args).toEqual(
      expect.arrayContaining(['BatchMode=yes', 'ForwardAgent=no', 'ClearAllForwardings=yes']),
    )
    expect(args.slice(-3)).toEqual(['--', 'h.default', 'true'])
  })
})

describe('OpenShellSandbox', () => {
  it('creates a missing sandbox once, waits for Ready, then runs the command in the remote directory', async () => {
    const dir = remoteDir()
    const { spawn: fake, calls } = gateway({ missing: true, phases: ['Provisioning', 'Ready'] })
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: dir,
      spawn: fake,
    })
    const result = await sandbox.execute('pwd; echo err >&2; exit 3')
    expect(result).toEqual({ stdout: `${dir}\n`, stderr: 'err\n', exitCode: 3, timedOut: false })
    expect(subcommands(calls)).toEqual([
      'sandbox get',
      'sandbox create',
      'sandbox get',
      'sandbox get',
      'sandbox ssh-config',
    ])
    await sandbox.dispose()
  })

  it('reuses an existing Ready sandbox without creating one', async () => {
    const { spawn: fake, calls } = gateway()
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remoteDir(),
      spawn: fake,
    })
    await sandbox.execute('true')
    await sandbox.execute('true')
    expect(subcommands(calls)).toEqual(['sandbox get', 'sandbox ssh-config'])
    await sandbox.dispose()
  })

  it('writes the printed ssh configuration to a private file that dispose removes', async () => {
    const { spawn: fake, calls } = gateway()
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remoteDir(),
      spawn: fake,
    })
    await sandbox.ensureReady()
    const ssh = calls.find((call) => call.bin === 'ssh')
    const file = ssh?.args[1] ?? ''
    expect(readFileSync(file, 'utf8')).toBe(RECORDED_SSH_CONFIG)
    await sandbox.dispose()
    expect(() => readFileSync(file)).toThrow(/ENOENT/)
  })

  it('raises OpenShellCommandError with the gateway stderr when get fails for another reason', async () => {
    const { spawn: fake } = gateway({
      overrides: (call) =>
        call.args.includes('get')
          ? { stderr: 'transport error: connection refused', code: 1 }
          : undefined,
    })
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remoteDir(),
      spawn: fake,
    })
    const error = await sandbox.execute('true').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(OpenShellCommandError)
    expect((error as OpenShellCommandError).message).toContain(
      'openshell sandbox get failed with exit code 1: transport error: connection refused',
    )
  })

  it('refuses a sandbox that reports the Error phase, naming it', async () => {
    const { spawn: fake } = gateway({ missing: true, phases: ['Error'] })
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remoteDir(),
      spawn: fake,
    })
    await expect(sandbox.execute('true')).rejects.toThrow(SandboxNotAvailableError)
  })

  it('retries preparation after a failure instead of caching it', async () => {
    let failures = 1
    const { spawn: fake } = gateway({
      overrides: (call) =>
        call.args.includes('ssh-config') && failures-- > 0
          ? { stderr: 'boom', code: 2 }
          : undefined,
    })
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remoteDir(),
      spawn: fake,
    })
    await expect(sandbox.execute('true')).rejects.toThrow(/ssh-config failed/)
    expect((await sandbox.execute('echo ok')).stdout).toBe('ok\n')
    await sandbox.dispose()
  })

  it('reports a timeout as exit 124 and kills the remote command', async () => {
    const dir = remoteDir()
    const { spawn: fake } = gateway()
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: dir,
      spawn: fake,
    })
    const result = await sandbox.execute('sleep 1; touch survived', { timeoutMs: 200 })
    expect(result).toMatchObject({ exitCode: 124, timedOut: true })
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    expect(() => readFileSync(join(dir, 'survived'))).toThrow(/ENOENT/)
    await sandbox.dispose()
  })

  it('uploads a file into the remote directory', async () => {
    const dir = remoteDir()
    const { spawn: fake } = gateway()
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: dir,
      spawn: fake,
    })
    await sandbox.uploadFile('sub/a.txt', 'hello')
    expect(readFileSync(join(dir, 'sub/a.txt'), 'utf8')).toBe('hello')
    await sandbox.dispose()
  })

  it('refuses an upload outside the remote directory before contacting the gateway', async () => {
    const { spawn: fake, calls } = gateway()
    const sandbox = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: '/sandbox',
      spawn: fake,
    })
    await expect(sandbox.uploadFile('../etc/passwd', 'x')).rejects.toThrow(SandboxSecurityError)
    expect(calls).toEqual([])
  })

  it('deletes the sandbox on remove and accepts one already gone', async () => {
    const { spawn: fake, calls } = gateway({ missing: true })
    const sandbox = new OpenShellSandbox({ sandboxName: 'lz-test', spawn: fake })
    await sandbox.remove()
    expect(subcommands(calls)).toEqual(['sandbox delete'])
  })

  it('starts the CLI without credentials unless auto providers are on', async () => {
    process.env.LOOPZERO_TEST_PROVIDER_KEY = 'secret-value'
    try {
      const { spawn: fake, calls } = gateway({ missing: true })
      await new OpenShellSandbox({ sandboxName: 'lz-test', spawn: fake }).remove()
      await new OpenShellSandbox({
        sandboxName: 'lz-test',
        autoProviders: true,
        spawn: fake,
      }).remove()
      expect(calls[0]?.options.env?.LOOPZERO_TEST_PROVIDER_KEY).toBeUndefined()
      expect(calls[1]?.options.env?.LOOPZERO_TEST_PROVIDER_KEY).toBe('secret-value')
    } finally {
      delete process.env.LOOPZERO_TEST_PROVIDER_KEY
    }
  })
})

describe('probeOpenShell', () => {
  const answers =
    (list: { status: number; stderr?: string }): OpenShellProbeSpawn =>
    (_bin, args) =>
      args[0] === '--version'
        ? { status: 0, stdout: 'openshell 0.1.11\n', stderr: '' }
        : { status: list.status, stdout: '', stderr: list.stderr ?? '' }

  it('accepts a CLI whose gateway answers sandbox list', () => {
    expect(probeOpenShell({ sandboxName: 'x' }, answers({ status: 0 }))).toEqual({
      ok: true,
      version: 'openshell 0.1.11',
    })
  })

  it('quotes the gateway error when sandbox list fails', () => {
    const probe = probeOpenShell(
      { sandboxName: 'x' },
      answers({ status: 1, stderr: 'no active gateway' }),
    )
    expect(probe).toEqual({
      ok: false,
      reason: 'the OpenShell gateway did not answer `openshell sandbox list`: no active gateway',
    })
  })

  it('says the CLI is missing when it cannot be spawned', () => {
    const missing: OpenShellProbeSpawn = () => ({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
    })
    expect(probeOpenShell({ sandboxName: 'x' }, missing)).toEqual({
      ok: false,
      reason: 'openshell was not found on PATH',
    })
  })

  it('reports an invalid configuration without spawning', () => {
    let spawned = false
    const probe = probeOpenShell({ sandboxName: 'BAD NAME' }, () => {
      spawned = true
      return { status: 0, stdout: '', stderr: '' }
    })
    expect(probe.ok).toBe(false)
    expect(spawned).toBe(false)
  })

  it('passes the gateway flags to the sandbox list probe', () => {
    const seen: string[][] = []
    probeOpenShell({ sandboxName: 'x', gateway: 'lab' }, (_bin, args) => {
      seen.push([...args])
      return { status: 0, stdout: '', stderr: '' }
    })
    expect(seen[1]).toEqual(['--gateway', 'lab', 'sandbox', 'list'])
  })
})

it('keeps a policy file readable check honest about the file kind', () => {
  const dir = remoteDir()
  const policy = join(dir, 'policy.yaml')
  writeFileSync(policy, 'version: 1\n')
  expect(() => validateOpenShellConfig({ sandboxName: 'ok', policy })).not.toThrow()
  expect(() => validateOpenShellConfig({ sandboxName: 'ok', policy: dir })).toThrow(
    /not a regular file/,
  )
})

describe('OpenShellSandbox with an SshFilesystem on the same sandbox', () => {
  function shared() {
    const remote = join(remoteDir(), 'work')
    const local = remoteDir()
    writeFileSync(join(local, 'seeded.txt'), 'from the host\n')
    const box = new OpenShellSandbox({
      sandboxName: 'lz-test',
      remoteWorkDir: remote,
      spawn: gateway().spawn,
      seedFrom: local,
    })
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
})
