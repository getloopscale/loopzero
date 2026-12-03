import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { REMOTE_WORKDIR_EXIT_CODE, SshSandbox } from '../../src/sandbox-backends-entry.js'

/**
 * The remote half of `SshSandbox`, run on this machine. A stand-in `ssh` skips the options and runs
 * the remote command line the way sshd does: through a shell that leads a new session (`setsid`).
 * Everything the backend sends to the remote side is therefore exercised for real: the quoting, the
 * working directory, the exit status, the split of stdout and stderr, and the watcher that kills
 * the remote process group when the channel closes. What it cannot show is OpenSSH itself; the live
 * test in `apps/loopclaw/tests/live/sandbox-ssh.live.test.ts` does.
 */
// eslint-disable-next-line sonarjs/no-os-command-from-path -- probing whether util-linux setsid is on PATH is the point
const hasSetsid = spawnSync('setsid', ['--version'], { stdio: 'ignore' }).status === 0

const FAKE_SSH = `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--" ]; do shift; done
shift 2
exec setsid sh -c "$1"
`

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture(): { sandbox: SshSandbox; remoteDir: string; base: string } {
  const base = mkdtempSync(join(tmpdir(), 'ssh-wrapper-test-'))
  dirs.push(base)
  const sshBin = join(base, 'fake-ssh')
  writeFileSync(sshBin, FAKE_SSH)
  chmodSync(sshBin, 0o755)
  const identityFile = join(base, 'id_test')
  writeFileSync(identityFile, 'not a real key', { mode: 0o600 })
  const remoteDir = join(base, 'remote work')
  mkdirSync(remoteDir)
  const sandbox = new SshSandbox({
    host: 'localhost',
    user: 'agent',
    identityFile,
    remoteWorkDir: remoteDir,
    sshBin,
    timeoutMs: 10_000,
  })
  return { sandbox, remoteDir, base }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(!hasSetsid)('SshSandbox remote wrapper (stand-in ssh, real shell)', () => {
  it('returns the command exit status, stdout and stderr exactly', async () => {
    const { sandbox } = fixture()
    const result = await sandbox.execute("printf 'out 1\\nout 2\\n'; printf 'err\\n' >&2; exit 7")
    expect(result).toEqual({
      stdout: 'out 1\nout 2\n',
      stderr: 'err\n',
      exitCode: 7,
      timedOut: false,
    })
  })

  it('runs in the remote working directory, a path with a space included', async () => {
    const { sandbox, remoteDir } = fixture()
    const result = await sandbox.execute('pwd')
    expect(result.stdout.trim()).toBe(remoteDir)
  })

  it('keeps a quote-laden command intact', async () => {
    const { sandbox } = fixture()
    const result = await sandbox.execute(`echo "a'b" 'c"d' $((1 + 2))`)
    expect(result.stdout).toBe(`a'b c"d 3\n`)
  })

  it('reports a missing remote working directory with its own exit status', async () => {
    const { sandbox, remoteDir } = fixture()
    rmSync(remoteDir, { recursive: true })
    const result = await sandbox.execute('true')
    expect(result.exitCode).toBe(REMOTE_WORKDIR_EXIT_CODE)
    expect(result.stderr).toMatch(/cannot enter the remote working directory/)
  })

  it('kills the remote process when the timeout fires', async () => {
    const { sandbox, base } = fixture()
    const pidFile = join(base, 'pid')
    const result = await sandbox.execute(`echo $$ > '${pidFile}'; exec sleep 60`, {
      timeoutMs: 1_000,
    })
    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBe(124)
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 100 })
  })

  it('kills the remote process when the caller aborts, and streams the lines before it', async () => {
    const { sandbox, base } = fixture()
    const pidFile = join(base, 'pid')
    const lines: string[] = []
    const controller = new AbortController()
    const result = await sandbox.executeStreaming(
      `echo $$ > '${pidFile}'; echo first; echo second; exec sleep 60`,
      {
        timeoutMs: 30_000,
        signal: controller.signal,
        onStdoutLine: (line) => {
          lines.push(line)
          if (line === 'second') controller.abort()
        },
      },
    )
    expect(lines).toEqual(['first', 'second'])
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).not.toBe(0)
    expect(existsSync(pidFile)).toBe(true)
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 100 })
  })

  it('uploads a file into the remote working directory, creating its directory', async () => {
    const { sandbox, remoteDir } = fixture()
    await sandbox.uploadFile('nested/dir/note.txt', 'line 1\nline 2\n')
    expect(readFileSync(join(remoteDir, 'nested/dir/note.txt'), 'utf8')).toBe('line 1\nline 2\n')
    expect(await sandbox.readFile('nested/dir/note.txt')).toBe('line 1\nline 2\n')
  })
})

/**
 * A remote side where a signal to a process group fails with EPERM, as inside an OpenShell 0.1.11
 * sandbox. `sh` resolves to bash, and an exported `kill` function (which every bash below inherits
 * through the environment) refuses `0` and negative ids and passes any other target to the builtin.
 */
const REFUSING_KILL_RC = `kill() {
  local arg
  for arg in "\${@:2}"; do
    case "$arg" in
      0|-[0-9]*) echo "kill: ($arg) - Operation not permitted" >&2; return 1 ;;
    esac
  done
  builtin kill "$@"
}
`

function groupRefusingFixture(): { sandbox: SshSandbox; base: string } {
  const { base } = fixture()
  const bin = join(base, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'sh'), '#!/bin/bash\nexec /bin/bash "$@"\n')
  chmodSync(join(bin, 'sh'), 0o755)
  writeFileSync(join(base, 'refusing-kill.bash'), REFUSING_KILL_RC)
  const sshBin = join(base, 'fake-ssh-refusing')
  writeFileSync(
    sshBin,
    FAKE_SSH.replace(
      'exec setsid sh -c "$1"',
      [
        `export PATH='${bin}':"$PATH"`,
        `exec setsid /bin/bash -c '. "$1"; export -f kill; exec sh -c "$2"' refusing '${join(base, 'refusing-kill.bash')}' "$1"`,
      ].join('\n'),
    ),
  )
  chmodSync(sshBin, 0o755)
  const sandbox = new SshSandbox({
    host: 'localhost',
    user: 'agent',
    identityFile: join(base, 'id_test'),
    remoteWorkDir: join(base, 'remote work'),
    sshBin,
    timeoutMs: 10_000,
  })
  return { sandbox, base }
}

// eslint-disable-next-line sonarjs/no-os-command-from-path -- whether bash is installed decides if the stand-in can run
const hasBash = spawnSync('bash', ['--version'], { stdio: 'ignore' }).status === 0

describe.skipIf(!hasSetsid || !hasBash)(
  'SshSandbox remote wrapper where a group signal is refused',
  () => {
    it('the stand-in refuses a signal to the process group', () => {
      const { base } = groupRefusingFixture()
      const result = spawnSync(
        join(base, 'fake-ssh-refusing'),
        ['-o', 'BatchMode=yes', '--', 'host', `sh -c 'kill -TERM 0'`],
        { encoding: 'utf8' },
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Operation not permitted')
    })

    it('still kills the command and its children when the timeout fires', async () => {
      const { sandbox, base } = groupRefusingFixture()
      const pidFile = join(base, 'pid')
      const result = await sandbox.execute(
        `exec >/dev/null 2>&1; sleep 60 & echo $! > '${pidFile}'; wait`,
        {
          timeoutMs: 1_000,
        },
      )
      expect(result).toMatchObject({ timedOut: true, exitCode: 124 })
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      try {
        await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 100 })
      } finally {
        // A failing run must not leave the sleep behind.
        if (alive(pid)) process.kill(pid, 'SIGKILL')
      }
    }, 15_000)
  },
)
