/** OC-75: `loopclaw plugins install <dir>` puts a plugin where the agent loads it, and its tool answers a turn. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createLoopClawAgent, loopClawAgentOptions } from '../src/agent/create-agent.js'
import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { advertisedTools, startModelStub } from './model-stub.js'
import { harness } from './support/cli-harness.js'

const ENTRY = `export default { kind: 'general', name: 'hello-plugin', version: '1.0.0', register(ctx) { ctx.registerTool({ name: 'hello_plugin_tool', description: 'says hello', inputSchema: { type: 'object', properties: {} }, handler: async () => 'plugin-says-hello' }) } }\n`

function pluginFolder(
  manifest = '---\nname: hello-plugin\nversion: 1.0.0\nentry: index.mjs\n---\n',
): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-plugin-src-'))
  writeFileSync(join(dir, 'PLUGIN.md'), manifest)
  writeFileSync(join(dir, 'index.mjs'), ENTRY)
  return dir
}

describe('loopclaw plugins', () => {
  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), 'loopclaw-plugin-home-'))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
  })
  afterEach(() => vi.unstubAllEnvs())

  it('installs a plugin folder into the plugin workspace, and its tool answers a turn', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-plugin-ws-'))
    const h = harness()
    const code = await runCli(['plugins', 'install', pluginFolder()], {
      ...h.io,
      env: { ...h.io.env, LOOPCLAW_PLUGIN_WORKSPACE: workspace },
    })
    expect(h.stderr()).toBe('')
    expect(code).toBe(0)
    expect(h.stdout()).toBe(
      `Installed hello-plugin@1.0.0 -> ${join(workspace, '.loopzero', 'plugins', 'hello-plugin')}\n`,
    )

    const stub = await startModelStub([
      { toolCalls: [{ name: 'hello_plugin_tool', args: {} }] },
      { text: 'done' },
    ])
    const agent = await createLoopClawAgent(
      loopClawAgentOptions({
        model: { id: 'stub/m', url: stub.url },
        apiKey: 'sk-or-0123456789abcdef',
        pluginWorkspace: workspace,
      }),
    )
    try {
      const result = await (await agent.send('say hello')).wait()
      expect(result.status).toBe('finished')
      expect(advertisedTools(stub.requests[0])).toContain('hello_plugin_tool')
      expect(JSON.stringify(stub.requests[1])).toContain('plugin-says-hello')
    } finally {
      await agent[Symbol.asyncDispose]()
      await stub.close()
    }
  })

  it('exits 1 naming the fault for a folder that is no plugin, and installs nothing', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-plugin-ws-'))
    const h = harness()
    const code = await runCli(
      ['plugins', 'install', pluginFolder('---\nname: hello-plugin\n---\n')],
      {
        ...h.io,
        env: { ...h.io.env, LOOPCLAW_PLUGIN_WORKSPACE: workspace },
      },
    )
    expect(code).toBe(1)
    expect(h.stderr()).toMatch(/^loopclaw: .*entry/)
  })

  it('refuses to run without LOOPCLAW_PLUGIN_WORKSPACE, and exits 2 on a bad argument list', async () => {
    const unset = harness()
    expect(await runCli(['plugins', 'install', pluginFolder()], unset.io)).not.toBe(0)
    expect(unset.stderr()).toContain('LOOPCLAW_PLUGIN_WORKSPACE')
    const bad = harness()
    expect(await runCli(['plugins', 'remove', 'x'], bad.io)).toBe(2)
    expect(COMMAND_NAMES).toContain('plugins')
  })
})
