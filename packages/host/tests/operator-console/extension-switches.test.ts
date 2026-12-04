/**
 * The runtime switch for skills, plugins and MCP servers (OC-153): the file the switches live in,
 * and the admin RPC methods that read and flip them, named as OpenClaw's Gateway names them.
 */
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createAdminRpc } from '../../src/admin-rpc/index.js'
import {
  ExtensionSwitchesFileError,
  openExtensionSwitches,
  operatorConsoleMethods,
  type OperatorExtensions,
} from '../../src/operator-console/index.js'

const TOKEN = 'extension-switches-token-0123456789'

function switchesFile(): string {
  return join(
    mkdtempSync(join(tmpdir(), 'extension-switches-')),
    'state',
    'extension-switches.json',
  )
}

const LISTED: OperatorExtensions = {
  skills: [{ name: 'weather', source: 'bundled', state: 'ready' }],
  plugins: [{ name: 'hello-plugin', source: '/w/.loopzero/plugins', state: 'configured' }],
  mcpServers: [{ name: 'vault', source: 'stdio', state: 'configured' }],
}

function endpoint(file: string) {
  const switches = openExtensionSwitches(file)
  const rpc = createAdminRpc({
    token: TOKEN,
    methods: operatorConsoleMethods({ extensions: () => LISTED, extensionSwitches: switches }),
  })
  return async (method: string, params?: unknown) => {
    const response = await rpc(
      new Request('http://instance.test/api/v1/admin/rpc', {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(params === undefined ? { method } : { method, params }),
      }),
    )
    if (response === undefined) throw new Error('the endpoint did not answer its own path')
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }
}

describe('openExtensionSwitches', () => {
  it('holds every extension on when the file does not exist', () => {
    const switches = openExtensionSwitches(switchesFile())
    expect(switches.isEnabled('skills', 'weather')).toBe(true)
    expect([...switches.disabled('mcpServers')]).toEqual([])
  })

  it('keeps a switched-off name in a 0600 file a second opening reads', async () => {
    const file = switchesFile()
    await openExtensionSwitches(file).setEnabled('plugins', 'hello-plugin', false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 1,
      disabled: { skills: [], plugins: ['hello-plugin'], mcpServers: [] },
    })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(openExtensionSwitches(file).isEnabled('plugins', 'hello-plugin')).toBe(false)
  })

  it('sees a switch another opening of the same file saved, with no reopen', async () => {
    const file = switchesFile()
    const reader = openExtensionSwitches(file)
    const writer = openExtensionSwitches(file)
    await writer.setEnabled('skills', 'weather', false)
    expect(reader.isEnabled('skills', 'weather')).toBe(false)
    await writer.setEnabled('skills', 'weather', true)
    expect(reader.isEnabled('skills', 'weather')).toBe(true)
  })

  it('refuses a file that is not a switches file, naming it', () => {
    const file = switchesFile()
    mkdirSync(join(file, '..'))
    writeFileSync(file, JSON.stringify({ version: 1, disabled: { skills: 'weather' } }))
    expect(() => openExtensionSwitches(file)).toThrow(ExtensionSwitchesFileError)
    expect(() => openExtensionSwitches(file)).toThrow(/disabled\.skills must be an array/)
  })

  it('refuses a kind it does not know', () => {
    const switches = openExtensionSwitches(switchesFile())
    expect(() => switches.isEnabled('tools' as never, 'x')).toThrow(/extension kind must be one of/)
  })
})

describe('the switch methods on the admin RPC', () => {
  it('reports enabled on every entry of extensions.list', async () => {
    const call = endpoint(switchesFile())
    const listed = (await call('extensions.list')).body.payload as OperatorExtensions
    expect(listed.skills).toEqual([{ ...LISTED.skills[0], enabled: true }])
    expect(listed.plugins[0]?.enabled).toBe(true)
    expect(listed.mcpServers[0]?.enabled).toBe(true)
  })

  it('switches a skill off with skills.update and lists it off', async () => {
    const file = switchesFile()
    const call = endpoint(file)
    const answer = await call('skills.update', { skillKey: 'weather', enabled: false })
    expect(answer.status).toBe(200)
    expect(answer.body.payload).toMatchObject({
      ok: true,
      skillKey: 'weather',
      enabled: false,
      restartRequired: false,
    })
    expect(
      ((await call('extensions.list')).body.payload as OperatorExtensions).skills[0]?.enabled,
    ).toBe(false)
    expect(openExtensionSwitches(file).isEnabled('skills', 'weather')).toBe(false)
  })

  it('switches a plugin with plugins.setEnabled and an MCP server with mcp.servers.setEnabled', async () => {
    const file = switchesFile()
    const call = endpoint(file)
    expect(
      (await call('plugins.setEnabled', { pluginId: 'hello-plugin', enabled: false })).status,
    ).toBe(200)
    expect((await call('mcp.servers.setEnabled', { server: 'vault', enabled: false })).status).toBe(
      200,
    )
    const reopened = openExtensionSwitches(file)
    expect(reopened.isEnabled('plugins', 'hello-plugin')).toBe(false)
    expect(reopened.isEnabled('mcpServers', 'vault')).toBe(false)
  })

  it('answers NOT_FOUND for a name the app does not list, and writes nothing', async () => {
    const file = switchesFile()
    const call = endpoint(file)
    const answer = await call('plugins.setEnabled', { pluginId: 'no-such-plugin', enabled: false })
    expect(answer.status).toBe(404)
    expect(answer.body.error).toMatchObject({
      code: 'NOT_FOUND',
      message: 'no plugin "no-such-plugin"',
    })
    expect(() => readFileSync(file)).toThrow(/ENOENT/)
  })

  it('refuses an enabled that is not a boolean', async () => {
    const call = endpoint(switchesFile())
    const answer = await call('mcp.servers.setEnabled', { server: 'vault', enabled: 'no' })
    expect(answer.status).toBe(400)
    expect(JSON.stringify(answer.body)).toContain('params.enabled must be a boolean')
  })

  it('offers no switch method when the app gives no switches', () => {
    const methods = operatorConsoleMethods({ extensions: () => LISTED })
    expect(Object.keys(methods)).toContain('extensions.list')
    expect(Object.keys(methods)).not.toContain('skills.update')
  })
})
