import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { probeSshTarget } from 'loopzero-agents/sandbox-backends'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import type { AgentToolOptions } from '../../src/tools/tool-registry.js'
import { controlAgentToolOptions } from '../../src/tools/tool-registry.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * OC-83 against a real model: a `/control` agent delegates a coding task to the `cloud` worker,
 * whose checkout is made on a remote host over ssh (`LOOPCLAW_CLOUD_SSH_*`). The host is a
 * throwaway Docker container (alpine:3 with openssh-server and git, on a loopback port, keys made in
 * a temporary directory; nothing under ~/.ssh is read or written). The worker's tools write the file
 * there; the commit comes back onto a `task/cloud-*` branch of the local repository, the local
 * working tree is untouched, and the checkout is gone from the host. Runs only with LOOPCLAW_LIVE=1
 * and a reachable Docker daemon.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const dockerUp = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
const SERVER_START_MS = 240_000

const SSHD_START_SCRIPT = `#!/bin/sh
set -e
apk add --no-cache openssh-server git >/dev/null
adduser -D -s /bin/sh agent
sed -i 's/^agent:!/agent:*/' /etc/shadow
mkdir -p /home/agent/.ssh /home/agent/tasks
cp /fixture/client_key.pub /home/agent/.ssh/authorized_keys
chown -R agent:agent /home/agent
chmod 700 /home/agent/.ssh
chmod 600 /home/agent/.ssh/authorized_keys
cp /fixture/host_key /etc/ssh/ssh_host_ed25519_key
chmod 600 /etc/ssh/ssh_host_ed25519_key
exec /usr/sbin/sshd -D -e -h /etc/ssh/ssh_host_ed25519_key
`

function run(command: string, args: readonly string[]): string {
  const result = spawnSync(command, [...args], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${String(result.status)}): ${result.stderr}`)
  return result.stdout.trim()
}

function keyPair(dir: string, name: string): string {
  run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'loopclaw-live', '-f', join(dir, name)])
  return readFileSync(join(dir, `${name}.pub`), 'utf8').trim().split(' ').slice(0, 2).join(' ')
}

describe.skipIf(!LIVE || !dockerUp)('cloud worker on a remote host over ssh against a real model', () => {
  let container = ''
  let fixture = ''
  let env: Record<string, string> = {}
  const workspace = makeHostToolsWorkspace()

  beforeAll(async () => {
    fixture = mkdtempSync(join(tmpdir(), 'loopclaw-live-cloud-sshd-'))
    chmodSync(fixture, 0o755)
    keyPair(fixture, 'client_key')
    const hostKey = keyPair(fixture, 'host_key')
    writeFileSync(join(fixture, 'start.sh'), SSHD_START_SCRIPT, { mode: 0o755 })
    container = run('docker', ['run', '-d', '--rm', '--label', 'loopclaw.live-sshd=1', '-p', '127.0.0.1::22', '-v', `${fixture}:/fixture:ro`, 'alpine:3', '/fixture/start.sh'])
    const port = run('docker', ['port', container, '22']).split('\n')[0]?.split(':').pop() ?? ''
    writeFileSync(join(fixture, 'known_hosts'), `[127.0.0.1]:${port} ${hostKey}\n`)
    env = {
      LOOPCLAW_CLOUD_SSH_HOST: '127.0.0.1',
      LOOPCLAW_CLOUD_SSH_PORT: port,
      LOOPCLAW_CLOUD_SSH_USER: 'agent',
      LOOPCLAW_CLOUD_SSH_KEY: join(fixture, 'client_key'),
      LOOPCLAW_CLOUD_SSH_REMOTE_DIR: '/home/agent/tasks',
      LOOPCLAW_CLOUD_SSH_KNOWN_HOSTS: join(fixture, 'known_hosts'),
    }
    const target = { host: '127.0.0.1', port: Number(port), user: 'agent', identityFile: env.LOOPCLAW_CLOUD_SSH_KEY!, remoteWorkDir: '/home/agent/tasks', knownHostsFile: env.LOOPCLAW_CLOUD_SSH_KNOWN_HOSTS! }
    const deadline = Date.now() + SERVER_START_MS - 20_000
    // sshd starts only after apk installed git and openssh, so the probe also proves git is there.
    while (!probeSshTarget(target, { timeoutMs: 10_000 }).ok) {
      if (Date.now() > deadline) throw new Error('the container sshd never accepted the key')
      await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
  }, SERVER_START_MS)

  afterAll(() => {
    if (container !== '') spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
    if (fixture !== '') rmSync(fixture, { recursive: true, force: true })
    workspace.remove()
  })

  it('a real model delegates a coding task to the cloud worker, whose commit comes back from the remote checkout', { timeout: 300_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    const repo = join(workspace.path, 'files')
    // The workspace is made once for the file and `test:live` retries a failed test, so a retry finds
    // the repository the failed attempt left: start from none. Without this the retry failed on
    // `mkdir` with EEXIST and hid what failed the first attempt (live-model run 48922498059).
    rmSync(repo, { recursive: true, force: true })
    mkdirSync(repo, { mode: 0o700 })
    // The same for the remote side, whose emptiness the test checks at the end.
    run('docker', ['exec', container, 'find', '/home/agent/tasks', '-mindepth', '1', '-delete'])
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(repo, 'README.md'), 'project\n')
    // The environment recipe the remote checkout must run before the worker starts (OC-123 on the host).
    mkdirSync(join(repo, '.loopclaw'))
    writeFileSync(join(repo, '.loopclaw', 'worktree-setup.sh'), 'uname -n > environment-host.txt\n')
    git('add', '.')
    git('commit', '-q', '-m', 'init')
    const phrase = `amber falcon ${String(Date.now() % 100000)}`
    const settings = resolveToolSettings({ LOOPCLAW_HOST_TOOLS: 'on', ...env }, workspace.path)
    const build = (toolOptions: AgentToolOptions) => createLoopClawAgent(loopClawAgentOptions({ model, apiKey, toolOptions }))
    const agent = await build(controlAgentToolOptions(settings, build))
    try {
      const turn = await agent.send(
        `Call the delegate tool once with agent "cloud" and this task: "Create a file named greeting.txt at the root of the repository whose whole content is the line: ${phrase}". ` +
          'Then reply with the branch name the tool result mentions.',
      )
      const delegated: string[] = []
      for await (const event of turn.stream()) {
        if (event.type === 'tool_call' && 'status' in event && event.status !== 'running' && 'name' in event && event.name === 'delegate') {
          delegated.push(JSON.stringify('result' in event ? event.result : event))
        }
      }
      const outcome = await turn.wait()
      expect(outcome.status, JSON.stringify(outcome)).toBe('finished')
      const branches = git('branch', '--list', 'task/cloud-*').trim()
      expect(branches, `${String(outcome.result)}\n${delegated.join('\n')}`).toMatch(/task\/cloud-[0-9a-f]+/)
      const branch = branches.replace('*', '').trim().split('\n')[0]!.trim()
      expect(git('show', `${branch}:greeting.txt`).trim()).toBe(phrase)
      // The recipe ran on the host before the worker, and its output stayed there, off the branch.
      expect(delegated.join('\n')).toContain('environment .loopclaw/worktree-setup.sh')
      expect(git('ls-tree', '-r', '--name-only', branch)).not.toContain('environment-host.txt')
      expect(git('rev-parse', `${branch}~1`).trim()).toBe(git('rev-parse', 'HEAD').trim())
      // The task's file is only on its branch: the local working tree is the repository as it was.
      expect(git('status', '--porcelain').trim()).toBe('')
      expect(run('docker', ['exec', container, 'ls', '-A', '/home/agent/tasks'])).toBe('')
    } finally {
      await agent[Symbol.asyncDispose]()
    }
  })
})
