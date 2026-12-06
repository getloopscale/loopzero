/**
 * OC-130: with `LOOPCLAW_TEMPLATE_OWNER_CHAT=on`, the owner's direct chat with an agent made from a
 * template holds the template's MCP servers and accepted plugins, as its automations do. Every other
 * chat with that agent (a guest's direct message, a group, even the owner's) holds none of them, and
 * with the setting unset no chat does. Offline: a real SDK agent, the real token MCP server process
 * and a loopback model stub that records which tools each request advertised.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { MessageEvent } from 'loopzero-gateway'
import { loadAgentTemplate, materializeAgentTemplate } from 'loopzero-agents/templates'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import { readTemplateOwnerChat } from '../src/sessions/template-owner-chat.js'
import { messageEvent } from './fakes.js'
import { advertisedTools, startModelStub, type ModelStub } from './model-stub.js'

const SERVER = fileURLToPath(new URL('./fixtures/token-mcp-server.mjs', import.meta.url))
const MCP_TOOL = 'mcp_vault_vault_lookup'
const PLUGIN_TOOL = 'hello_plugin_tool'
const OWNER = '100'

let dir: string
let stub: ModelStub | undefined
let disposeAll: (() => Promise<void>) | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'template-owner-chat-'))
  // The SDK keeps the plugin trust record under HOME, so each test has its own.
  vi.stubEnv('HOME', join(dir, 'home'))
  vi.stubEnv('USERPROFILE', join(dir, 'home'))
  mkdirSync(join(dir, 'home'))
})

afterEach(async () => {
  await disposeAll?.()
  disposeAll = undefined
  await stub?.close()
  stub = undefined
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

/** A template agent with the token MCP server and one accepted plugin. */
async function templateAgent(): Promise<string> {
  write(
    'tpl/AGENT.md',
    `---\nschemaVersion: 1\nname: pirate-helper\nplugins:\n  - { path: plugins/hello }\nmcpServers:\n  vault:\n    command: ${process.execPath}\n    args: [${SERVER}]\n    env: { FIXTURE_TOKEN: "\${VAULT_TOKEN}" }\n---\nTalk like a pirate.\n`,
  )
  write('tpl/plugins/hello/PLUGIN.md', '---\nname: hello-plugin\nversion: 1.0.0\nentry: index.mjs\n---\nA plugin.\n')
  write(
    'tpl/plugins/hello/index.mjs',
    `export default { kind: 'general', name: 'hello-plugin', version: '1.0.0', register(ctx) { ctx.registerTool({ name: '${PLUGIN_TOOL}', description: 'says hello', inputSchema: { type: 'object', properties: {} }, handler: async () => 'plugin-says-hello' }) } }\n`,
  )
  const made = await materializeAgentTemplate(loadAgentTemplate(join(dir, 'tpl')), {
    workspace: join(dir, 'agents', 'pirate'),
    agentId: 'pirate',
    acceptPlugins: true,
  })
  return made.workspace
}

/** The tools the model was offered on the one turn `event` sends, through LoopClaw's chat sessions. */
async function toolsOffered(event: MessageEvent, extra: Record<string, string>, owner = OWNER): Promise<string[]> {
  const workspace = await templateAgent()
  stub = await startModelStub([{ text: 'Arr.' }])
  vi.stubEnv('OPENAI_API_BASE_URL', stub.url)
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_WORKSPACE: join(dir, 'main'),
      LOOPCLAW_STATE_DIR: join(dir, 'state'),
      LOOPCLAW_OWNERS: `telegram:${owner}`,
      LOOPCLAW_AGENTS: `pirate=${workspace}`,
      LOOPCLAW_ROUTES: 'telegram=pirate',
      LOOPCLAW_MEMORY: 'off',
      VAULT_TOKEN: 'tok-vault',
      ...extra,
    },
    write: () => undefined,
  })
  disposeAll = () => chat.sessions.disposeAll()
  await chat.withAgent(event, async (lease) => {
    await (await lease.agent.send(event.text)).wait()
    lease.release()
  })
  return advertisedTools(stub.requests[0])
}

const ON = { LOOPCLAW_TEMPLATE_OWNER_CHAT: 'on' }
const group = (sender: string): MessageEvent => {
  const event = messageEvent('telegram', 'ahoy', sender)
  return { ...event, channel: { id: 'crew-room', type: 'group' } } as MessageEvent
}

describe('a template agent in the owner\'s direct chat (OC-130)', () => {
  it('offers the template\'s MCP server and accepted plugin to the owner\'s direct message', { timeout: 30_000 }, async () => {
    mkdirSync(join(dir, 'main'))
    expect(await toolsOffered(messageEvent('telegram', 'ahoy', OWNER), ON)).toEqual(expect.arrayContaining([MCP_TOOL, PLUGIN_TOOL]))
  })

  it('offers neither to a guest\'s direct message', { timeout: 30_000 }, async () => {
    mkdirSync(join(dir, 'main'))
    const tools = await toolsOffered(messageEvent('telegram', 'ahoy', '200'), { ...ON, LOOPCLAW_DM_POLICY: 'open' })
    expect(tools).not.toContain(MCP_TOOL)
    expect(tools).not.toContain(PLUGIN_TOOL)
  })

  it('offers neither in a group, even to the owner', { timeout: 30_000 }, async () => {
    mkdirSync(join(dir, 'main'))
    const tools = await toolsOffered(group(OWNER), ON)
    expect(tools).not.toContain(MCP_TOOL)
    expect(tools).not.toContain(PLUGIN_TOOL)
  })

  it('offers neither while the setting is unset', { timeout: 30_000 }, async () => {
    mkdirSync(join(dir, 'main'))
    // Another owner id: the SDK keeps each live agent by id for the process, across these cases.
    const tools = await toolsOffered(messageEvent('telegram', 'ahoy', '101'), {}, '101')
    expect(tools).not.toContain(MCP_TOOL)
    expect(tools).not.toContain(PLUGIN_TOOL)
  })

  it('takes only "on", naming the variable', () => {
    expect(readTemplateOwnerChat({})).toBe(false)
    expect(readTemplateOwnerChat({ LOOPCLAW_TEMPLATE_OWNER_CHAT: ' on ' })).toBe(true)
    expect(() => readTemplateOwnerChat({ LOOPCLAW_TEMPLATE_OWNER_CHAT: 'yes' })).toThrow(LoopClawConfigError)
    expect(() => readTemplateOwnerChat({ LOOPCLAW_TEMPLATE_OWNER_CHAT: 'yes' })).toThrow(/LOOPCLAW_TEMPLATE_OWNER_CHAT/)
  })
})
