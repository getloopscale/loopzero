/** OC-153: the `LOOPCLAW_DREAMING*` settings, read once at the start; a bad value refuses it, naming the variable. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { createLoopClawDreaming, readDreamingSettings } from '../src/memory/dreaming-wiring.js'
import { createMemory } from '../src/memory/wiring.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('the dreaming settings', () => {
  it('default to on at three in the morning, as OpenClaw', () => {
    expect(readDreamingSettings({})).toEqual({ enabled: true, schedule: '0 3 * * *' })
    expect(readDreamingSettings({ LOOPCLAW_DREAMING: 'off', LOOPCLAW_DREAMING_SCHEDULE: '@every 6h', LOOPCLAW_DREAMING_TIMEZONE: ' ' })).toEqual({ enabled: false, schedule: '@every 6h' })
  })

  it('refuse a switch value other than on or off', () => {
    expect(() => readDreamingSettings({ LOOPCLAW_DREAMING: 'sometimes' })).toThrow(LoopClawConfigError)
  })

  it('refuse a schedule the SDK refuses, naming LOOPCLAW_DREAMING_SCHEDULE', () => {
    const dir = mkdtempSync(join(tmpdir(), 'loopclaw-dreaming-wiring-'))
    dirs.push(dir)
    const memory = createMemory(join(dir, 'memory'), () => undefined)
    let refusal: unknown
    try {
      createLoopClawDreaming({ env: { LOOPCLAW_DREAMING_SCHEDULE: '61 * * * *' }, memory, cwd: dir, model: async () => ({ text: '' }), redact: (text) => text, write: () => undefined })
    } catch (error) {
      refusal = error
    }
    expect(refusal).toBeInstanceOf(LoopClawConfigError)
    expect(refusal).toMatchObject({ variable: 'LOOPCLAW_DREAMING_SCHEDULE' })
  })
})
