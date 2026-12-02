import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Only a row whose whole capability shipped is `shipped`, and each names the live check that proved
 * it. OC-97 (usage and cost), OC-98 (telemetry) and OC-99 (backup, local and offsite) are.
 */
interface Row {
  readonly id: string
  readonly status: string
  readonly check?: { readonly path: string; readonly test: string }
  readonly verified_on?: string
}

const APP = join(__dirname, '..')
const rows = JSON.parse(readFileSync(join(APP, 'parity', 'ledger.json'), 'utf8')) as Row[]
const row = (id: string): Row | undefined => rows.find((entry) => entry.id === id)

describe('the usage, telemetry and backup rows of the parity ledger', () => {
  it.each([
    ['usage.live.test.ts', 'OC-97'],
    ['telemetry.live.test.ts', 'OC-98'],
    ['backup.live.test.ts', 'OC-99'],
  ])('the row proved by %s is shipped with that live check', (file, id) => {
    const entry = row(id)
    expect(entry?.status).toBe('shipped')
    expect(entry?.check?.path).toBe(`apps/loopclaw/tests/live/${file}`)
    const live = readFileSync(join(APP, 'tests', 'live', file), 'utf8')
    expect(entry?.check?.test).toBeTruthy()
    expect(live).toContain(entry?.check?.test)
    expect(entry?.verified_on).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
