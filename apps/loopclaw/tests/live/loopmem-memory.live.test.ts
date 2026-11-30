import { randomInt } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Agent } from 'loopzero-sdk'
import type { AgentOptions } from 'loopzero-sdk'
import { afterEach, describe, expect, it } from 'vitest'

import { chatSessions } from '../../src/sessions/chat-sessions.js'
import type { SessionAgent } from '../../src/sessions/session-agents.js'

/**
 * Memory on LoopMem against a real model and a real LoopMem server: a fact the post-turn reviewer
 * saves is on the server afterwards, and an instance that starts on empty directories recalls it,
 * so the answer can only come from LoopMem.
 *
 * Runs with LOOPCLAW_LIVE=1, the model settings, and `LOOPCLAW_LIVE_LOOPMEM_URL` naming a running
 * server (`LOOPCLAW_LIVE_LOOPMEM_API_KEY` when it has a key). Without the URL the case skips.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
const LOOPMEM_URL = (process.env.LOOPCLAW_LIVE_LOOPMEM_URL ?? '').trim()
const LOOPMEM_KEY = (process.env.LOOPCLAW_LIVE_LOOPMEM_API_KEY ?? '').trim()

// A pronounceable made-up name plus digits: a model copies it verbatim, and no earlier run wrote it.
const CONSONANTS = 'bdfghklmnprstvz'
const VOWELS = 'aeiou'
const pickCity = (): string => {
  const syllable = (): string => `${CONSONANTS[randomInt(CONSONANTS.length)]}${VOWELS[randomInt(VOWELS.length)]}`
  const name = `${syllable()}${syllable()}${syllable()}${syllable()}`
  return `${name[0]?.toUpperCase()}${name.slice(1)}-${randomInt(1000, 10000)}`
}

describe.skipIf(!LIVE || LOOPMEM_URL === '')('memory on a LoopMem server, live', () => {
  const scratch: string[] = []
  afterEach(() => {
    for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** One instance on directories of its own, with LoopMem as its memory backend. */
  function instance() {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-loopmem-live-'))
    scratch.push(root)
    for (const name of ['workspace', 'state']) mkdirSync(join(root, name))
    const env = {
      ...process.env,
      LOOPCLAW_WORKSPACE: join(root, 'workspace'),
      LOOPCLAW_STATE_DIR: join(root, 'state'),
      LOOPCLAW_TRANSCRIPTS: 'on',
      LOOPCLAW_MEMORY: 'on',
      LOOPCLAW_MEMORY_BACKEND: 'loopmem',
      LOOPMEM_URL,
      ...(LOOPMEM_KEY === '' ? {} : { LOOPMEM_API_KEY: LOOPMEM_KEY }),
      LOOPCLAW_OWNERS: 'telegram:u',
    }
    return chatSessions({
      env,
      write: () => undefined,
      getOrCreate: (id: string, options: AgentOptions) => Agent.getOrCreate(id, options) as unknown as Promise<SessionAgent>,
    })
  }

  const telegram = { platform: 'telegram', sender: { id: 'u' }, channel: { type: 'dm', id: 'u' } } as never

  async function say(app: ReturnType<typeof instance>, text: string): Promise<string> {
    const answer = await app.withAgent(telegram, async (lease) => {
      const run = await lease.agent.send(text)
      for await (const message of run.stream()) void message
      const result = await run.wait()
      lease.release()
      return result.result ?? ''
    })
    // `disposeAll` waits for the SDK's queued post-turn review, which is what mirrors the fact.
    await app.sessions.disposeAll()
    return answer
  }

  it('a fact saved in one instance is on the LoopMem server and is recalled by an instance with empty directories', { timeout: 300_000 }, async () => {
    const city = pickCity()
    await say(instance(), `Please remember: my home city is called ${city} (a made-up name, keep it exactly). Reply "ok".`)

    const recall = await fetch(`${LOOPMEM_URL.replace(/\/$/, '')}/v1/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(LOOPMEM_KEY === '' ? {} : { authorization: `Bearer ${LOOPMEM_KEY}` }) },
      body: JSON.stringify({ userId: 'owner', query: 'home city', topK: 20 }),
    })
    expect(recall.status).toBe(200)
    const stored = ((await recall.json()) as { results: { text: string }[] }).results.map((fact) => fact.text.toLowerCase())
    expect(stored.join(' | ')).toContain(city.toLowerCase())

    const answer = await say(instance(), 'What is my home city called? Answer with just the name.')
    expect(answer.toLowerCase()).toContain(city.toLowerCase())
  })
})
