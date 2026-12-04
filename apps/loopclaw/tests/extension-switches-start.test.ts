/**
 * The runtime switch for skills, plugins and MCP servers (OC-153), through `startLoopClaw`: the admin
 * RPC switches one off while the app runs, the next real `/control` turn (built by the app's own
 * `createAgentFactory` and the SDK, answered by a loopback model) is no longer offered it, switching
 * it back on offers it again, and a switch kept in the state directory holds across a restart, as
 * OpenClaw keeps `skills.entries.<key>.enabled`, `plugins.entries.<id>.enabled` and
 * `mcp.servers.<name>.enabled` in its config file.
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import { createLoopClawAgent } from '../src/agent/create-agent.js'
import { startLoopClaw } from '../src/composition.js'
import { ADMIN_RPC_PATH } from '../src/control-plane/admin-rpc-route.js'
import { createAgentFactory } from '../src/control-plane/agent-factory.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { installPlugin } from '../src/plugins/install.js'
import { startModelStub, type ModelStub, type StubRequest } from './session-model-stub.js'

const CONTROL_TOKEN = 'extension-switch-control-token-0123456789'
const STUB_KEY = ['sk', 'stub', 'extension', 'switch'].join('-')
const SERVER = fileURLToPath(new URL('./fixtures/token-mcp-server.mjs', import.meta.url))
const SKILL = 'canary-switch-skill'
const PLUGIN = 'hello-plugin'
const PLUGIN_TOOL = 'hello_plugin_tool'
const MCP_TOOL = 'mcp_vault_vault_lookup'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A state directory, a workspace with one skill, a plugin workspace with one installed plugin, and an MCP server file. */
interface World {
  readonly state: string
  readonly workspace: string
  readonly env: Record<string, string>
}

async function makeWorld(): Promise<World> {
  const root = tempDir('loopclaw-switch-')
  const state = join(root, 'state')
  const workspace = join(root, 'workspace')
  const plugins = join(root, 'plugins')
  for (const dir of [state, workspace, plugins]) mkdirSync(dir)
  mkdirSync(join(workspace, 'skills', SKILL), { recursive: true })
  writeFileSync(join(workspace, 'skills', SKILL, 'SKILL.md'), `---\nname: ${SKILL}\ndescription: Answer with the canary word.\n---\nReply with CANARY.\n`)
  // The SDK trusts a plugin folder through a record under HOME; the state directory stands in for it.
  vi.stubEnv('HOME', state)
  vi.stubEnv('USERPROFILE', state)
  const source = join(root, 'plugin-source')
  mkdirSync(source)
  writeFileSync(join(source, 'PLUGIN.md'), `---\nname: ${PLUGIN}\nversion: 1.0.0\nentry: index.mjs\n---\nA plugin.\n`)
  writeFileSync(
    join(source, 'index.mjs'),
    `export default { kind: 'general', name: '${PLUGIN}', version: '1.0.0', register(ctx) { ctx.registerTool({ name: '${PLUGIN_TOOL}', description: 'says hello', inputSchema: { type: 'object', properties: {} }, handler: async () => 'hello' }) } }\n`,
  )
  await installPlugin({ source, workspace: plugins })
  const external = join(root, 'external-tools.json')
  writeFileSync(external, JSON.stringify({ mcpServers: { vault: { command: process.execPath, args: [SERVER] } } }))
  return {
    state,
    workspace,
    env: {
      LOOPCLAW_MODEL: 'openrouter/stub',
      OPENROUTER_API_KEY: STUB_KEY,
      LOOPCLAW_PORT: '0',
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_ADMIN_RPC: 'on',
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_CONFIG: join(root, 'loopclaw.env'),
      LOOPCLAW_PLUGIN_WORKSPACE: plugins,
      LOOPCLAW_EXTERNAL_TOOLS: external,
      HOME: state,
    },
  }
}

interface Instance {
  readonly base: string
  readonly stub: ModelStub
  close(): Promise<void>
}

/**
 * The app with its own agent factory: every `/control` turn's agent is built by `createAgentFactory`
 * over the start's environment, as `main.ts` builds it, and created by the SDK; only the model is the
 * loopback stub.
 */
async function startInstance(world: World): Promise<Instance> {
  const stub = await startModelStub({ reply: () => 'done' })
  cleanups.push(() => stub.close())
  let handle: ControlPlaneHandle | undefined
  const app = await startLoopClaw({
    cwd: world.workspace,
    env: world.env,
    agentFactory: createAgentFactory(world.env, (options) => createLoopClawAgent({ ...options, model: { id: 'openai/stub', url: stub.url } })),
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [],
    stdout: () => undefined,
    stderr: () => undefined,
    listen: async (options) => {
      handle = await listenControlPlane(options)
      return handle
    },
  })
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await app.close()
  }
  cleanups.push(close)
  if (handle === undefined) throw new Error('the control plane did not listen')
  return { base: `http://127.0.0.1:${String(handle.address().port)}`, stub, close }
}

async function rpc<T>(instance: Instance, method: string, params?: unknown): Promise<{ status: number; payload: T }> {
  const response = await fetch(`${instance.base}${ADMIN_RPC_PATH}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${CONTROL_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(params === undefined ? { method } : { method, params }),
  })
  const body = (await response.json()) as { payload: T }
  return { status: response.status, payload: body.payload }
}

/** One `/control` turn to its `done` frame; answers the model request the turn sent. */
async function controlTurn(instance: Instance): Promise<StubRequest> {
  const before = instance.stub.requests.length
  const socket = new WebSocket(`${instance.base.replace(/^http/, 'ws')}/control`, { headers: { authorization: `Bearer ${CONTROL_TOKEN}` } })
  try {
    const done = new Promise<void>((resolve, reject) => {
      socket.on('message', (data) => {
        const frame = JSON.parse(String(data)) as { type?: string }
        if (frame.type === 'done') resolve()
        if (frame.type === 'error') reject(new Error(`the control turn failed: ${String(data)}`))
      })
    })
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    socket.send(JSON.stringify({ type: 'chat', message: 'what can you do?' }))
    await done
  } finally {
    socket.close()
  }
  const request = instance.stub.requests[before]
  if (request === undefined) throw new Error('the turn sent no model request')
  return request
}

/** The tool names a model request offered. */
function offeredTools(request: StubRequest): string[] {
  const tools = (request.body.tools ?? []) as { function?: { name?: string } }[]
  return tools.map((tool) => tool.function?.name ?? '')
}

/** The system prompt a model request carried, where the SDK lists the skills it offers. */
function systemText(request: StubRequest): string {
  return request.body.messages
    .filter((message) => message.role === 'system')
    .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
    .join('\n')
}

describe('the runtime switch for skills, plugins and MCP servers, through startLoopClaw', () => {
  it('offers the skill, the plugin tool and the MCP tool on a turn while all three are on', { timeout: 90_000 }, async () => {
    const instance = await startInstance(await makeWorld())
    const listed = await rpc<{ skills: { name: string; enabled?: boolean }[]; plugins: { name: string; enabled?: boolean }[]; mcpServers: { name: string; enabled?: boolean }[] }>(instance, 'extensions.list')
    expect(listed.payload.skills.find((skill) => skill.name === SKILL)?.enabled).toBe(true)
    expect(listed.payload.plugins).toEqual([expect.objectContaining({ name: PLUGIN, enabled: true })])
    expect(listed.payload.mcpServers).toEqual([expect.objectContaining({ name: 'vault', enabled: true })])
    const request = await controlTurn(instance)
    expect(systemText(request)).toContain(SKILL)
    expect(offeredTools(request)).toEqual(expect.arrayContaining([PLUGIN_TOOL, MCP_TOOL]))
  })

  it('leaves a switched-off skill out of the next turn and offers it again once switched on', { timeout: 90_000 }, async () => {
    const instance = await startInstance(await makeWorld())
    expect((await rpc(instance, 'skills.update', { skillKey: SKILL, enabled: false })).status).toBe(200)
    expect(systemText(await controlTurn(instance))).not.toContain(SKILL)
    expect((await rpc(instance, 'skills.update', { skillKey: SKILL, enabled: true })).status).toBe(200)
    expect(systemText(await controlTurn(instance))).toContain(SKILL)
  })

  it('stops offering a switched-off MCP server’s tool on the next turn and offers it again once switched on', { timeout: 90_000 }, async () => {
    const instance = await startInstance(await makeWorld())
    expect((await rpc(instance, 'mcp.servers.setEnabled', { server: 'vault', enabled: false })).status).toBe(200)
    expect(offeredTools(await controlTurn(instance))).not.toContain(MCP_TOOL)
    expect((await rpc(instance, 'mcp.servers.setEnabled', { server: 'vault', enabled: true })).status).toBe(200)
    expect(offeredTools(await controlTurn(instance))).toContain(MCP_TOOL)
  })

  it('does not load a switched-off plugin on the next turn and loads it again once switched on', { timeout: 90_000 }, async () => {
    const instance = await startInstance(await makeWorld())
    expect((await rpc(instance, 'plugins.setEnabled', { pluginId: PLUGIN, enabled: false })).status).toBe(200)
    const off = offeredTools(await controlTurn(instance))
    expect(off).not.toContain(PLUGIN_TOOL)
    // Only the plugin left: the MCP server and the app's own tools are still offered.
    expect(off).toContain(MCP_TOOL)
    expect((await rpc(instance, 'plugins.setEnabled', { pluginId: PLUGIN, enabled: true })).status).toBe(200)
    expect(offeredTools(await controlTurn(instance))).toContain(PLUGIN_TOOL)
  })

  it('keeps the switches in the state directory, so they hold across a restart', { timeout: 120_000 }, async () => {
    const world = await makeWorld()
    const first = await startInstance(world)
    await rpc(first, 'skills.update', { skillKey: SKILL, enabled: false })
    await rpc(first, 'plugins.setEnabled', { pluginId: PLUGIN, enabled: false })
    await rpc(first, 'mcp.servers.setEnabled', { server: 'vault', enabled: false })
    await first.close()
    expect(JSON.parse(readFileSync(join(world.state, 'extension-switches.json'), 'utf8'))).toEqual({
      version: 1,
      disabled: { skills: [SKILL], plugins: [PLUGIN], mcpServers: ['vault'] },
    })

    const second = await startInstance(world)
    const listed = await rpc<{ skills: { name: string; enabled?: boolean }[] }>(second, 'extensions.list')
    expect(listed.payload.skills.find((skill) => skill.name === SKILL)?.enabled).toBe(false)
    const request = await controlTurn(second)
    expect(systemText(request)).not.toContain(SKILL)
    expect(offeredTools(request)).not.toContain(PLUGIN_TOOL)
    expect(offeredTools(request)).not.toContain(MCP_TOOL)
  })

  it('answers NOT_FOUND for a name the instance does not have and keeps no switch for it', { timeout: 60_000 }, async () => {
    const world = await makeWorld()
    const instance = await startInstance(world)
    expect((await rpc(instance, 'mcp.servers.setEnabled', { server: 'no-such-server', enabled: false })).status).toBe(404)
    expect(() => readFileSync(join(world.state, 'extension-switches.json'))).toThrow(/ENOENT/)
  })

  it('refuses the start when the switches file cannot be read as one, naming the file', { timeout: 60_000 }, async () => {
    const world = await makeWorld()
    writeFileSync(join(world.state, 'extension-switches.json'), '{"version":1,"disabled":{"skills":"all"}}')
    await expect(startInstance(world)).rejects.toThrow(/extension-switches\.json: disabled\.skills must be an array/)
  })
})
