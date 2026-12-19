import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'

import { mcpCommand } from '../../packages/loopzero/src/cli/commands/mcp.js'
import { defineAgent } from '../../packages/agents/src/bridge/define-agent.js'
import type { StdioStreams } from '../../packages/loopzero/src/server/agent/mcp-stdio.js'

/**
 * `loopzero mcp <agent>` — serves a scanned agent as a stdio MCP server. `loadModule` + `streams`
 * injected so the routing + stdio loop are tested without Vite or a real stdin pipe.
 */

async function scaffoldAgent(name: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'mcp-cmd-'))
  await mkdir(join(root, 'agents'), { recursive: true })
  // getloopscale/loopzero#365 - the scanner refuses an agent file that declares no policy.
  await writeFile(
    join(root, 'agents', `${name}.ts`),
    `export const policy = 'public'\nexport default {}\n`,
  )
  return root
}

describe('mcpCommand', () => {
  it('serves the scanned agent as a stdio MCP server (initialize round-trips)', async () => {
    const projectRoot = await scaffoldAgent('support')
    const written: string[] = []
    async function* lines(): AsyncIterable<string> {
      yield JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })
    }
    const streams: StdioStreams = { lines: lines(), write: (l) => written.push(l) }

    await mcpCommand('support', {
      projectRoot,
      loadModule: async () => ({ default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }) }),
      streams,
    })

    expect(written).toHaveLength(1)
    const rpc = JSON.parse(written[0]!) as { result: { serverInfo: { name: string } } }
    expect(rpc.result.serverInfo.name).toBe('support')
  })

  it('fails fast when the named agent is not found', async () => {
    const projectRoot = await scaffoldAgent('support')
    async function* lines(): AsyncIterable<string> {
      // never reached
    }
    await expect(
      mcpCommand('ghost', {
        projectRoot,
        loadModule: async () => ({ default: {} }),
        streams: { lines: lines(), write: () => {} },
      }),
    ).rejects.toThrow(/not found/)
  })

  // getloopscale/loopzero#132 - an MCP client sends `initialize` as soon as it starts the server,
  // before the agent module has loaded. That line must still be answered.
  it('answers a request that arrives on stdin before the agent module has loaded', async () => {
    const projectRoot = await scaffoldAgent('support')
    const input = new PassThrough()
    const written: string[] = []
    let releaseLoad: () => void = () => {}
    const loaded = new Promise<void>((resolve) => {
      releaseLoad = resolve
    })

    const served = mcpCommand('support', {
      projectRoot,
      input,
      write: (line) => written.push(line),
      loadModule: async () => {
        await loaded
        return { default: defineAgent({ model: 'claude-sonnet-4-6', tools: [] }) }
      },
    })
    input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`)
    await new Promise((resolve) => input.once('end', resolve))
    releaseLoad()
    await served

    expect(written).toHaveLength(1)
    expect((JSON.parse(written[0]!) as { id: number }).id).toBe(1)
  })
})
