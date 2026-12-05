import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SandboxBackend } from 'loopzero-agents/sandbox'
import { probeSshTarget } from 'loopzero-agents/sandbox-backends'
import type { CustomTool } from 'loopzero-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../../src/control-plane/errors.js'
import { buildTools } from '../../src/tools/tool-registry.js'
import { checkHostToolsPosture, resolveToolSettings } from '../../src/tools/tool-settings.js'
import type { ToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * LOOPCLAW_SANDBOX_BACKEND=ssh against a real OpenSSH client and server. Runs only with
 * LOOPCLAW_LIVE_SSH=1.
 *
 * By default the server is a throwaway sshd in a Docker container (alpine:3 with openssh-server,
 * published on a loopback port). Its host key, the client key and the known_hosts file are made in
 * a temporary directory; nothing under ~/.ssh is read or written. The test starts the container and
 * removes it.
 *
 * With LOOPCLAW_SANDBOX_SSH_HOST set, the test targets that host instead, reading the rest of
 * LOOPCLAW_SANDBOX_SSH_* (USER, KEY, REMOTE_DIR, optional PORT and KNOWN_HOSTS). Its host key must
 * already be known, and the test writes and removes `loopclaw-live-*` files in the remote directory.
 */
/** A one-page PDF whose only content is `text`, with a correct cross-reference table. */
function minimalPdf(text: string): string {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return body
}

const LIVE = process.env.LOOPCLAW_LIVE_SSH === '1'
const EXTERNAL = (process.env.LOOPCLAW_SANDBOX_SSH_HOST ?? '').trim() !== ''

/** Cold start: the container installs openssh-server before sshd listens. */
const SERVER_START_MS = 180_000

const SSHD_START_SCRIPT = `#!/bin/sh
set -e
apk add --no-cache openssh-server >/dev/null
adduser -D -s /bin/sh agent
# adduser -D locks the account with "!", which sshd refuses even for a key; "*" has no password and is not locked.
sed -i 's/^agent:!/agent:*/' /etc/shadow
mkdir -p /home/agent/.ssh /home/agent/work
cp /fixture/client_key.pub /home/agent/.ssh/authorized_keys
chown -R agent:agent /home/agent
chmod 700 /home/agent/.ssh
chmod 600 /home/agent/.ssh/authorized_keys
cp /fixture/host_key /etc/ssh/ssh_host_ed25519_key
chmod 600 /etc/ssh/ssh_host_ed25519_key
exec /usr/sbin/sshd -D -e -h /etc/ssh/ssh_host_ed25519_key
`

interface SshdTarget {
  /** LOOPCLAW_SANDBOX_SSH_* for this server. */
  readonly env: Record<string, string>
  /** The same variables with a known_hosts file naming another key for the host. */
  readonly wrongHostKeyEnv: Record<string, string>
  remove(): void
}

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, [...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)}): ${result.stderr}`)
  return result.stdout.trim()
}

function keyPair(dir: string, name: string): string {
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'loopclaw-live', '-f', join(dir, name)])
  return readFileSync(join(dir, `${name}.pub`), 'utf8').trim().split(' ').slice(0, 2).join(' ')
}

function knownHostsName(host: string, port: string): string {
  return port === '22' ? host : `[${host}]:${port}`
}

/** A known_hosts file naming a freshly made key for the host: a key the server does not have. */
function wrongKnownHosts(dir: string, host: string, port: string): string {
  const path = join(dir, 'known_hosts_wrong')
  writeFileSync(path, `${knownHostsName(host, port)} ${keyPair(dir, 'impostor_key')}\n`)
  return path
}

async function waitForSshd(env: Record<string, string>): Promise<void> {
  const target = {
    host: env.LOOPCLAW_SANDBOX_SSH_HOST ?? '',
    user: env.LOOPCLAW_SANDBOX_SSH_USER ?? '',
    port: Number(env.LOOPCLAW_SANDBOX_SSH_PORT),
    identityFile: env.LOOPCLAW_SANDBOX_SSH_KEY ?? '',
    remoteWorkDir: env.LOOPCLAW_SANDBOX_SSH_REMOTE_DIR ?? '',
    knownHostsFile: env.LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS ?? '',
  }
  const deadline = Date.now() + SERVER_START_MS - 10_000
  let last = ''
  while (Date.now() < deadline) {
    const probe = probeSshTarget(target, { timeoutMs: 10_000 })
    if (probe.ok) return
    last = probe.reason
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  throw new Error(`the container sshd never accepted the key: ${last}`)
}

async function startContainerSshd(): Promise<SshdTarget> {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-live-sshd-'))
  chmodSync(dir, 0o755)
  keyPair(dir, 'client_key')
  const hostKey = keyPair(dir, 'host_key')
  writeFileSync(join(dir, 'start.sh'), SSHD_START_SCRIPT, { mode: 0o755 })
  const id = run('docker', ['run', '-d', '--rm', '--label', 'loopclaw.live-sshd=1', '-p', '127.0.0.1::22', '-v', `${dir}:/fixture:ro`, 'alpine:3', '/fixture/start.sh'])
  const remove = (): void => {
    spawnSync('docker', ['rm', '-f', id], { stdio: 'ignore' })
    rmSync(dir, { recursive: true, force: true })
  }
  try {
    const port = run('docker', ['port', id, '22']).split('\n')[0]?.split(':').pop() ?? ''
    writeFileSync(join(dir, 'known_hosts'), `${knownHostsName('127.0.0.1', port)} ${hostKey}\n`)
    const env = {
      LOOPCLAW_SANDBOX_SSH_HOST: '127.0.0.1',
      LOOPCLAW_SANDBOX_SSH_PORT: port,
      LOOPCLAW_SANDBOX_SSH_USER: 'agent',
      LOOPCLAW_SANDBOX_SSH_KEY: join(dir, 'client_key'),
      LOOPCLAW_SANDBOX_SSH_REMOTE_DIR: '/home/agent/work',
      LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS: join(dir, 'known_hosts'),
    }
    await waitForSshd(env)
    return { env, wrongHostKeyEnv: { ...env, LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS: wrongKnownHosts(dir, '127.0.0.1', port) }, remove }
  } catch (error) {
    remove()
    throw error
  }
}

function externalSshd(): SshdTarget {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) if (key.startsWith('LOOPCLAW_SANDBOX_SSH_') && value !== undefined) env[key] = value
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-live-ssh-'))
  const wrong = wrongKnownHosts(dir, env.LOOPCLAW_SANDBOX_SSH_HOST ?? '', env.LOOPCLAW_SANDBOX_SSH_PORT ?? '22')
  return { env, wrongHostKeyEnv: { ...env, LOOPCLAW_SANDBOX_SSH_KNOWN_HOSTS: wrong }, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

const BASE_ENV = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'ssh' }

describe.skipIf(!LIVE)(`ssh sandbox backend against a real sshd (${EXTERNAL ? 'external host' : 'throwaway Docker container'})`, () => {
  let server: SshdTarget | undefined
  let workspace: ReturnType<typeof makeHostToolsWorkspace> | undefined
  let settings: ToolSettings | undefined
  let tools: CustomTool[] = []
  const marker = `loopclaw-live-${String(process.pid)}`

  beforeAll(async () => {
    server = EXTERNAL ? externalSshd() : await startContainerSshd()
    workspace = makeHostToolsWorkspace()
    settings = resolveToolSettings({ ...BASE_ENV, ...server.env }, workspace.path)
    tools = buildTools(settings)
  }, SERVER_START_MS)

  afterAll(async () => {
    if (settings !== undefined) await settings.sandbox.execute(`rm -rf ${marker}*`)
    workspace?.remove()
    server?.remove()
  })

  function sandbox(): SandboxBackend {
    if (settings === undefined) throw new Error('the server did not start')
    return settings.sandbox
  }

  function tool(name: string): (args: Record<string, unknown>) => Promise<string> {
    const found = tools.find((t) => t.name === name)
    if (found === undefined) throw new Error(`no ${name} tool`)
    return (args) => Promise.resolve(found.handler(args as never, undefined as never)) as Promise<string>
  }

  /** Polls the remote process table with a second ssh command until `pid` is gone, or 10 s pass. */
  async function remotePidGone(pid: string): Promise<boolean> {
    for (let attempt = 0; attempt < 40; attempt++) {
      const check = await sandbox().execute(`kill -0 ${pid} 2>/dev/null && echo alive || echo gone`)
      if (check.stdout.trim() === 'gone') return true
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    return false
  }

  it('starts, passing the probe and the host-tools posture check, and says where the tools act', () => {
    expect(settings?.offLines.find((line) => line.startsWith('sandbox: ssh backend'))).toMatch(/shell_exec and the file tools act on /)
    expect(() => checkHostToolsPosture(settings!, [])).not.toThrow()
  })

  it('refuses to start when the server presents a host key other than the known one', () => {
    let error: unknown
    try {
      resolveToolSettings({ ...BASE_ENV, ...server!.wrongHostKeyEnv }, workspace!.path)
    } catch (e) {
      error = e
    }
    expect(error).toBeInstanceOf(LoopClawConfigError)
    expect((error as Error).message).toMatch(/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/)
  })

  it('returns the remote exit status, stdout and stderr exactly', async () => {
    const result = await sandbox().execute("printf 'one\\ntwo\\n'; printf 'warn\\n' >&2; exit 42")
    expect(result).toEqual({ stdout: 'one\ntwo\n', stderr: 'warn\n', exitCode: 42, timedOut: false })
  })

  it('runs in the remote working directory', async () => {
    const result = await sandbox().execute('pwd')
    expect(result.stdout.trim()).toBe(server!.env.LOOPCLAW_SANDBOX_SSH_REMOTE_DIR?.replace(/\/+$/, ''))
  })

  it('kills the remote process when the timeout fires', async () => {
    const timed = await sandbox().execute(`echo $$ > ${marker}.timeout.pid; exec sleep 120`, { timeoutMs: 3_000 })
    expect(timed.timedOut).toBe(true)
    expect(timed.exitCode).toBe(124)
    const pid = (await sandbox().execute(`cat ${marker}.timeout.pid`)).stdout.trim()
    expect(pid).toMatch(/^\d+$/)
    expect(await remotePidGone(pid)).toBe(true)
  }, 30_000)

  it('kills the remote process when the caller aborts, even one that ignores TERM', async () => {
    const controller = new AbortController()
    const streaming = sandbox().executeStreaming
    if (streaming === undefined) throw new Error('the ssh backend has no executeStreaming')
    const result = await streaming.call(sandbox(), `trap '' TERM; echo $$ > ${marker}.abort.pid; echo started; sleep 120`, {
      timeoutMs: 60_000,
      signal: controller.signal,
      onStdoutLine: (line) => {
        if (line === 'started') controller.abort()
      },
    })
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).not.toBe(0)
    const pid = (await sandbox().execute(`cat ${marker}.abort.pid`)).stdout.trim()
    expect(pid).toMatch(/^\d+$/)
    expect(await remotePidGone(pid)).toBe(true)
  }, 30_000)

  it('write_file writes a file that a remote shell_exec reads', async () => {
    const written = JSON.parse(await tool('write_file')({ path: `${marker}-tools/from-write-file.txt`, content: 'written by write_file\n' })) as { ok: boolean }
    expect(written.ok).toBe(true)
    const read = await sandbox().execute(`cat ${marker}-tools/from-write-file.txt`)
    expect(read.stdout).toBe('written by write_file\n')
  })

  it('read_file reads a file that a remote shell_exec wrote', async () => {
    expect((await sandbox().execute(`mkdir -p ${marker}-tools && printf 'written by the shell\\n' > ${marker}-tools/from-shell.txt`)).exitCode).toBe(0)
    const read = JSON.parse(await tool('read_file')({ path: `${marker}-tools/from-shell.txt` })) as { ok: boolean; content: string }
    expect(read).toMatchObject({ ok: true })
    expect(read.content).toContain('written by the shell')
  })

  it('edit_file and list_dir act on the same remote directory', async () => {
    await sandbox().execute(`mkdir -p ${marker}-edit && printf 'alpha beta\\n' > ${marker}-edit/e.txt`)
    const edited = JSON.parse(await tool('edit_file')({ path: `${marker}-edit/e.txt`, old_string: 'beta', new_string: 'gamma' })) as { ok: boolean }
    expect(edited.ok).toBe(true)
    expect((await sandbox().execute(`cat ${marker}-edit/e.txt`)).stdout).toBe('alpha gamma\n')
    expect(await tool('list_dir')({ path: `${marker}-edit` })).toContain('e.txt')
  })

  it('read_file refuses a remote symlink that leads outside the directory', async () => {
    await sandbox().execute(`ln -sf /etc/passwd ${marker}-escape`)
    const read = JSON.parse(await tool('read_file')({ path: `${marker}-escape` })) as { ok: boolean }
    expect(read.ok).toBe(false)
  })

  it('offers every file tool on the remote directory and none that acts on the local tool root', () => {
    const names = tools.map((t) => t.name)
    expect(names).not.toContain('screenshot_logbook')
    expect(names).toEqual(
      expect.arrayContaining(['read_file', 'write_file', 'edit_file', 'apply_patch', 'list_dir', 'shell_exec', 'git_diff', 'view_image', 'read_pdf', 'extract_document']),
    )
  })

  it('apply_patch updates, adds, moves and deletes files in the remote directory', async () => {
    await sandbox().execute(`mkdir -p ${marker}-patch && printf 'one\\n' > ${marker}-patch/a.txt && printf 'gone\\n' > ${marker}-patch/d.txt && printf 'move me\\n' > ${marker}-patch/m.txt`)
    const patch = [
      '*** Begin Patch',
      `*** Update File: ${marker}-patch/a.txt`,
      '-one',
      '+two',
      `*** Add File: ${marker}-patch/b.txt`,
      '+added',
      `*** Delete File: ${marker}-patch/d.txt`,
      `*** Update File: ${marker}-patch/m.txt`,
      `*** Move to: ${marker}-patch/moved.txt`,
      '-move me',
      '+moved',
      '*** End Patch',
    ].join('\n')
    const result = JSON.parse(await tool('apply_patch')({ patch })) as { ok: boolean }
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true })
    const listing = await sandbox().execute(`cd ${marker}-patch && for f in *; do printf '%s=' "$f"; cat "$f"; done`)
    expect(listing.stdout).toBe('a.txt=two\nb.txt=added\nmoved.txt=moved\n')
  })

  it('view_image reads a PNG that exists only in the remote directory', async () => {
    // One transparent pixel, written by the remote shell so the local tool root never has it.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    expect((await sandbox().execute(`printf '%s' '${png}' | base64 -d > ${marker}-pixel.png`)).exitCode).toBe(0)
    const seen = await tool('view_image')({ path: `${marker}-pixel.png` })
    expect(JSON.stringify(seen)).toContain('image/png')
    expect(JSON.stringify(seen)).toContain(png.slice(0, 40))
  })

  it('read_pdf extracts the text of a PDF that exists only in the remote directory', async () => {
    const pdf = minimalPdf('remote pdf text')
    expect((await sandbox().execute(`printf '%s' '${Buffer.from(pdf, 'latin1').toString('base64')}' | base64 -d > ${marker}-doc.pdf`)).exitCode).toBe(0)
    const read = await tool('read_pdf')({ path: `${marker}-doc.pdf` })
    expect(JSON.stringify(read)).toContain('remote pdf text')
  })

  it('uploads a file into the remote working directory and reads it back', async () => {
    const name = `${marker}-upload/note.txt`
    await sandbox().uploadFile(name, 'line 1\nline 2\n')
    expect(await sandbox().readFile(name)).toBe('line 1\nline 2\n')
  })
})
