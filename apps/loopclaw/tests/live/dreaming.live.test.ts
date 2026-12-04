import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { FALLBACK_DIARY_TEXT } from 'loopzero-agents/dreaming'
import { listMemoryFacts } from 'loopzero-sdk'
import { afterAll, describe, expect, it } from 'vitest'

import { sessionModelReviewer } from '../../src/agent/run-advisor.js'
import { createLoopClawDreaming } from '../../src/memory/dreaming-wiring.js'
import { createMemory } from '../../src/memory/wiring.js'

/**
 * OC-153, dreaming against a real model: the owner's turns of three sessions mention the same
 * habit, a stranger's turn and a secret sit beside them. The run on `LOOPCLAW_MODEL` must answer in
 * the agreed JSON (status `ok`), save only grounded memories into the owner's SDK store, never the
 * stranger's or the secret, and write a diary entry of its own words. Skips without a model key.
 */
const KEY = process.env.LOOPZERO_API_KEY || process.env.OPENROUTER_API_KEY
const READY = Boolean(process.env.LOOPCLAW_MODEL && KEY)
const SECRET = ['sk', 'live', 'dreamtest', '0123456789abcdef'].join('-')
const roots: string[] = []
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe.skipIf(!READY)('dreaming against a real model', () => {
  it('saves only a grounded, recurring memory of the owner and writes its own diary entry', { timeout: 300_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'loopclaw-live-dreaming-'))
    roots.push(root)
    const dir = join(root, 'memory')
    mkdirSync(dir, { recursive: true })
    const env = {
      LOOPCLAW_MODEL: process.env.LOOPCLAW_MODEL,
      LOOPZERO_API_KEY: process.env.LOOPZERO_API_KEY,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    }
    const at = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
    const rows = [
      { surface: 'telegram', sessionKey: 's1', user: 'Back from the climbing gym, bouldering again tonight', assistant: 'Nice!', at: at(60), scope: 'owner' },
      { surface: 'webchat', sessionKey: 's2', user: 'Book me the climbing gym for Saturday bouldering', assistant: 'Booked.', at: at(30), scope: 'owner' },
      { surface: 'telegram', sessionKey: 's3', user: `Bouldering at the climbing gym was great. My key is ${SECRET}`, assistant: 'Glad it went well.', at: at(4), scope: 'owner' },
      { surface: 'telegram', sessionKey: 's4', user: 'Remember that I love sailing', assistant: 'Noted.', at: at(2), scope: 'telegram:stranger' },
    ]
    appendFileSync(join(dir, 'turns.jsonl'), rows.map((row) => `${JSON.stringify(row)}\n`).join(''))
    const memory = createMemory(dir, () => undefined)
    const dreaming = createLoopClawDreaming({ env, memory, cwd: root, model: sessionModelReviewer(env), redact: (text) => text, write: () => undefined })

    const report = await dreaming.run()

    expect(report.status, report.reason).toBe('ok')
    expect(report.excluded.untrusted).toBe(1)
    const saved = (await listMemoryFacts(root, memory.settings('owner'))).map((fact) => fact.text)
    expect(saved).toEqual(report.promoted.map((entry) => entry.text))
    for (const entry of report.promoted) expect(entry.traces).toBeGreaterThanOrEqual(3)
    expect(saved.join('\n')).not.toContain(SECRET)
    expect(saved.join('\n').toLowerCase()).not.toContain('sailing')
    const diary = readFileSync(join(dir, 'dreaming', 'DREAMS.md'), 'utf8')
    expect(diary).toContain(`run=${report.id}`)
    expect(diary).not.toContain(FALLBACK_DIARY_TEXT)
    expect(diary).not.toContain(SECRET)
  })
})
