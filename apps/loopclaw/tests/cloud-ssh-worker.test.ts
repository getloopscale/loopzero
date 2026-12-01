import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SshSpawn, SshTarget } from 'loopzero-agents/sandbox-backends'
import type { CustomTool } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readCloudSshTarget } from '../src/routing/cloud-ssh.js'
import { sshMachineProvider } from '../src/routing/cloud-worker.js'
import { cloudWorkerPort } from '../src/tools/coding-worker.js'
import type { ToolSettings } from '../src/tools/tool-settings.js'

/** Runs the remote command `ssh` would carry in a local shell: this machine plays the remote host. */
const localHost: SshSpawn = (_command, args, options) => spawn('sh', ['-c', args.at(-1)!], options)

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), 'cloud-ssh-'))
  roots.push(workspace)
  const repo = join(workspace, 'files')
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' })
  execFileSync('git', ['init', '-q', repo])
  writeFileSync(join(repo, 'a.txt'), 'a')
  g('add', '.')
  g('commit', '-q', '-m', 'init')
  const remote = join(workspace, 'remote-host')
  mkdirSync(remote)
  const key = join(workspace, 'key')
  writeFileSync(key, 'not a real key')
  const target: SshTarget = { host: 'worker.example', user: 'agent', identityFile: key, remoteWorkDir: remote }
  const settings = { workspace, toolRoot: repo, cloudSsh: target } as unknown as ToolSettings
  return { repo, remote, target, settings, g }
}

describe('cloud worker on a remote checkout over ssh (OC-83)', () => {
  it("runs the worker's tools on the remote checkout, lands its commit on a task branch, and removes the checkout", async () => {
    const { remote, settings, g } = fixture()
    const seen: string[] = []
    const port = cloudWorkerPort(
      settings,
      () => [],
      async (tools) => {
        // The stand-in remote tool writes where the ssh tools would: the checkout the target names.
        await tools[0]!.handler({ path: 'b.txt', content: 'b' }, undefined as never)
        return { response: 'done', toolCalls: [], cost: 0, tokens: 0 }
      },
      sshMachineProvider(settings.cloudSsh!, localHost),
      (target) => {
        seen.push(target.remoteWorkDir)
        const write: CustomTool = {
          name: 'write_file',
          description: 'write',
          inputSchema: { type: 'object' },
          handler: (input) => {
            writeFileSync(join(target.remoteWorkDir, String(input.path)), String(input.content))
            return 'ok'
          },
        }
        return [write]
      },
    )
    const result = await port.run('add b', {})
    const branch = /task\/cloud-[0-9a-f]+/.exec(result.response)?.[0] ?? ''
    expect(result.response).toContain('on worker.example')
    expect(seen[0]?.startsWith(`${remote}/loopzero-checkout-cloud-`)).toBe(true)
    expect(g('show', '--stat', branch)).toContain('b.txt')
    expect(readdirSync(remote)).toEqual([])
  })

  it("prepares the remote checkout with the repository's setup script, and keeps its output off the task branch", async () => {
    const { remote, settings, g, repo } = fixture()
    mkdirSync(join(repo, '.loopclaw'))
    writeFileSync(join(repo, '.loopclaw', 'worktree-setup.sh'), 'echo ready > env-ready.txt\n')
    g('add', '.')
    g('commit', '-q', '-m', 'setup script')
    let preparedBeforeWork = false
    const port = cloudWorkerPort(
      settings,
      () => [],
      async (tools) => {
        await tools[0]!.handler({ path: 'b.txt', content: 'b' }, undefined as never)
        return { response: 'done', toolCalls: [], cost: 0, tokens: 0 }
      },
      sshMachineProvider(settings.cloudSsh!, localHost),
      (target) => [
        {
          name: 'write_file',
          description: 'write',
          inputSchema: { type: 'object' },
          handler: (input) => {
            preparedBeforeWork = existsSync(join(target.remoteWorkDir, 'env-ready.txt'))
            writeFileSync(join(target.remoteWorkDir, String(input.path)), String(input.content))
            return 'ok'
          },
        },
      ],
    )
    const result = await port.run('add b', {})
    const branch = /task\/cloud-[0-9a-f]+/.exec(result.response)?.[0] ?? ''
    expect(preparedBeforeWork).toBe(true)
    expect(result.response).toContain('environment .loopclaw/worktree-setup.sh')
    expect(g('show', '--stat', '--format=', branch)).toContain('b.txt')
    expect(g('show', '--stat', '--format=', branch)).not.toContain('env-ready.txt')
    expect(g('rev-parse', `${branch}~1`).trim()).toBe(g('rev-parse', 'HEAD').trim())
    expect(readdirSync(remote)).toEqual([])
  })

  it('removes the remote checkout when the worker fails', async () => {
    const { remote, settings } = fixture()
    const port = cloudWorkerPort(
      settings,
      () => [],
      async () => {
        throw new Error('model refused')
      },
      sshMachineProvider(settings.cloudSsh!, localHost),
      () => [],
    )
    await expect(port.run('anything', {})).rejects.toThrow('model refused')
    expect(readdirSync(remote)).toEqual([])
  })

  it('reads LOOPCLAW_CLOUD_SSH_* and names the cloud variable in a refusal', () => {
    const { target } = fixture()
    expect(readCloudSshTarget({})).toBeUndefined()
    const env = { LOOPCLAW_CLOUD_SSH_HOST: 'h', LOOPCLAW_CLOUD_SSH_USER: 'u', LOOPCLAW_CLOUD_SSH_KEY: target.identityFile, LOOPCLAW_CLOUD_SSH_REMOTE_DIR: '/srv/tasks', LOOPCLAW_CLOUD_SSH_PORT: '2222' }
    expect(readCloudSshTarget(env)).toMatchObject({ host: 'h', user: 'u', port: 2222, remoteWorkDir: '/srv/tasks' })
    let error: unknown
    try {
      readCloudSshTarget({ ...env, LOOPCLAW_CLOUD_SSH_USER: '' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(LoopClawConfigError)
    expect(error).toMatchObject({ variable: 'LOOPCLAW_CLOUD_SSH_USER', message: expect.stringContaining('LOOPCLAW_CLOUD_SSH_USER') })
  })
})
