import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import { SandboxNotAvailableError, SandboxSecurityError } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'

import {
  buildSshArgs,
  detectSsh,
  probeSshTarget,
  remoteExecCommand,
  SshSandbox,
  validateSshTarget,
} from '../../src/sandbox-backends-entry.js'
import type { SshTarget } from '../../src/sandbox-backends-entry.js'

const KEY_MATERIAL = 'PRIVATE-KEY-MATERIAL-THAT-MUST-NEVER-BE-PRINTED'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function keyFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ssh-sandbox-test-'))
  dirs.push(dir)
  const path = join(dir, 'id_test')
  writeFileSync(path, KEY_MATERIAL, { mode: 0o600 })
  return path
}

function target(overrides: Partial<SshTarget> = {}): SshTarget {
  return {
    host: 'build.example.org',
    user: 'agent',
    port: 2222,
    identityFile: keyFile(),
    remoteWorkDir: '/srv/work',
    ...overrides,
  }
}

function optionValues(args: readonly string[]): string[] {
  return args.flatMap((arg, i) => (args[i - 1] === '-o' ? [arg] : []))
}

describe('buildSshArgs', () => {
  it('pins host key checking on and authentication to the key alone', () => {
    const options = optionValues(buildSshArgs(target(), 'true'))
    expect(options).toEqual(
      expect.arrayContaining([
        'StrictHostKeyChecking=yes',
        'BatchMode=yes',
        'IdentitiesOnly=yes',
        'PasswordAuthentication=no',
        'UpdateHostKeys=no',
      ]),
    )
    expect(options.filter((o) => o.startsWith('StrictHostKeyChecking'))).toEqual([
      'StrictHostKeyChecking=yes',
    ])
  })

  it('opens no agent, X11 or port forwarding', () => {
    expect(optionValues(buildSshArgs(target(), 'true'))).toEqual(
      expect.arrayContaining(['ForwardAgent=no', 'ForwardX11=no', 'ClearAllForwardings=yes']),
    )
  })

  it('passes key, port and user as their own arguments and ends options before the host', () => {
    const t = target()
    const args = buildSshArgs(t, 'the-remote-command')
    expect(args[args.indexOf('-i') + 1]).toBe(t.identityFile)
    expect(args[args.indexOf('-p') + 1]).toBe('2222')
    expect(args[args.indexOf('-l') + 1]).toBe('agent')
    expect(args.slice(-3)).toEqual(['--', 'build.example.org', 'the-remote-command'])
  })

  it('defaults the port to 22 and the connect timeout to 10 seconds', () => {
    const args = buildSshArgs(target({ port: undefined }), 'true')
    expect(args[args.indexOf('-p') + 1]).toBe('22')
    expect(optionValues(args)).toContain('ConnectTimeout=10')
  })

  it('checks the host key against a named known_hosts file, quoted for a path with spaces', () => {
    const knownHostsFile = keyFile()
    expect(optionValues(buildSshArgs(target({ knownHostsFile }), 'true'))).toContain(
      `UserKnownHostsFile="${knownHostsFile}"`,
    )
  })
})

describe('remoteExecCommand', () => {
  it('passes the directory and the command as single-quoted arguments of the wrapper', () => {
    const line = remoteExecCommand('/srv/it is', "echo 'hi'; rm -rf x")
    expect(line.startsWith("sh -c '")).toBe(true)
    expect(line.endsWith(` loopzero-ssh '/srv/it is' 'echo '\\''hi'\\''; rm -rf x'`)).toBe(true)
  })
})

describe('validateSshTarget', () => {
  const refusals: [string, Partial<SshTarget>, RegExp][] = [
    ['a host read as an option', { host: '-oProxyCommand=evil' }, /host must be/],
    ['a host with a space', { host: 'a b' }, /host must be/],
    ['a user with a space', { user: 'a b' }, /user must be/],
    ['a user read as an option', { user: '-l' }, /user must be/],
    ['port 0', { port: 0 }, /port must be an integer from 1 to 65535/],
    ['port 70000', { port: 70_000 }, /port must be an integer from 1 to 65535/],
    [
      'a relative remote directory',
      { remoteWorkDir: 'work' },
      /remoteWorkDir must be an absolute POSIX path/,
    ],
    [
      'a relative key path',
      { identityFile: 'id_ed25519' },
      /identityFile must be an absolute path/,
    ],
    [
      'a missing key file',
      { identityFile: '/nonexistent/id_ed25519' },
      /identityFile \/nonexistent\/id_ed25519 is not readable: ENOENT/,
    ],
    [
      'a missing known_hosts file',
      { knownHostsFile: '/nonexistent/known_hosts' },
      /knownHostsFile \/nonexistent\/known_hosts is not readable/,
    ],
  ]

  for (const [what, overrides, message] of refusals) {
    it(`refuses ${what} with a typed configuration error`, () => {
      const error = (() => {
        try {
          validateSshTarget(target(overrides))
        } catch (e) {
          return e
        }
        return undefined
      })()
      expect(error).toBeInstanceOf(ConfigurationError)
      expect(error).toMatchObject({ code: 'invalid_ssh_sandbox_config' })
      expect((error as Error).message).toMatch(message)
    })
  }

  it('refuses a key path that is a directory', () => {
    expect(() => validateSshTarget(target({ identityFile: tmpdir() }))).toThrow(
      /is not a regular file/,
    )
  })

  it('accepts a complete target', () => {
    expect(() => validateSshTarget(target())).not.toThrow()
  })

  it('never puts the key content in a message', () => {
    const t = target({ host: '-bad' })
    expect(() => validateSshTarget(t)).toThrow()
    try {
      validateSshTarget(t)
    } catch (e) {
      expect((e as Error).message).not.toContain(KEY_MATERIAL)
    }
  })
})

describe('SshSandbox error paths', () => {
  it('refuses an invalid target at construction', () => {
    expect(() => new SshSandbox({ ...target(), host: '' })).toThrow(ConfigurationError)
  })

  it('reports a missing ssh binary as SandboxNotAvailableError naming it', async () => {
    const sandbox = new SshSandbox({ ...target(), sshBin: '/nonexistent/ssh-binary' })
    await expect(sandbox.execute('true')).rejects.toThrow(SandboxNotAvailableError)
    await expect(sandbox.execute('true')).rejects.toThrow(
      /\/nonexistent\/ssh-binary was not found on PATH/,
    )
  })

  it('refuses an upload outside the remote working directory before connecting', async () => {
    const sandbox = new SshSandbox({ ...target(), sshBin: '/nonexistent/ssh-binary' })
    await expect(sandbox.uploadFile('../etc/passwd', 'x')).rejects.toBeInstanceOf(
      SandboxSecurityError,
    )
    await expect(sandbox.uploadFile('/srv/workspace-sibling/f', 'x')).rejects.toBeInstanceOf(
      SandboxSecurityError,
    )
  })

  it('states unrestricted egress, since it confines nothing on the remote host', () => {
    expect(new SshSandbox(target()).networkPolicy).toEqual({ mode: 'unrestricted' })
  })

  it('describes its target without the key path or content', () => {
    const sandbox = new SshSandbox(target())
    expect(sandbox.describe()).toBe('agent@build.example.org:2222:/srv/work')
  })
})

describe('detectSsh and probeSshTarget', () => {
  it('says a missing ssh client is missing', () => {
    expect(detectSsh('/nonexistent/ssh-binary')).toEqual({
      ok: false,
      reason: '/nonexistent/ssh-binary was not found on PATH',
    })
  })

  it('reports an invalid target as a reason instead of throwing', () => {
    const probe = probeSshTarget(target({ port: -1 }))
    expect(probe.ok).toBe(false)
    expect(probe.ok ? '' : probe.reason).toMatch(/port must be/)
  })

  it('accepts a reachable target whose channel stdin is closed, as the probe leaves it', () => {
    // A stand-in ssh: runs the remote command here, in a session of its own, with stdin at EOF, as
    // sshd does for the probe's channel. The kill-on-disconnect wrapper reads that EOF as the client
    // having gone and kills the command, which made every probe of a reachable host fail (found
    // against an alpine sshd on 2026-12-01).
    const dir = mkdtempSync(join(tmpdir(), 'ssh-probe-'))
    dirs.push(dir)
    const fakeSsh = join(dir, 'ssh')
    writeFileSync(
      fakeSsh,
      '#!/bin/sh\nfor last; do :; done\nexec setsid sh -c "$last" </dev/null\n',
      { mode: 0o755 },
    )
    expect(probeSshTarget(target({ sshBin: fakeSsh, remoteWorkDir: dir }))).toEqual({ ok: true })
    const missing = probeSshTarget(target({ sshBin: fakeSsh, remoteWorkDir: join(dir, 'missing') }))
    expect(missing.ok ? '' : missing.reason).toMatch(/cannot enter the remote working directory/)
  })

  it('reports a client that cannot run as a reason naming the target', () => {
    const probe = probeSshTarget(target({ sshBin: '/nonexistent/ssh-binary' }))
    expect(probe.ok ? '' : probe.reason).toMatch(
      /^ssh to agent@build\.example\.org:2222 could not run/,
    )
  })
})
