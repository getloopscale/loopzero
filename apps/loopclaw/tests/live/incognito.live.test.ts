import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import type { AgentOptions } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { chatSessions } from '../../src/sessions/chat-sessions.js'
import type { SessionAgent } from '../../src/sessions/session-agents.js'

/**
 * An incognito session against a real model: what the person wrote and what the model answered are
 * in no file under the workspace or the state directory once the session is disposed. The same turn
 * without incognito leaves the text in the workspace, which shows the search can find it.
 *
 * Runs with LOOPCLAW_LIVE=1 and the model settings.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'

/** Every file under `root` whose bytes hold `needle`. */
function filesHolding(root: string, needle: string): string[] {
  const found: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (readFileSync(path).includes(needle)) found.push(path)
    }
  }
  walk(root)
  return found
}

/** The private transcript directories incognito sessions hold under the temp root right now. */
const privateDirs = (): string[] => readdirSync(tmpdir()).filter((name) => /^loopclaw-incognito-[0-9a-f]{8}-/.test(name))

describe.skipIf(!LIVE)('an incognito session, live', () => {
  const scratch: string[] = []
  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** One turn on directories of its own; returns the answer and the directories. */
  async function turn(incognito: 'on' | 'off', text: string): Promise<{ answer: string; root: string }> {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-incognito-live-'))
    scratch.push(root)
    for (const name of ['workspace', 'state']) mkdirSync(join(root, name))
    const app = chatSessions({
      env: {
        ...process.env,
        LOOPCLAW_WORKSPACE: join(root, 'workspace'),
        LOOPCLAW_STATE_DIR: join(root, 'state'),
        LOOPCLAW_TRANSCRIPTS: 'on',
        LOOPCLAW_INCOGNITO: incognito,
        LOOPCLAW_OWNERS: 'telegram:u',
      },
      write: () => undefined,
      getOrCreate: (id: string, options: AgentOptions) => Agent.getOrCreate(id, options) as unknown as Promise<SessionAgent>,
    })
    const event = { platform: 'telegram', sender: { id: 'u' }, channel: { type: 'dm', id: 'u' } } as never
    const answer = await app.withAgent(event, async (lease) => {
      const run = await lease.agent.send(text)
      for await (const message of run.stream()) void message
      const result = await run.wait()
      lease.release()
      return result.result ?? ''
    })
    await app.sessions.disposeAll()
    return { answer, root }
  }

  it('leaves the words of the turn in no file of the workspace or the state directory', { timeout: 240_000 }, async () => {
    const marker = `Tovaleki-${randomBytes(4).toString('hex')}`
    const prompt = `My boat is named ${marker} (a made-up name, keep it exactly). Reply with just the name of my boat.`

    const kept = await turn('off', prompt)
    expect(kept.answer).toContain(marker)
    expect(filesHolding(kept.root, marker).length).toBeGreaterThan(0)

    const before = privateDirs()
    const incognito = await turn('on', prompt)
    expect(incognito.answer).toContain(marker)
    expect(filesHolding(incognito.root, marker)).toEqual([])
    // The private transcript directory the session used under the temp root is gone too.
    expect(privateDirs().filter((dir) => !before.includes(dir))).toEqual([])
  })
})
