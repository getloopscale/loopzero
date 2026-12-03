import { rmSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createKnowledgeChatScribe,
  createMeetingNotesScribe,
  KnowledgeDocumentScribeError,
  knowledgeMailInput,
  type KnowledgeChatMessage,
} from '../../src/knowledge/knowledge-document-scribes.js'
import type {
  KnowledgeDocumentExtractionInput,
  KnowledgeExtractionInput,
} from '../../src/knowledge/knowledge-extractor.js'
import {
  KnowledgeScribeConfigError,
  type KnowledgeScribe,
  type ScribeAdmission,
} from '../../src/knowledge/knowledge-scribe.js'
import { KnowledgeInputError } from '../../src/knowledge/knowledge-types.js'

type Observed = KnowledgeExtractionInput | KnowledgeDocumentExtractionInput

/** A scribe that records what it is handed and answers `admit`. */
function recordingScribe(
  admit: (input: Observed) => ScribeAdmission = () => 'queued',
): Pick<KnowledgeScribe, 'observe'> & { seen: KnowledgeDocumentExtractionInput[] } {
  const seen: KnowledgeDocumentExtractionInput[] = []
  return {
    seen,
    observe: (input) => {
      if ('documents' in input) seen.push(input)
      return admit(input)
    },
  }
}

describe('knowledgeMailInput', () => {
  it('reads one mail as one document carrying its sender, subject and body, sourced as that mail', () => {
    const input = knowledgeMailInput({
      messageId: ' m-1@outside.test ',
      from: 'bruno@outside.test',
      fromName: 'Bruno Lima',
      subject: 'Renewal',
      receivedAt: 5,
      text: 'Acme signed.',
    })

    expect(input.conversationId).toBe('mail:m-1@outside.test')
    expect(input.documents).toEqual([
      {
        origin: {
          kind: 'mail',
          messageId: 'm-1@outside.test',
          from: 'bruno@outside.test',
          subject: 'Renewal',
          receivedAt: 5,
        },
        text: 'From: Bruno Lima <bruno@outside.test>\nSubject: Renewal\n\nAcme signed.',
      },
    ])
  })

  it('leaves a mail with no body empty, so the scribe reads nothing of it', () => {
    const input = knowledgeMailInput({
      messageId: 'm-2',
      from: 'a@b.test',
      subject: 'Hello',
      receivedAt: 1,
      text: '   ',
    })

    expect(input.documents[0]?.text).toBe('')
  })

  it('refuses a mail without a Message-ID or a sender', () => {
    expect(() =>
      knowledgeMailInput({ messageId: '', from: 'a@b.test', receivedAt: 1, text: 'x' }),
    ).toThrow(KnowledgeInputError)
    expect(() =>
      knowledgeMailInput({ messageId: 'm', from: ' ', receivedAt: 1, text: 'x' }),
    ).toThrow(/has no sender/)
  })
})

describe('createKnowledgeChatScribe', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const message = (
    n: number,
    channelId = 'C1',
    text = `message number ${String(n)}`,
  ): KnowledgeChatMessage => ({
    platform: 'slack',
    channelId,
    messageId: `${String(n)}.0`,
    author: `U${String(n)}`,
    postedAt: n,
    text,
  })

  it('hands a channel window over once it holds maxMessages messages, each message its own document', () => {
    const scribe = recordingScribe()
    const chat = createKnowledgeChatScribe({ scribe, maxMessages: 3 })

    chat.observe(message(1))
    chat.observe(message(2))
    expect(scribe.seen).toHaveLength(0)
    chat.observe(message(3))

    expect(scribe.seen).toHaveLength(1)
    expect(scribe.seen[0]?.conversationId).toBe('chat:slack:C1:1.0')
    expect(scribe.seen[0]?.documents.map((d) => d.origin)).toEqual(
      [1, 2, 3].map((n) => ({
        kind: 'chat',
        platform: 'slack',
        channelId: 'C1',
        messageId: `${String(n)}.0`,
        author: `U${String(n)}`,
        postedAt: n,
      })),
    )
    expect(chat.pending()).toBe(0)
  })

  it('hands a window over when its channel has been quiet for idleMs, and keeps channels apart', () => {
    const scribe = recordingScribe()
    const chat = createKnowledgeChatScribe({ scribe, idleMs: 1_000 })

    chat.observe(message(1, 'C1'))
    chat.observe(message(2, 'C2'))
    vi.advanceTimersByTime(999)
    expect(scribe.seen).toHaveLength(0)
    vi.advanceTimersByTime(1)

    expect(scribe.seen.map((s) => s.conversationId).sort((a, b) => a.localeCompare(b))).toEqual([
      'chat:slack:C1:1.0',
      'chat:slack:C2:2.0',
    ])
  })

  it('hands a window over once it holds maxChars characters', () => {
    const scribe = recordingScribe()
    const chat = createKnowledgeChatScribe({ scribe, maxChars: 20 })

    chat.observe(message(1, 'C1', 'twelve chars'))
    chat.observe(message(2, 'C1', 'twelve again'))

    expect(scribe.seen).toHaveLength(1)
  })

  it('ignores a message with no text, reports each admission, and hands over what is open on close', () => {
    const scribe = recordingScribe(() => 'budget_exhausted')
    const admissions: string[] = []
    const chat = createKnowledgeChatScribe({
      scribe,
      onAdmission: (admission) => admissions.push(admission),
    })

    chat.observe(message(1, 'C1', '   '))
    expect(chat.pending()).toBe(0)
    chat.observe(message(2))
    chat.close()

    expect(admissions).toEqual(['budget_exhausted'])
    expect(() => chat.observe(message(3))).toThrow(KnowledgeInputError)
  })

  it('refuses a bound that is not a positive integer', () => {
    expect(() => createKnowledgeChatScribe({ scribe: recordingScribe(), maxMessages: 0 })).toThrow(
      KnowledgeScribeConfigError,
    )
  })
})

describe('createMeetingNotesScribe', () => {
  let root: string
  let notes: string
  let stateFile: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'meeting-notes-'))
    notes = join(root, 'notes')
    stateFile = join(root, 'state', 'seen.json')
    await mkdir(join(notes, '2026', 'december'), { recursive: true })
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const notesScribe = (scribe: Pick<KnowledgeScribe, 'observe'>, maxFileBytes?: number) =>
    createMeetingNotesScribe({
      directory: notes,
      stateFile,
      scribe,
      onError: (error) => {
        throw error
      },
      ...(maxFileBytes === undefined ? {} : { maxFileBytes }),
    })

  it('hands every transcript over once, sourced as meeting notes with its title, and remembers it across restarts', async () => {
    await writeFile(
      join(notes, '2026', 'december', 'standup.md'),
      '# Weekly standup\n\nAna: the billing move is done.\n',
    )
    await writeFile(join(notes, 'call.txt'), 'Bruno: Acme renews in January.\n')
    await writeFile(join(notes, 'slides.pdf'), 'not a transcript')
    await writeFile(join(notes, '.draft.md'), 'hidden')
    const scribe = recordingScribe()

    const first = await notesScribe(scribe).scan()
    const again = await notesScribe(scribe).scan()

    expect(first.queued).toEqual(['2026/december/standup.md', 'call.txt'])
    expect(again).toEqual({
      queued: [],
      unchanged: ['2026/december/standup.md', 'call.txt'],
      refused: [],
    })
    expect(scribe.seen).toHaveLength(2)
    expect(scribe.seen[0]?.conversationId).toBe('meeting-notes:2026/december/standup.md')
    expect(scribe.seen[0]?.documents[0]?.origin).toMatchObject({
      kind: 'meeting-notes',
      path: '2026/december/standup.md',
      title: 'Weekly standup',
    })
    expect(scribe.seen[1]?.documents[0]?.origin).toMatchObject({ title: 'call' })
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600)
  })

  it('hands a transcript over again when its content changes', async () => {
    const file = join(notes, 'call.md')
    await writeFile(file, 'first version of the notes')
    const scribe = recordingScribe()
    const watcher = notesScribe(scribe)
    await watcher.scan()

    await writeFile(file, 'second version of the notes')
    const second = await watcher.scan()

    expect(second.queued).toEqual(['call.md'])
    expect(scribe.seen.map((s) => s.documents[0]?.text)).toEqual([
      'first version of the notes',
      'second version of the notes',
    ])
  })

  it('tries a transcript the scribe refused again on the next scan', async () => {
    await writeFile(join(notes, 'call.md'), 'the notes')
    let admission: ScribeAdmission = 'budget_exhausted'
    const watcher = notesScribe(recordingScribe(() => admission))

    const refused = await watcher.scan()
    admission = 'queued'
    const retried = await watcher.scan()

    expect(refused.refused).toEqual([{ path: 'call.md', reason: 'budget_exhausted' }])
    expect(retried.queued).toEqual(['call.md'])
  })

  it('leaves a file over maxFileBytes and a symbolic link unread', async () => {
    await writeFile(join(notes, 'huge.md'), 'x'.repeat(100))
    await writeFile(join(root, 'outside.md'), 'a file outside the watched folder')
    await symlink(join(root, 'outside.md'), join(notes, 'link.md'))
    const scribe = recordingScribe()

    const scan = await notesScribe(scribe, 50).scan()

    expect(scan.refused).toEqual([{ path: 'huge.md', reason: 'too_large' }])
    expect(scribe.seen).toHaveLength(0)
  })

  it('rejects a scan with a typed error when the folder is missing or the state file is not its own', async () => {
    await expect(
      createMeetingNotesScribe({
        directory: join(root, 'missing'),
        stateFile,
        scribe: recordingScribe(),
        onError: () => undefined,
      }).scan(),
    ).rejects.toThrow(KnowledgeDocumentScribeError)
    await mkdir(join(root, 'state'), { recursive: true })
    await writeFile(stateFile, '{"format":"something-else","files":{}}')
    await expect(notesScribe(recordingScribe()).scan()).rejects.toThrow(
      /move it away to start over/,
    )
    expect(await readFile(stateFile, 'utf8')).toContain('something-else')
  })

  it('scans on an interval once started, reporting a failed scan and going on', async () => {
    const errors: unknown[] = []
    const scribe = recordingScribe()
    const watcher = createMeetingNotesScribe({
      directory: notes,
      stateFile,
      scribe,
      onError: (error) => errors.push(error),
    })

    watcher.start(20)
    await writeFile(join(notes, 'late.md'), 'notes dropped after the start')
    await vi.waitFor(() => {
      expect(scribe.seen).toHaveLength(1)
    })
    await rm(notes, { recursive: true, force: true })
    await vi.waitFor(() => {
      expect(errors[0]).toBeInstanceOf(KnowledgeDocumentScribeError)
    })
    await watcher.stop()
  })

  it('skips a transcript deleted between the listing and its read, and hands the rest over', async () => {
    await writeFile(join(notes, '2026', 'december', 'standup.md'), '# Standup\n')
    await writeFile(join(notes, 'call.txt'), 'Bruno: Acme renews in January.\n')
    // Handing the first file over deletes the second, which the scan has already listed.
    const deleting = recordingScribe(() => {
      rmSync(join(notes, 'call.txt'), { force: true })
      return 'queued'
    })

    const result = await notesScribe(deleting).scan()

    expect(result).toEqual({ queued: ['2026/december/standup.md'], unchanged: [], refused: [] })
  })

  it.skipIf(process.getuid?.() === 0)(
    'rejects with KnowledgeDocumentScribeError when the state file cannot be written',
    async () => {
      await writeFile(join(notes, 'call.txt'), 'Bruno: Acme renews in January.\n')
      // The state folder exists and is readable, so the read finds no state; only the write fails.
      await mkdir(join(root, 'state'), { mode: 0o500 })

      const error = await notesScribe(recordingScribe())
        .scan()
        .catch((e: unknown) => e)

      expect(error).toBeInstanceOf(KnowledgeDocumentScribeError)
      expect((error as Error).message).toContain('the state file cannot be written')
      expect((error as Error).cause).toMatchObject({ code: 'EACCES' })
    },
  )

  it.skipIf(process.getuid?.() === 0)(
    'rejects with KnowledgeDocumentScribeError naming a transcript it cannot read',
    async () => {
      const locked = join(notes, 'locked.md')
      await writeFile(locked, '# Locked\n')
      await chmod(locked, 0o000)

      const error = await notesScribe(recordingScribe())
        .scan()
        .catch((e: unknown) => e)

      expect(error).toBeInstanceOf(KnowledgeDocumentScribeError)
      expect((error as Error).message).toContain(locked)
      expect((error as Error).cause).toMatchObject({ code: 'EACCES' })
    },
  )
})
