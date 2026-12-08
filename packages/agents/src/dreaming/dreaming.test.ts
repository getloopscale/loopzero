import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  createDreaming,
  DREAM_DIARY_FILE,
  DreamingError,
  FALLBACK_DIARY_TEXT,
  jsonlTurnSource,
  type DreamingMemory,
  type DreamingModel,
  type DreamingModelAnswer,
  type DreamingOptions,
  type DreamRunReport,
} from '../dreaming-entry.js'

const NOW = Date.parse('2026-12-03T03:00:00.000Z')
const HOUR = 3_600_000
const SECRET = ['sk', 'live', 'abcdefghijklmnop0123456789'].join('-')

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dreaming-'))
  dirs.push(dir)
  return dir
}

interface Turn {
  readonly user: string
  readonly assistant?: string
  readonly hoursAgo: number
  readonly session: string
  readonly scope?: string
  readonly surface?: string
}

function writeTurns(file: string, turns: readonly Turn[]): void {
  writeFileSync(
    file,
    turns
      .map((turn) =>
        JSON.stringify({
          surface: turn.surface ?? 'telegram',
          sessionKey: turn.session,
          user: turn.user,
          assistant: turn.assistant ?? 'Noted.',
          at: new Date(NOW - turn.hoursAgo * HOUR).toISOString(),
          ...(turn.scope === undefined ? {} : { scope: turn.scope }),
        }),
      )
      .join('\n') + '\n',
  )
}

/** The owner talks about climbing in three sessions; a stranger and a scheduled run say other things. */
const TURNS: readonly Turn[] = [
  {
    user: 'I went bouldering at the climbing gym again tonight',
    hoursAgo: 70,
    session: 'a',
    scope: 'owner',
  },
  {
    user: 'Booked the climbing gym for Saturday bouldering',
    hoursAgo: 40,
    session: 'b',
    scope: 'owner',
  },
  { user: `my key is ${SECRET} keep it`, hoursAgo: 30, session: 'b', scope: 'owner' },
  { user: 'Climbing gym bouldering session was great', hoursAgo: 5, session: 'c', scope: 'owner' },
  { user: 'I love sailing on weekends', hoursAgo: 4, session: 'x', scope: 'telegram:stranger' },
  {
    user: 'Daily brief: sailing weather',
    hoursAgo: 3,
    session: 'cron',
    scope: 'owner',
    surface: 'cron',
  },
]

/** The owner's rows are trusted interactive turns; a cron surface is scheduled; anything else is untrusted. */
const classify: NonNullable<Parameters<typeof jsonlTurnSource>[0]['classify']> = (row) =>
  row.surface === 'cron'
    ? { origin: 'scheduled', trusted: true }
    : { origin: 'interactive', trusted: row.scope === 'owner' }

function memoryDouble(
  initial: readonly string[] = [],
): DreamingMemory & { readonly entries: Map<string, string> } {
  const entries = new Map(initial.map((text, index) => [`m${String(index)}`, text]))
  let next = initial.length
  return {
    entries,
    list: async () => [...entries].map(([id, text]) => ({ id, text })),
    add: async (text) => {
      const id = `m${String(next++)}`
      entries.set(id, text)
      return id
    },
    remove: async (id) => entries.delete(id),
  }
}

/** A scripted model: it records each prompt and answers with what the script returns for it. */
function scriptedModel(
  answer: (prompt: string) => DreamingModelAnswer | Promise<DreamingModelAnswer>,
): DreamingModel & { readonly prompts: string[] } {
  const prompts: string[] = []
  const model = async (prompt: string): Promise<DreamingModelAnswer> => {
    prompts.push(prompt)
    return answer(prompt)
  }
  return Object.assign(model, { prompts })
}

/** The excerpt ids the prompt shows, in order, read from its JSON block. */
function excerptIds(prompt: string): string[] {
  const json = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '{}'
  return (JSON.parse(json) as { excerpts: { id: string; text: string }[] }).excerpts.map(
    (excerpt) => excerpt.id,
  )
}

const climbingAnswer = (prompt: string): DreamingModelAnswer => {
  const ids = excerptIds(prompt)
  return {
    text: JSON.stringify({
      memories: [
        {
          text: 'The owner goes bouldering at a climbing gym.',
          evidence: ids.filter((_, i) => i !== 1),
          importance: 8,
        },
        { text: 'The owner booked the climbing gym once.', evidence: [ids[1]], importance: 3 },
        { text: 'The owner enjoys sailing.', evidence: ['turns:999'], importance: 6 },
        { text: `The owner's key is ${SECRET}`, evidence: ids, importance: 9 },
      ],
      diary: 'The gym kept coming back tonight: chalk, Saturday plans, a good session.',
    }),
    usage: { inputTokens: 900, outputTokens: 120, totalTokens: 1020 },
  }
}

function setup(extra: Partial<DreamingOptions> = {}, turns: readonly Turn[] = TURNS) {
  const dir = tempDir()
  const file = join(dir, 'turns.jsonl')
  writeTurns(file, turns)
  const memory = memoryDouble(['The owner lives in Lisbon.'])
  const model = scriptedModel(climbingAnswer)
  const reports: DreamRunReport[] = []
  const options: DreamingOptions = {
    dir: join(dir, 'dreams'),
    sources: [jsonlTurnSource({ file, classify })],
    memory,
    model,
    now: () => NOW,
    onRun: (report) => reports.push(report),
    write: () => undefined,
    ...extra,
  }
  return { dir, file, memory, model, options, reports, dreaming: createDreaming(options) }
}

describe('a dreaming run', () => {
  it('saves a memory the owner repeated across sessions, and nothing it said once, a stranger said, or a secret', async () => {
    const { memory, model, dreaming, options } = setup()
    const report = await dreaming.run()

    expect(report.status).toBe('ok')
    expect(report.promoted.map((entry) => entry.text)).toEqual([
      'The owner goes bouldering at a climbing gym.',
    ])
    expect(report.promoted[0]).toMatchObject({ traces: 3, sessions: 3, memoryId: 'm1' })
    expect([...memory.entries.values()]).toEqual([
      'The owner lives in Lisbon.',
      'The owner goes bouldering at a climbing gym.',
    ])
    expect(report.rejected).toEqual({ too_few_traces: 1, ungrounded: 1, secret: 1 })
    expect(report.excluded).toMatchObject({ untrusted: 1, origin: 1 })
    expect(report.tracesRead).toBe(6)
    expect(report.tracesUsed).toBe(4)
    expect(report.themes.map((theme) => theme.term)).toEqual(
      expect.arrayContaining(['climbing', 'gym', 'bouldering']),
    )
    expect(report.usage).toEqual({ inputTokens: 900, outputTokens: 120, totalTokens: 1020 })

    // What the model saw: the owner's turns only, the secret redacted, the saved memory listed.
    const prompt = model.prompts[0] ?? ''
    expect(prompt).not.toContain(SECRET)
    expect(prompt).toContain('[REDACTED]')
    expect(prompt).not.toContain('sailing')
    expect(prompt).toContain('The owner lives in Lisbon.')

    const diary = readFileSync(join(options.dir, DREAM_DIARY_FILE), 'utf8')
    expect(diary).toMatch(/^# Dream Diary\n/)
    expect(diary).toContain(`<!-- loopzero:dream:start run=${report.id} -->`)
    expect(diary).toContain('The gym kept coming back tonight')
    expect(diary).toContain('- Saved: 1')
    expect(diary).not.toContain(SECRET)
    expect(dreaming.diary()).toEqual([
      { runId: report.id, text: expect.stringContaining('The owner goes bouldering') },
    ])

    const status = await dreaming.status()
    expect(status.lastRun?.id).toBe(report.id)
    expect(status).toMatchObject({
      enabled: true,
      schedule: '0 3 * * *',
      running: false,
      model: true,
    })
  })

  it('previews without writing anything: no memory, no diary, no state', async () => {
    const { memory, dreaming, options } = setup()
    const report = await dreaming.run({ dryRun: true })
    expect(report).toMatchObject({ status: 'ok', dryRun: true })
    expect(report.promoted).toEqual([
      expect.objectContaining({
        text: 'The owner goes bouldering at a climbing gym.',
        memoryId: '',
      }),
    ])
    expect(report.diary).toContain('The gym kept coming back tonight')
    expect(memory.entries.size).toBe(1)
    expect(existsSync(join(options.dir, DREAM_DIARY_FILE))).toBe(false)
    expect(existsSync(join(options.dir, 'dreaming-state.json'))).toBe(false)
  })

  it('skips a run with nothing new since the last one, without a model call', async () => {
    const { model, dreaming } = setup()
    await dreaming.run()
    const again = await dreaming.run()
    expect(again).toMatchObject({
      status: 'skipped',
      reason: 'nothing new since the last run',
      promoted: [],
    })
    expect(model.prompts).toHaveLength(1)
  })

  it('is degraded when the model fails: a fallback diary entry, nothing saved, and the material is read again next time', async () => {
    let calls = 0
    const model = scriptedModel(() => {
      calls++
      if (calls === 1) throw new Error('provider unavailable')
      return { text: 'not json' }
    })
    const { memory, dreaming, options } = setup({ model })
    const first = await dreaming.run()
    expect(first).toMatchObject({
      status: 'degraded',
      reason: 'the model call failed: provider unavailable',
      promoted: [],
    })
    expect(readFileSync(join(options.dir, DREAM_DIARY_FILE), 'utf8')).toContain(FALLBACK_DIARY_TEXT)
    const second = await dreaming.run()
    expect(second).toMatchObject({
      status: 'degraded',
      reason: 'the model answer was not the agreed JSON',
    })
    expect(model.prompts).toHaveLength(2)
    expect(memory.entries.size).toBe(1)
    expect(dreaming.diary()).toHaveLength(2)
  })

  it('stops waiting for the model at timeoutMs and reports the run degraded', async () => {
    const model = scriptedModel(() => new Promise<DreamingModelAnswer>(() => undefined))
    const { dreaming } = setup({ model, timeoutMs: 1000 })
    const report = await dreaming.run()
    expect(report).toMatchObject({
      status: 'degraded',
      reason: 'the model call failed: the model did not answer within 1000 ms',
    })
  })

  it('is degraded with no model wired, and says so in the status', async () => {
    const { model: _unused, ...rest } = setup().options
    const dreaming = createDreaming(rest)
    expect(await dreaming.run()).toMatchObject({
      status: 'degraded',
      reason: 'no model is configured',
    })
    expect((await dreaming.status()).model).toBe(false)
  })

  it('skips when the window holds no trusted conversation', async () => {
    const { model, dreaming } = setup({}, [
      { user: 'hello there friend', hoursAgo: 1, session: 'x', scope: 'telegram:someone' },
    ])
    expect(await dreaming.run()).toMatchObject({
      status: 'skipped',
      reason: 'no trusted conversation in the lookback window',
    })
    expect(model.prompts).toHaveLength(0)
  })

  it('keeps what it saved before a memory save threw, so undo still reaches it', async () => {
    const memory = memoryDouble()
    const twoFacts = (prompt: string): DreamingModelAnswer => {
      const ids = excerptIds(prompt)
      return {
        text: JSON.stringify({
          memories: [
            { text: 'The owner goes bouldering at a climbing gym.', evidence: ids, importance: 9 },
            {
              text: 'The owner books the climbing gym for Saturday bouldering.',
              evidence: ids,
              importance: 5,
            },
          ],
          diary: 'Two thoughts.',
        }),
      }
    }
    let adds = 0
    const flaky: DreamingMemory = {
      ...memory,
      add: async (text) => {
        if (++adds === 2) throw new Error('disk full')
        return memory.add(text)
      },
    }
    const { dreaming } = setup({ memory: flaky, model: scriptedModel(twoFacts), maxPromotions: 5 })
    const report = await dreaming.run()
    expect(report).toMatchObject({ status: 'failed', error: 'saving a memory failed: disk full' })
    expect(report.promoted).toHaveLength(1)
    expect(await dreaming.undo()).toEqual({ runId: report.id, removed: 1, missing: 0 })
  })
})

describe('undo', () => {
  it('removes what a run saved and marks its diary entry, once', async () => {
    const { memory, dreaming, options } = setup()
    const report = await dreaming.run()
    expect(await dreaming.undo()).toEqual({ runId: report.id, removed: 1, missing: 0 })
    expect([...memory.entries.values()]).toEqual(['The owner lives in Lisbon.'])
    expect(readFileSync(join(options.dir, DREAM_DIARY_FILE), 'utf8')).toMatch(
      /- Undone 2026-12-03T03:00:00.000Z: removed 1 of 1 saved memories\.\n<!-- loopzero:dream:end -->/,
    )
    expect((await dreaming.status()).lastRun?.undoneAt).toBe('2026-12-03T03:00:00.000Z')
    await expect(dreaming.undo(report.id)).rejects.toMatchObject({
      code: 'DREAMING_NOTHING_TO_UNDO',
    })
    await expect(dreaming.undo()).rejects.toMatchObject({ code: 'DREAMING_NOTHING_TO_UNDO' })
    await expect(dreaming.undo('d-unknown')).rejects.toMatchObject({
      code: 'DREAMING_RUN_NOT_FOUND',
    })
  })

  it('counts a memory removed by hand since as missing', async () => {
    const { memory, dreaming } = setup()
    const report = await dreaming.run()
    memory.entries.delete(report.promoted[0]?.memoryId ?? '')
    expect(await dreaming.undo(report.id)).toEqual({ runId: report.id, removed: 0, missing: 1 })
  })
})

describe('the run lock', () => {
  it('refuses a second run while one is in progress', async () => {
    let release: (answer: DreamingModelAnswer) => void = (_answer) => undefined
    const model = scriptedModel(
      () => new Promise<DreamingModelAnswer>((resolve) => (release = resolve)),
    )
    const { dreaming } = setup({ model })
    const first = dreaming.run()
    await expect.poll(() => model.prompts.length).toBe(1)
    await expect(dreaming.run()).rejects.toMatchObject({ code: 'DREAMING_BUSY' })
    expect((await dreaming.status()).running).toBe(true)
    release({ text: '{"memories":[],"diary":"quiet"}' })
    expect((await first).status).toBe('ok')
  })

  it('refuses a run while a live process holds the lock file, and takes over a dead one’s', async () => {
    const { dreaming, options } = setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(options.dir, { recursive: true })
    const lock = join(options.dir, 'dreaming.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.ppid, at: NOW }))
    await expect(dreaming.run()).rejects.toBeInstanceOf(DreamingError)
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12345, at: NOW }))
    expect((await dreaming.run()).status).toBe('ok')
    expect(existsSync(lock)).toBe(false)
  })
})

describe('the schedule and the switch', () => {
  it('runs on an @every schedule once started, and not after stop', async () => {
    const { dreaming, reports } = setup(
      { schedule: '@every 1s', now: Date.now },
      TURNS.map((turn) => ({ ...turn, hoursAgo: turn.hoursAgo })),
    )
    await dreaming.start()
    expect((await dreaming.status()).nextRunAt).toBeGreaterThan(Date.now() - 100)
    await expect.poll(() => reports.length, { timeout: 5000 }).toBeGreaterThanOrEqual(1)
    expect(reports[0]?.trigger).toBe('schedule')
    await dreaming.stop()
    const count = reports.length
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(reports.length).toBe(count)
    expect((await dreaming.status()).nextRunAt).toBeUndefined()
  })

  it('registers a cron schedule with the SDK and reports its next run', async () => {
    const { dreaming } = setup({
      schedule: '0 3 * * *',
      timezone: 'Europe/Stockholm',
      now: Date.now,
    })
    await dreaming.start()
    try {
      const status = await dreaming.status()
      expect(status.timezone).toBe('Europe/Stockholm')
      expect(status.nextRunAt).toBeGreaterThan(Date.now())
      expect(status.nextRunAt).toBeLessThanOrEqual(Date.now() + 25 * HOUR)
    } finally {
      await dreaming.stop()
    }
  })

  it('stores the off switch, which a new instance keeps and which stops scheduled runs', async () => {
    const { dreaming, options, reports } = setup({ schedule: '@every 1s', now: Date.now })
    await dreaming.start()
    expect((await dreaming.setEnabled(false)).enabled).toBe(false)
    expect((await dreaming.status()).nextRunAt).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(reports).toHaveLength(0)
    await dreaming.stop()
    const again = createDreaming(options)
    expect((await again.status()).enabled).toBe(false)
    // A run asked for by hand still runs while scheduled runs are off.
    expect((await again.run({ trigger: 'command' })).trigger).toBe('command')
  })
})

describe('options and files', () => {
  it('refuses a bad schedule, a timezone on @every, and a bound out of range', () => {
    const { options } = setup()
    expect(() => createDreaming({ ...options, schedule: '61 * * * *' })).toThrow(
      /schedule "61 \* \* \* \*" is refused/,
    )
    expect(() => createDreaming({ ...options, schedule: '@every 1h', timezone: 'UTC' })).toThrow(
      DreamingError,
    )
    expect(() => createDreaming({ ...options, timezone: 'Mars/Base' })).toThrow(DreamingError)
    expect(() => createDreaming({ ...options, maxPromotions: 51 })).toThrow(
      'dreaming: maxPromotions must be a number from 0 to 50, got 51',
    )
  })

  it('refuses a state file it cannot parse, naming it', async () => {
    const { options } = setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(options.dir, { recursive: true })
    writeFileSync(join(options.dir, 'dreaming-state.json'), '{ torn')
    expect(() => createDreaming(options)).toThrow(/dreaming-state\.json cannot be read/)
  })

  it('keeps at most maxDiaryEntries entries, newest first, and the text around them', async () => {
    const turns = (n: number): Turn[] =>
      TURNS.map((turn) => ({ ...turn, hoursAgo: turn.hoursAgo - n * 0.01 }))
    const { dreaming, file, options } = setup({ maxDiaryEntries: 2 })
    const ids: string[] = []
    for (let n = 0; n < 3; n++) {
      writeTurns(file, turns(n))
      ids.push((await dreaming.run()).id)
    }
    expect(dreaming.diary().map((entry) => entry.runId)).toEqual([ids[2], ids[1]])
    expect(
      readFileSync(join(options.dir, DREAM_DIARY_FILE), 'utf8').startsWith('# Dream Diary\n'),
    ).toBe(true)
  })

  it('leaves a diary that is not valid UTF-8 unchanged and says so in the report', async () => {
    const { dreaming, options } = setup()
    const { mkdirSync } = await import('node:fs')
    mkdirSync(options.dir, { recursive: true })
    const bad = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a])
    writeFileSync(join(options.dir, DREAM_DIARY_FILE), bad)
    const report = await dreaming.run()
    expect(report.status).toBe('ok')
    expect(report.reason).toMatch(/the diary was left unchanged/)
    expect(readFileSync(join(options.dir, DREAM_DIARY_FILE)).equals(bad)).toBe(true)
  })

  it('applies the host redaction after the built-in one', async () => {
    const { model, dreaming } = setup({ redact: (text) => text.replaceAll('Saturday', '[HOST]') })
    await dreaming.run()
    expect(model.prompts[0]).toContain('[HOST]')
    expect(model.prompts[0]).not.toContain('Saturday')
  })
})

/** The owner corrected an old fact across three sessions: they live in Porto now, not Lisbon. */
const MOVED: readonly Turn[] = [
  { user: 'Correction: the owner lives in Porto now', hoursAgo: 30, session: 'p1', scope: 'owner' },
  {
    user: 'Remember the owner lives in Porto, not Lisbon',
    hoursAgo: 20,
    session: 'p2',
    scope: 'owner',
  },
  { user: 'Yes, the owner lives in Porto these days', hoursAgo: 10, session: 'p3', scope: 'owner' },
]

/** The saved memory ids the prompt shows, read from its JSON block. */
function savedIds(prompt: string): unknown[] {
  const json = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '{}'
  return (JSON.parse(json) as { savedMemories: unknown[] }).savedMemories
}

const movedAnswer = (prompt: string): DreamingModelAnswer => ({
  text: JSON.stringify({
    memories: [
      {
        text: 'The owner lives in Porto.',
        evidence: excerptIds(prompt),
        importance: 8,
        replaces: ['m0', 'm-unknown'],
      },
    ],
    diary: 'The owner moved.',
  }),
})

describe('a dreaming run that replaces obsolete memories', () => {
  it('keeps only the newer of two contradictory memories, and the report records the swap', async () => {
    const { memory, dreaming } = setup(
      { replaceObsolete: true, model: scriptedModel(movedAnswer) },
      MOVED,
    )
    const report = await dreaming.run()

    expect(report.status).toBe('ok')
    expect([...memory.entries.values()]).toEqual(['The owner lives in Porto.'])
    expect(report.promoted).toHaveLength(1)
    expect(report.promoted[0]).toMatchObject({
      text: 'The owner lives in Porto.',
      replaced: [{ memoryId: 'm0', text: 'The owner lives in Lisbon.' }],
    })
    expect(report.diary).toContain('replaces "The owner lives in Lisbon."')
  })

  it('shows the model each saved memory with its id, so it can name the one a fact replaces', async () => {
    const model = scriptedModel(movedAnswer)
    const { dreaming } = setup({ replaceObsolete: true, model }, MOVED)
    await dreaming.run()
    expect(savedIds(model.prompts[0] ?? '')).toEqual([
      { id: 'm0', text: 'The owner lives in Lisbon.' },
    ])
    expect(model.prompts[0]).toContain('"replaces"')
  })

  it('without replaceObsolete, adds the new memory and keeps the old one', async () => {
    const model = scriptedModel(movedAnswer)
    const { memory, dreaming } = setup({ model }, MOVED)
    const report = await dreaming.run()
    expect([...memory.entries.values()]).toEqual([
      'The owner lives in Lisbon.',
      'The owner lives in Porto.',
    ])
    expect(report.promoted[0]?.replaced).toBeUndefined()
    expect(savedIds(model.prompts[0] ?? '')).toEqual(['The owner lives in Lisbon.'])
  })

  it('undo brings the replaced memory back and removes the new one', async () => {
    const { memory, dreaming } = setup(
      { replaceObsolete: true, model: scriptedModel(movedAnswer) },
      MOVED,
    )
    await dreaming.run()
    const undone = await dreaming.undo()
    expect(undone).toMatchObject({ removed: 1, restored: 1 })
    expect([...memory.entries.values()]).toEqual(['The owner lives in Lisbon.'])
  })
})
