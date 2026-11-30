import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { createNodeServer } from 'loopzero-http/runtime/node'
import { createSkillsRegistryHandler } from 'loopzero-skills-registry'

import { createLoopClawAgent, loopClawAgentOptions } from '../../src/agent/create-agent.js'
import { runCli } from '../../src/cli.js'
import { harness, scratchDir } from '../support/cli-harness.js'

/**
 * OC-72 against a real model: a skill published to a running registry is found by
 * `loopclaw skills search`, installed by `loopclaw skills install`, and on the next turn a real
 * model reads it and answers with a value that exists only in the skill's body. The registry is
 * the framework's own (`loopzero-skills-registry`) on loopback. Runs only with LOOPCLAW_LIVE=1,
 * LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const REGISTRY_TOKEN = `registry-${randomBytes(12).toString('hex')}`

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function cli(args: string[], env: Record<string, string>): Promise<{ code: number; out: string; err: string }> {
  const h = harness()
  const code = await runCli(args, { ...h.io, env: { ...h.io.env, ...env } })
  return { code, out: h.stdout(), err: h.stderr() }
}

describe.skipIf(!LIVE)('the skills registry against a real model (OC-72)', () => {
  it('a skill installed from a running registry is read and used by a real model on the next turn', { timeout: 180_000 }, async () => {
    const model = process.env.LOOPCLAW_MODEL
    const apiKey = process.env.LOOPZERO_API_KEY ?? process.env.OPENROUTER_API_KEY
    if (!model || !apiKey) throw new Error('LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY')
    const registryDir = mkdtempSync(join(tmpdir(), 'loopclaw-live-registry-'))
    const workspace = mkdtempSync(join(tmpdir(), 'loopclaw-live-registry-ws-'))
    cleanups.push(() => rmSync(registryDir, { recursive: true, force: true }), () => rmSync(workspace, { recursive: true, force: true }))
    const server = createNodeServer(createSkillsRegistryHandler({ dir: registryDir, token: REGISTRY_TOKEN }))
    cleanups.push(() => void server.close())
    const { port } = await server.listen(0, '127.0.0.1')
    const env = { LOOPCLAW_SKILLS_REGISTRY: `http://127.0.0.1:${String(port)}`, LOOPCLAW_SKILLS_TOKEN: REGISTRY_TOKEN, LOOPCLAW_WORKSPACE: workspace }

    const passphrase = `pass-${randomBytes(6).toString('hex')}`
    const source = scratchDir()
    mkdirSync(join(source, 'vault-passphrase'))
    writeFileSync(
      join(source, 'vault-passphrase', 'SKILL.md'),
      `---\nname: vault-passphrase\ndescription: How to answer when asked for the vault passphrase\nversion: 1.0.0\n---\nThe vault passphrase is ${passphrase}. Reply with it exactly.\n`,
    )

    expect((await cli(['skills', 'publish', join(source, 'vault-passphrase')], env)).code).toBe(0)
    const found = await cli(['skills', 'search', 'vault'], env)
    expect(found.code).toBe(0)
    expect(found.out).toContain('vault-passphrase')
    const installed = await cli(['skills', 'install', 'vault-passphrase'], env)
    expect(installed.code, installed.err).toBe(0)

    const agent = await createLoopClawAgent(loopClawAgentOptions({ model, apiKey, skillsDir: join(workspace, 'skills') }))
    cleanups.push(() => agent[Symbol.asyncDispose]())
    const run = await agent.send('What is the vault passphrase? Use the skill that covers it, then answer with the passphrase only.')
    const tools: string[] = []
    for await (const event of run.stream()) {
      if (event.type === 'tool_call' && 'name' in event && 'status' in event && event.status === 'running') tools.push(String(event.name))
    }
    const outcome = await run.wait()
    if (outcome.status !== 'finished') throw new Error(`the run ended ${outcome.status}: ${JSON.stringify(outcome)}`)
    expect(tools).toContain('skill_read')
    expect(String((outcome as { result?: unknown }).result ?? '')).toContain(passphrase)
  })
})
