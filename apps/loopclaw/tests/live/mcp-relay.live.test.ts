import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createMcpRelayServer } from 'loopzero-agents/mcp-relay'
import { createGrantStore } from 'loopzero-http/guards'

import { runCli } from '../../src/cli.js'
import { grantsPath } from '../../src/mcp-relay/command.js'
import { resolveToolSettings } from '../../src/tools/tool-settings.js'
import { harness } from '../support/cli-harness.js'
import { startForTools, stop } from '../tool-start-fixtures.js'

/**
 * OC-116 on the started process: a remote MCP client, holding a token `loopclaw mcp-relay grant`
 * printed, reads a file of the instance's tool root through the relay the instance polls. The
 * relay, the grant store, the connector and the tools are the real ones, over loopback; the file's
 * content is made at test time. Runs only with LOOPCLAW_LIVE=1. It needs no model: no turn runs.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const INSTANCE_TOKEN = `relay-${randomBytes(16).toString('hex')}`

const closers: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close()
})

describe.skipIf(!LIVE)('the MCP relay on the started process (OC-116)', () => {
  it('a granted remote client reads a file through the relay, and a revoked one is refused', { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-relay-'))
    closers.push(() => rmSync(root, { recursive: true, force: true }))
    const cwd = join(root, 'workspace')
    const state = join(root, 'state')
    mkdirSync(cwd)
    mkdirSync(state, { mode: 0o700 })
    const value = `tok-${randomBytes(6).toString('hex')}`

    // The owner grants a client from the command line, as the README says to.
    const cli = harness()
    const io = { ...cli.io, env: { ...cli.io.env, LOOPCLAW_STATE_DIR: state } }
    expect(await runCli(['mcp-relay', 'grant', 'remote'], io)).toBe(0)
    const credential = /token \(shown once\): (\S+)/.exec(cli.stdout())?.[1]
    expect(credential).toBeDefined()

    const relay: Server = createMcpRelayServer({ instanceToken: INSTANCE_TOKEN, grants: createGrantStore(grantsPath(io.env, io.homeDir)), pollMs: 50, timeoutMs: 10_000 })
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise<void>((resolve) => (relay.closeAllConnections(), relay.close(() => resolve()))))
    const url = `http://127.0.0.1:${String((relay.address() as AddressInfo).port)}`

    const started = await startForTools({ LOOPCLAW_MCP_RELAY_URL: url, LOOPCLAW_MCP_RELAY_TOKEN: INSTANCE_TOKEN, LOOPCLAW_STATE_DIR: state }, cwd, {})
    expect(started.error).toBeUndefined()
    closers.push(() => stop(started))
    writeFileSync(join(resolveToolSettings({}, cwd).toolRoot, 'note.txt'), `${value}\n`)

    const rpc = (token: string, body: unknown): Promise<Response> =>
      fetch(`${url}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const read = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'read_file', arguments: { path: 'note.txt' } } }

    expect((await rpc(credential!, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).status).toBe(200)
    const answer = await rpc(credential!, read)
    expect(answer.status).toBe(200)
    expect(JSON.stringify(await answer.json())).toContain(value)
    // The instance's own token is no client token, and it never reaches the process output.
    expect((await rpc(INSTANCE_TOKEN, read)).status).toBe(401)
    expect(started.output()).not.toContain(INSTANCE_TOKEN)

    expect(await runCli(['mcp-relay', 'revoke', 'remote'], io)).toBe(0)
    expect((await rpc(credential!, read)).status).toBe(401)
  })
})
