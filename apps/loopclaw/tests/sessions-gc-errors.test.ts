import { Writable } from 'node:stream'

import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/sessions/transcript-gc.js', () => ({
  collectTranscripts: () =>
    Promise.resolve({
      dryRun: false,
      removed: ['loopclaw-a-g0'],
      orphaned: [],
      errors: ['loopclaw-b-g0: EACCES'],
    }),
}))

import { sessionsCommand } from '../src/sessions/sessions-command.js'
import { scratchDir } from './support/cli-harness.js'

describe('loopclaw sessions gc errors', () => {
  it('keeps per-transcript errors on stderr and exits 1, in both report modes', async () => {
    for (const flags of [[], ['--json']]) {
      const workspace = scratchDir()
      let out = ''
      let err = ''
      const io = {
        env: { LOOPCLAW_WORKSPACE: workspace },
        homeDir: workspace,
        stdout: new Writable({ write: (c, _e, d) => ((out += String(c)), d()) }),
        stderr: new Writable({ write: (c, _e, d) => ((err += String(c)), d()) }),
      }
      expect(await sessionsCommand(['gc', ...flags], io)).toBe(1)
      expect(err).toBe('loopclaw: loopclaw-b-g0: EACCES\n')
      if (flags.length > 0) expect(JSON.parse(out)).toMatchObject({ type: 'sessions.gc' })
      else expect(out).not.toContain('EACCES')
      if (flags.length === 0) expect(out).toContain('removed loopclaw-a-g0')
    }
  })
})
