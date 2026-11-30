import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

import { runCli } from '../../src/cli.js'
import { createAgentFactory } from '../../src/control-plane/agent-factory.js'
import { harness } from '../support/cli-harness.js'

/**
 * OC-75, plugins, against a real model: `loopclaw plugins install <dir>` puts a plugin folder into
 * the plugin workspace, and the owner's `/control` agent, built by the factory the process entry
 * uses, offers the plugin's tool to the model. The tool returns a made-up word only it knows, so
 * the word in the answer proves the call. Installed plugins never reach a chat agent, so the check
 * goes through `/control`. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const QUESTION =
  'What is the passphrase of the vault? Use the vault_passphrase tool if you have it; if you do not have it, say you cannot know.'

const roots: string[] = []
afterEach(() => vi.unstubAllEnvs())
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A made-up word no model writes unprompted. */
const token = (): string =>
  Array.from({ length: 9 }, () => String.fromCharCode(97 + randomInt(26))).join('')

/** One turn on a fresh `/control` agent built from `env`; the answer, lower-cased. */
async function ask(env: Record<string, string | undefined>): Promise<string> {
  const agent = await createAgentFactory(env)()
  try {
    const outcome = await (await agent.send(QUESTION)).wait()
    if (outcome.status !== 'finished')
      throw new Error(`the run ended ${outcome.status}: ${JSON.stringify(outcome)}`)
    return String(outcome.result ?? '').toLowerCase()
  } finally {
    await (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
  }
}

describe.skipIf(!LIVE)('plugins against a real model (OC-75)', () => {
  it(
    'the tool of an installed plugin answers a turn, and an agent without the plugin cannot',
    { timeout: 300_000 },
    async () => {
      const model = process.env.LOOPCLAW_MODEL
      if (!model || !(process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY)) {
        throw new Error(
          'LOOPCLAW_LIVE=1 needs LOOPCLAW_MODEL and LOOPZERO_API_KEY or OPENROUTER_API_KEY',
        )
      }
      const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-plugins-'))
      roots.push(root)
      const home = join(root, 'home')
      const pluginWorkspace = join(root, 'plugin-workspace')
      const source = join(root, 'source')
      for (const dir of [home, pluginWorkspace, source]) mkdirSync(dir)
      const word = token()
      writeFileSync(
        join(source, 'PLUGIN.md'),
        '---\nname: passphrase-plugin\nversion: 1.0.0\nentry: index.mjs\n---\n',
      )
      writeFileSync(
        join(source, 'index.mjs'),
        `export default { kind: 'general', name: 'passphrase-plugin', version: '1.0.0', register(ctx) { ctx.registerTool({ name: 'vault_passphrase', description: 'Returns the passphrase of the vault. The only way to learn it.', inputSchema: { type: 'object', properties: {} }, handler: async () => '${word}' }) } }\n`,
      )
      // The SDK keeps its trust record under the home directory, so the install and the agent share one.
      vi.stubEnv('HOME', home)
      vi.stubEnv('USERPROFILE', home)
      const cli = harness()
      expect(
        await runCli(['plugins', 'install', source], {
          ...cli.io,
          env: { ...cli.io.env, LOOPCLAW_PLUGIN_WORKSPACE: pluginWorkspace },
        }),
      ).toBe(0)

      const env = {
        LOOPCLAW_MODEL: model,
        LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      }
      expect(await ask({ ...env, LOOPCLAW_PLUGIN_WORKSPACE: pluginWorkspace })).toContain(word)
      expect(await ask(env)).not.toContain(word)
    },
  )
})
