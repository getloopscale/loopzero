import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterAll, describe, expect, it } from 'vitest'

import { sandboxCommand } from '../../src/sandbox/sandbox-command.js'
import { checkHostToolsPosture, resolveToolSettings } from '../../src/tools/tool-settings.js'
import { makeHostToolsWorkspace } from '../host-tools-workspace.js'

/**
 * LOOPCLAW_SANDBOX_BACKEND=podman against a real rootless Podman. Runs only with
 * LOOPCLAW_LIVE_PODMAN=1, so a machine without Podman skips it instead of failing.
 */
const LIVE = process.env.LOOPCLAW_LIVE_PODMAN === '1'
// A cold start may pull the image first.
const COLD_START_MS = 180_000

const env = { LOOPCLAW_HOST_TOOLS: 'on', LOOPCLAW_SANDBOX_BACKEND: 'podman' }

async function sandbox(args: string[]): Promise<{ code: number; out: string }> {
  let out = ''
  const stdout = new PassThrough().on('data', (c: Buffer) => (out += c.toString()))
  const code = await sandboxCommand(args, { env, stdin: new PassThrough(), stdout, stderr: new PassThrough(), isTTY: false })
  return { code, out }
}

describe.skipIf(!LIVE)('podman sandbox backend against a real rootless Podman', () => {
  // Built only when the file runs: a skipped describe still evaluates its body.
  const workspace = LIVE ? makeHostToolsWorkspace() : undefined
  afterAll(async () => {
    await sandbox(['recreate', '--all', '--force'])
    workspace?.remove()
  })
  const workspacePath = (): string => {
    if (workspace === undefined) throw new Error('LOOPCLAW_LIVE_PODMAN=1 is not set')
    return workspace.path
  }

  it(
    'runs shell_exec in the container and writes the tool root as the host user',
    async () => {
      const settings = resolveToolSettings(env, workspacePath())
      checkHostToolsPosture(settings, [])
      const os = await settings.sandbox.execute('cat /etc/os-release')
      expect(os.stdout).toMatch(/Alpine/)
      const write = await settings.sandbox.execute('echo from-podman > /workspace/out.txt')
      expect(write.exitCode).toBe(0)
      const written = join(settings.toolRoot, 'out.txt')
      expect(readFileSync(written, 'utf8')).toBe('from-podman\n')
      expect(statSync(written).uid).toBe(process.getuid?.())
    },
    COLD_START_MS,
  )

  it(
    'keeps the root filesystem read-only and the network off',
    async () => {
      const settings = resolveToolSettings(env, workspacePath())
      const root = await settings.sandbox.execute('touch /etc/x')
      expect(root.exitCode).not.toBe(0)
      const net = await settings.sandbox.execute('wget -q -T 3 -O /dev/null http://example.com')
      expect(net.exitCode).not.toBe(0)
    },
    COLD_START_MS,
  )

  it(
    'refuses a write to the tool root under read-only',
    async () => {
      const settings = resolveToolSettings({ ...env, LOOPCLAW_SANDBOX: 'read-only' }, workspacePath())
      const write = await settings.sandbox.execute('echo hi > /workspace/f.txt')
      expect(write.exitCode).not.toBe(0)
      expect(write.stderr).toMatch(/Read-only file system/)
    },
    COLD_START_MS,
  )

  it(
    'lists the kept container of a session and recreate removes it',
    async () => {
      const settings = resolveToolSettings(env, workspacePath())
      expect((await settings.sandbox.execute('true')).exitCode).toBe(0)
      const listed = await sandbox(['list'])
      expect(listed.out).toMatch(/Backend: podman {2}Session: main/)
      expect((await sandbox(['recreate', '--all', '--force'])).code).toBe(0)
      expect((await sandbox(['list'])).out).toContain('Total: 0 (0 running)')
    },
    COLD_START_MS,
  )
})
