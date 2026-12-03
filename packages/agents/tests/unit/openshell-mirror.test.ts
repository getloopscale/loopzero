import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { ConfigurationError } from 'loopzero-sdk/errors'
import { afterEach, describe, expect, it } from 'vitest'

import { OpenShellSandbox, WorkspaceMirrorConflictError } from '../../src/sandbox-backends-entry.js'
import { scriptedSpawn } from './cli-spawn-fixture.js'

/** `sandbox ssh-config` as `openshell` 0.1.11 printed it on 2026-12-03 (paths shortened). */
const RECORDED_SSH_CONFIG = `Host openshell-lz-probe-1.default
    User sandbox
    StrictHostKeyChecking yes
    ProxyCommand /usr/local/bin/openshell ssh-proxy --gateway-name lzlive --name lz-probe-1 --workspace default
`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/** A gateway whose sandbox is Ready; `ssh` runs the remote command on this machine. */
function readyGateway() {
  return scriptedSpawn((call) => {
    if (call.bin === 'ssh')
      return spawn('/bin/sh', ['-c', call.args.at(-1) ?? ''], { detached: true, stdio: 'pipe' })
    const sub = call.args.slice(call.args.indexOf('sandbox') + 1)
    if (sub[0] === 'get') return { stdout: JSON.stringify({ name: sub[1], phase: 'Ready' }) }
    if (sub[0] === 'ssh-config') return { stdout: RECORDED_SSH_CONFIG }
    return { stderr: `unexpected ${call.args.join(' ')}`, code: 64 }
  })
}

function mirrored(extra: { mirrorConflicts?: 'throw' | 'report' } = {}) {
  const local = tempDir('openshell-mirror-local-')
  const remote = join(tempDir('openshell-mirror-remote-'), 'sandbox')
  const box = new OpenShellSandbox({
    sandboxName: 'lz-mirror',
    remoteWorkDir: remote,
    spawn: readyGateway().spawn,
    mirrorFrom: local,
    ...extra,
  })
  return { box, local, remote }
}

describe('OpenShellSandbox with mirrorFrom', () => {
  it('runs each command on the current local files', async () => {
    const { box, local } = mirrored()
    writeFileSync(join(local, 'a.txt'), 'first\n')
    expect((await box.execute('cat a.txt')).stdout).toBe('first\n')
    writeFileSync(join(local, 'a.txt'), 'edited locally\n')
    expect((await box.execute('cat a.txt')).stdout).toBe('edited locally\n')
  })

  it('copies what the command wrote back into the local directory', async () => {
    const { box, local } = mirrored()
    await box.executeStreaming('mkdir -p out && printf "from the shell\\n" > out/r.txt')
    expect(readFileSync(join(local, 'out/r.txt'), 'utf8')).toBe('from the shell\n')
  })

  it('deletes locally what the command deleted', async () => {
    const { box, local } = mirrored()
    writeFileSync(join(local, 'gone.txt'), 'x')
    await box.execute('rm gone.txt')
    expect(existsSync(join(local, 'gone.txt'))).toBe(false)
  })

  it('does not bring back a remote file the host deleted before the next command', async () => {
    const { box, local, remote } = mirrored()
    writeFileSync(join(local, 'host-gone.txt'), 'x')
    await box.execute('true')
    rmSync(join(local, 'host-gone.txt'))
    await box.execute('true')
    expect(existsSync(join(local, 'host-gone.txt'))).toBe(false)
    expect(existsSync(join(remote, 'host-gone.txt'))).toBe(false)
  })

  it('keeps the local .git and never uploads it', async () => {
    const { box, local } = mirrored()
    mkdirSync(join(local, '.git'))
    writeFileSync(join(local, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    const result = await box.execute(
      'test -e .git; echo "git=$?"; mkdir .git; echo evil > .git/HEAD',
    )
    expect(result.stdout).toBe('git=1\n')
    expect(readFileSync(join(local, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n')
  })

  it('throws WorkspaceMirrorConflictError carrying the result when the host changed the same file', async () => {
    const { box, local } = mirrored()
    writeFileSync(join(local, 'a.txt'), 'base\n')
    const command = `printf "sandbox\\n" > a.txt; printf "host\\n" > ${JSON.stringify(join(local, 'a.txt'))}; echo done`
    const error = await box.execute(command).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WorkspaceMirrorConflictError)
    const conflict = error as WorkspaceMirrorConflictError
    expect(conflict.result).toMatchObject({ stdout: 'done\n', exitCode: 0 })
    expect(conflict.conflicts.map((c) => c.path)).toEqual(['a.txt'])
    expect(readFileSync(join(local, 'a.txt'), 'utf8')).toBe('host\n')
    expect(readFileSync(conflict.conflicts[0]?.sandboxCopy ?? '', 'utf8')).toBe('sandbox\n')
  })

  it("with mirrorConflicts 'report', returns the command's output and appends the conflict to stderr", async () => {
    const { box, local } = mirrored({ mirrorConflicts: 'report' })
    writeFileSync(join(local, 'a.txt'), 'base\n')
    const command = `printf "sandbox\\n" > a.txt; printf "host\\n" > ${JSON.stringify(join(local, 'a.txt'))}; echo done; echo warn >&2`

    const result = await box.execute(command)

    expect(result.stdout).toBe('done\n')
    expect(result.exitCode).toBe(0)
    expect(result.stderr.startsWith('warn\n')).toBe(true)
    expect(result.stderr).toContain('mirror conflict, kept the host version of "a.txt"')
    expect(result.stderr).toContain('the sandbox version was saved at')
    expect(readFileSync(join(local, 'a.txt'), 'utf8')).toBe('host\n')
  })

  it("refuses a mirrorConflicts other than 'throw' or 'report'", () => {
    expect(
      () =>
        new OpenShellSandbox({
          sandboxName: 'x',
          mirrorFrom: '/tmp',
          mirrorConflicts: 'ignore' as never,
        }),
    ).toThrow(ConfigurationError)
  })

  it('writes an uploaded file into the local directory, the source of truth', async () => {
    const { box, local } = mirrored()
    await box.uploadFile('in/data.bin', Buffer.from([0, 255]))
    expect([...readFileSync(join(local, 'in/data.bin'))]).toEqual([0, 255])
    expect((await box.execute('od -An -tu1 in/data.bin | tr -s " "')).stdout.trim()).toBe('0 255')
  })

  it('names the mirrored directory', () => {
    const { box, local } = mirrored()
    expect(box.mirrorDir).toBe(local)
  })

  it('refuses mirrorFrom together with seedFrom', () => {
    expect(
      () => new OpenShellSandbox({ sandboxName: 'x', seedFrom: '/tmp', mirrorFrom: '/tmp' }),
    ).toThrow(ConfigurationError)
  })

  it('refuses a relative mirrorFrom', () => {
    expect(() => new OpenShellSandbox({ sandboxName: 'x', mirrorFrom: 'files' })).toThrow(
      /mirrorFrom must be an absolute directory/,
    )
  })
})
