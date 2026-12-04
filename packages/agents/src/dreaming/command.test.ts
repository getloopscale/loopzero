import { describe, expect, it } from 'vitest'

import {
  answerDreamingCommand,
  type Dreaming,
  DREAMING_COMMAND_USAGE,
  DREAMING_OWNER_ONLY,
  DreamingError,
  type DreamingStatus,
  type DreamRunReport,
} from '../dreaming-entry.js'

const REPORT: DreamRunReport = {
  id: 'd-20261203-abcd1234',
  trigger: 'command',
  dryRun: false,
  status: 'ok',
  startedAt: '2026-12-03T03:00:00.000Z',
  durationMs: 12,
  tracesRead: 6,
  tracesUsed: 4,
  excluded: { untrusted: 1, origin: 1, duplicate: 0, overCap: 0 },
  themes: [],
  proposed: 3,
  promoted: [
    {
      text: 'The owner climbs.',
      score: 0.8,
      traces: 3,
      sessions: 2,
      days: 2,
      sources: [],
      memoryId: 'm1',
    },
  ],
  rejected: { single_session: 2 },
}

const STATUS: DreamingStatus = {
  enabled: true,
  schedule: '0 3 * * *',
  nextRunAt: Date.parse('2026-12-04T03:00:00.000Z'),
  running: false,
  model: true,
  diaryFile: '/state/memory/dreaming/DREAMS.md',
  lastRun: REPORT,
  recentRuns: [REPORT],
}

/** A dreaming double typed against the published interface, recording what it was asked. */
function dreamingDouble(
  overrides: Partial<Dreaming> = {},
): Dreaming & { readonly calls: unknown[][] } {
  const calls: unknown[][] = []
  return {
    calls,
    start: async () => undefined,
    stop: async () => undefined,
    status: async () => STATUS,
    run: async (options) => {
      calls.push(['run', options])
      return { ...REPORT, dryRun: options?.dryRun === true }
    },
    undo: async (runId) => {
      calls.push(['undo', runId])
      return { runId: runId ?? REPORT.id, removed: 1, missing: 0 }
    },
    setEnabled: async (enabled) => {
      calls.push(['setEnabled', enabled])
      return { ...STATUS, enabled }
    },
    diary: () => [{ runId: REPORT.id, text: '### entry\n\nA quiet night.' }],
    ...overrides,
  }
}

describe('/dreaming', () => {
  it('answers status to anyone, with the schedule, the next run and the last run', async () => {
    const text = await answerDreamingCommand(dreamingDouble(), 'status', false)
    expect(text).toContain('Dreaming is on: 0 3 * * *.')
    expect(text).toContain('Next run: 2026-12-04T03:00:00.000Z.')
    expect(text).toContain('saved 1; not saved: 2 single session.')
    expect(text).toContain('- The owner climbs.')
  })

  it('shows the usage for help, a bare /dreaming and an unknown word', async () => {
    const dreaming = dreamingDouble()
    expect(await answerDreamingCommand(dreaming, '', false)).toContain(DREAMING_COMMAND_USAGE)
    expect(await answerDreamingCommand(dreaming, 'help', false)).toContain('Dreaming is on')
    expect(await answerDreamingCommand(dreaming, 'sleep', true)).toBe(DREAMING_COMMAND_USAGE)
  })

  it('refuses every change to a caller who is not an owner, and asks the dreaming nothing', async () => {
    const dreaming = dreamingDouble()
    for (const word of ['on', 'off', 'run', 'preview', 'undo', 'diary'])
      expect(await answerDreamingCommand(dreaming, word, false)).toBe(DREAMING_OWNER_ONLY)
    expect(dreaming.calls).toEqual([])
  })

  it('switches, runs, previews and undoes for an owner', async () => {
    const dreaming = dreamingDouble()
    expect(await answerDreamingCommand(dreaming, 'OFF', true)).toMatch(
      /^Dreaming disabled\.\nDreaming is off/,
    )
    expect(await answerDreamingCommand(dreaming, 'preview', true)).toContain('(preview): ok')
    expect(await answerDreamingCommand(dreaming, 'run', true)).toContain('saved 1')
    expect(await answerDreamingCommand(dreaming, 'undo d-7', true)).toBe(
      'Undid run d-7: removed 1 memories.',
    )
    expect(await answerDreamingCommand(dreaming, 'diary', true)).toContain('A quiet night.')
    expect(dreaming.calls).toEqual([
      ['setEnabled', false],
      ['run', { dryRun: true, trigger: 'command' }],
      ['run', { dryRun: false, trigger: 'command' }],
      ['undo', 'd-7'],
    ])
  })

  it('answers a refusal of the dreaming as text and lets any other failure through', async () => {
    const busy = dreamingDouble({
      run: async () =>
        Promise.reject(
          new DreamingError('DREAMING_BUSY', 'dreaming: a run is already in progress'),
        ),
    })
    expect(await answerDreamingCommand(busy, 'run', true)).toBe(
      'dreaming: a run is already in progress',
    )
    const broken = dreamingDouble({ undo: async () => Promise.reject(new Error('disk on fire')) })
    await expect(answerDreamingCommand(broken, 'undo', true)).rejects.toThrow('disk on fire')
  })
})
