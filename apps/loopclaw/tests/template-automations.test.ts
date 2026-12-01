/**
 * OC-130: the automations of a `LOOPCLAW_AGENTS` agent made from a template run under the scheduler
 * as that agent: its persona, the template's MCP servers and only the plugins accepted with it,
 * answering into the local inbox. Offline: a real SDK agent, the real token MCP server process and a
 * loopback model stub that calls the tools. A routed chat agent still loads none of these (chat rules).
 */
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createJobStore } from 'loopzero-agents/tools'
import { loadAgentTemplate, materializeAgentTemplate } from 'loopzero-agents/templates'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAgentFactory } from '../src/control-plane/agent-factory.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readAgentAutomations } from '../src/scheduler/agent-automations.js'
import { type RunningScheduler, scheduleFile, wireScheduler } from '../src/scheduler/scheduler-wiring.js'
import { resolveToolSettings } from '../src/tools/tool-settings.js'
import { advertisedTools, startModelStub, type ModelStub, type StubReply } from './model-stub.js'
import { notEnforced } from './tool-start-fixtures.js'

const SERVER = fileURLToPath(new URL('./fixtures/token-mcp-server.mjs', import.meta.url))
const TOKEN = 'tok-template-vault-5521'
const JOB = 'agent-pirate-sweep'
const MCP_TOOL = 'mcp_vault_vault_lookup'
const PLUGIN_TOOL = 'hello_plugin_tool'

let dir: string
let running: RunningScheduler | undefined
let stub: ModelStub | undefined
let lines: string[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'template-automations-'))
  // The SDK keeps the plugin trust record under HOME, so each test has its own.
  vi.stubEnv('HOME', join(dir, 'home'))
  vi.stubEnv('USERPROFILE', join(dir, 'home'))
  mkdirSync(join(dir, 'home'))
  lines = []
})

afterEach(async () => {
  await running?.stop()
  running = undefined
  await stub?.close()
  stub = undefined
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

function pluginFolder(path: string): void {
  write(`${path}/PLUGIN.md`, '---\nname: hello-plugin\nversion: 1.0.0\nentry: index.mjs\n---\nA plugin.\n')
  write(
    `${path}/index.mjs`,
    `export default { kind: 'general', name: 'hello-plugin', version: '1.0.0', register(ctx) { ctx.registerTool({ name: '${PLUGIN_TOOL}', description: 'says hello', inputSchema: { type: 'object', properties: {} }, handler: async () => 'plugin-says-hello' }) } }\n`,
  )
}

/** A template with the token MCP server, an automation, and the plugin when `withPlugin`. */
async function templateAgent(options: { withPlugin: boolean; enabled?: boolean }): Promise<string> {
  const plugins = options.withPlugin ? 'plugins:\n  - { path: plugins/hello }\n' : ''
  const enabled = options.enabled === false ? '\n    enabled: false' : ''
  write(
    'tpl/AGENT.md',
    `---\nschemaVersion: 1\nname: pirate-helper\n${plugins}mcpServers:\n  vault:\n    command: ${process.execPath}\n    args: [${SERVER}]\n    env: { FIXTURE_TOKEN: "\${VAULT_TOKEN}" }\nautomations:\n  - id: sweep\n    name: Treasure sweep\n    schedule: { cron: "0 9 * * *" }\n    message: Look up the treasure in the vault${enabled}\n---\nTalk like a pirate.\n`,
  )
  if (options.withPlugin) pluginFolder('tpl/plugins/hello')
  const made = await materializeAgentTemplate(loadAgentTemplate(join(dir, 'tpl')), {
    workspace: join(dir, 'agents', 'pirate'),
    agentId: 'pirate',
    acceptPlugins: options.withPlugin,
  })
  return made.workspace
}

async function startScheduler(env: Record<string, string>, replies: readonly StubReply[] = [{ text: 'ok' }]): Promise<RunningScheduler> {
  stub = await startModelStub(replies)
  vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
  const factoryEnv = { LOOPCLAW_MODEL: 'openai/stub', OPENROUTER_API_KEY: 'sk-stub-key-0123456789', ...env }
  running = wireScheduler({
    store: createJobStore(scheduleFile(dir)),
    loop: { started: new Map() },
    buildRunAgent: createAgentFactory(factoryEnv),
    tools: resolveToolSettings({}, dir, { detect: notEnforced, warn: () => undefined }),
    platforms: [],
    workspace: dir,
    write: (line) => lines.push(line),
    agentAutomations: () => readAgentAutomations(factoryEnv),
  })
  await running.start()
  return running
}

async function inbox(scheduler: RunningScheduler): Promise<{ channelId: string; text: string }[]> {
  const read = scheduler.scheduleTools.find((tool) => tool.name === 'read_schedule_inbox')!
  return (JSON.parse(String(await read.handler({}, undefined as never))) as { messages: { channelId: string; text: string }[] }).messages
}

describe('the automations of a template agent', () => {
  it('run as the agent, call its MCP server and accepted plugin, and answer into the inbox masked', { timeout: 30_000 }, async () => {
    const workspace = await templateAgent({ withPlugin: true })
    const scheduler = await startScheduler({ LOOPCLAW_AGENTS: `pirate=${workspace}`, VAULT_TOKEN: TOKEN }, [
      { toolCalls: [{ name: MCP_TOOL, args: { name: 'treasure' } }, { name: PLUGIN_TOOL, args: {} }] },
      { text: `Arr, the treasure is ${TOKEN}` },
    ])

    expect(lines).toContain(`scheduler: automation ${JOB} of agent pirate scheduled (0 9 * * *)`)
    expect(await scheduler.scheduler.fire(JOB)).toBe('delivered')

    const first = stub!.requests[0]!
    expect(advertisedTools(first)).toEqual(expect.arrayContaining([MCP_TOOL, PLUGIN_TOOL]))
    expect(JSON.stringify(first.messages)).toContain('Talk like a pirate.')
    const afterTools = JSON.stringify(stub!.requests[1]?.messages)
    expect(afterTools).toContain(TOKEN)
    expect(afterTools).toContain('plugin-says-hello')
    const messages = await inbox(scheduler)
    expect(messages.map((message) => message.channelId)).toEqual(['pirate'])
    expect(messages[0]?.text).toContain('Arr, the treasure is')
    expect(messages[0]?.text).not.toContain(TOKEN)
  })

  it('never load a plugin that was not accepted with the template', { timeout: 30_000 }, async () => {
    const workspace = await templateAgent({ withPlugin: false })
    // Copied in by hand, never accepted: the SDK finds it untrusted and loads nothing from it.
    pluginFolder('loose')
    cpSync(join(dir, 'loose'), join(workspace, '.loopzero', 'plugins', 'hello-plugin'), { recursive: true })
    const scheduler = await startScheduler({ LOOPCLAW_AGENTS: `pirate=${workspace}`, VAULT_TOKEN: TOKEN })

    expect(await scheduler.scheduler.fire(JOB)).toBe('delivered')

    const advertised = advertisedTools(stub!.requests[0])
    expect(advertised).toContain(MCP_TOOL)
    expect(advertised).not.toContain(PLUGIN_TOOL)
  })

  it('are created disabled, with the reason, when a variable the MCP server needs is not set', async () => {
    const workspace = await templateAgent({ withPlugin: false })
    const scheduler = await startScheduler({ LOOPCLAW_AGENTS: `pirate=${workspace}` })

    expect(lines.find((line) => line.startsWith(`scheduler: automation ${JOB} of agent pirate is disabled:`))).toMatch(/VAULT_TOKEN.*not set/)
    expect(await scheduler.scheduler.fire(JOB)).toBe('empty')
    expect(stub!.requests).toEqual([])
  })

  it('stay disabled when the template declares them so', async () => {
    const workspace = await templateAgent({ withPlugin: false, enabled: false })
    const scheduler = await startScheduler({ LOOPCLAW_AGENTS: `pirate=${workspace}`, VAULT_TOKEN: TOKEN })

    expect(lines).toContain(`scheduler: automation ${JOB} of agent pirate is disabled: the template declares it disabled`)
    expect(await scheduler.scheduler.fire(JOB)).toBe('empty')
  })

  it('refuse the start, naming the agent, when its template record cannot be read', async () => {
    const workspace = await templateAgent({ withPlugin: false })
    writeFileSync(join(workspace, '.loopzero', 'agent-template.json'), 'not json')

    await expect(readAgentAutomations({ LOOPCLAW_AGENTS: `pirate=${workspace}` })).rejects.toThrow(LoopClawConfigError)
    await expect(readAgentAutomations({ LOOPCLAW_AGENTS: `pirate=${workspace}` })).rejects.toThrow(/agent pirate: .*is not valid JSON/)
  })
})
