import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { runControlTurn } from './support/control-turn.js'
import { ENTRY, killInstance, startInstance, type StartedInstance, waitForListener, waitForStartLine } from './support/instance-process.js'
import { throwUnlessFinished } from './support/turn-failed.js'

/**
 * A model on this machine with no key at all (OC-45): the built entry starts with
 * `LOOPCLAW_MODEL=ollama/<model>` in an environment that holds no model key, and one `/control`
 * turn is answered by the Ollama server.
 *
 * Runs with LOOPCLAW_LIVE=1 and `LOOPCLAW_LOCAL_MODEL` naming a model the server at `OLLAMA_HOST`
 * (default `http://127.0.0.1:11434`) already has, such as `ollama/qwen2.5:0.5b`. Without it the
 * case skips.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const LOCAL_MODEL = (process.env.LOOPCLAW_LOCAL_MODEL ?? '').trim()

describe.skipIf(!LIVE || LOCAL_MODEL === '')('a model served on this machine', () => {
  const children: StartedInstance[] = []
  const scratch: string[] = []
  afterEach(async () => {
    for (const instance of children.splice(0)) await killInstance(instance.child)
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('the built entry starts and answers on an Ollama model with no key in its environment, for OC-45', { timeout: 300_000 }, async () => {
    if (!existsSync(ENTRY)) throw new Error(`${ENTRY} is missing: run pnpm --filter loopclaw run build`)
    const temp = (name: string): string => {
      const dir = mkdtempSync(join(tmpdir(), `loopclaw-local-${name}-`))
      scratch.push(dir)
      return dir
    }
    // `startInstance` passes PATH, HOME and this object, so no key of the test's own process reaches the child.
    const env: Record<string, string> = {
      LOOPCLAW_MODEL: LOCAL_MODEL,
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_MDNS: 'off',
      ...(process.env.OLLAMA_HOST === undefined ? {} : { OLLAMA_HOST: process.env.OLLAMA_HOST }),
    }
    const instance = await startInstance({ profile: 'local', home: temp('home'), cwd: temp('cwd'), env })
    children.push(instance)
    await waitForStartLine(instance, 'local')
    await waitForListener(instance.child, instance.port, 'local')

    const turn = await runControlTurn(instance.port, instance.token, 'Reply with the single word: ready', 240_000)
    throwUnlessFinished(turn, instance.output(), [instance.token])
    expect(turn.text.trim()).not.toBe('')
  })
})
