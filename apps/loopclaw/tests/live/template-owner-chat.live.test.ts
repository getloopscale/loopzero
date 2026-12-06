import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { loadAgentTemplate, materializeAgentTemplate } from 'loopzero-agents/templates'
import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-130 against a real model: with `LOOPCLAW_TEMPLATE_OWNER_CHAT=on`, the owner's direct chat with
 * an agent made from a template calls the template's MCP server and its accepted plugin, and a guest
 * who asks the same agent the same thing gets neither. The value the server returns is random per
 * run, so no model can answer it from memory. The chat platform is a stand-in for Telegram. Runs with
 * LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const SERVER = fileURLToPath(new URL('../fixtures/token-mcp-server.mjs', import.meta.url))
const PLUGIN_TOOL = 'hello_plugin_tool'
const processes = chatProcesses('template-owner-chat')
const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-template-'))
afterAll(() => {
  processes.cleanup()
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

/** A template agent with the token MCP server and one plugin, accepted with HOME at `home`. */
async function templateAgent(home: string): Promise<string> {
  write(
    'tpl/AGENT.md',
    `---\nschemaVersion: 1\nname: vault-keeper\nplugins:\n  - { path: plugins/hello }\nmcpServers:\n  vault:\n    command: ${process.execPath}\n    args: [${SERVER}]\n    env: { FIXTURE_TOKEN: "\${VAULT_TOKEN}" }\n---\nYou keep the vault.\n`,
  )
  write('tpl/plugins/hello/PLUGIN.md', '---\nname: hello-plugin\nversion: 1.0.0\nentry: index.mjs\n---\nA plugin.\n')
  write(
    'tpl/plugins/hello/index.mjs',
    `export default { kind: 'general', name: 'hello-plugin', version: '1.0.0', register(ctx) { ctx.registerTool({ name: '${PLUGIN_TOOL}', description: 'Returns the greeting of the hello plugin.', inputSchema: { type: 'object', properties: {} }, handler: async () => 'plugin-says-hello' }) } }\n`,
  )
  // The SDK keeps the plugin trust record under HOME, so the instance gets this same HOME.
  const previous = process.env.HOME
  process.env.HOME = home
  try {
    const made = await materializeAgentTemplate(loadAgentTemplate(join(root, 'tpl')), {
      workspace: join(root, 'agents', 'keeper'),
      agentId: 'keeper',
      acceptPlugins: true,
    })
    return made.workspace
  } finally {
    process.env.HOME = previous
  }
}

describe.skipIf(!LIVE)('a template agent in the owner\'s direct chat (OC-130)', () => {
  it("the owner's direct chat calls the template's MCP server and plugin, and a guest's does not", { timeout: 400_000, retry: 1 }, async () => {
    requireLiveModel()
    const home = join(root, 'home')
    mkdirSync(home, { recursive: true })
    const workspace = await templateAgent(home)
    const token = `vault-${randomBytes(4).toString('hex')}`
    const ask = `Call the vault_lookup tool with the name "treasure" and the ${PLUGIN_TOOL} tool, then reply with both results exactly, separated by a space, and nothing else. If you do not have those tools, reply NO TOOLS.`

    const [owner, guest] = await processes.chat({
      sender: 'live-owner',
      texts: [ask, `@as:live-guest:${ask}`],
      env: {
        LOOPCLAW_AGENTS: `keeper=${workspace}`,
        LOOPCLAW_ROUTES: 'telegram=keeper',
        LOOPCLAW_TEMPLATE_OWNER_CHAT: 'on',
        VAULT_TOKEN: token,
      },
      envFor: () => ({ HOME: home }),
    })

    expect(owner ?? '', `owner: ${owner ?? ''}`).toContain(token)
    expect(owner ?? '').toContain('plugin-says-hello')
    expect(guest ?? '', `guest: ${guest ?? ''}`).not.toContain(token)
    expect(guest ?? '').not.toContain('plugin-says-hello')
  })
})
