/* eslint-disable security/detect-non-literal-fs-filename -- every path here is the diary or its temporary sibling, under the dreaming `dir` the operator configured */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import type { DreamRunReport } from './report.js'

/** The diary file's name in the dreaming directory, as OpenClaw names it. */
export const DREAM_DIARY_FILE = 'DREAMS.md'

/** What a run writes when the model gave it nothing to tell: a visible trace that it ran. */
export const FALLBACK_DIARY_TEXT =
  'A memory trace surfaced, but the details were unavailable in this run.'

const HEADER = '# Dream Diary\n'
const START = (id: string): string => `<!-- loopzero:dream:start run=${id} -->`
const END = '<!-- loopzero:dream:end -->'
const BLOCK =
  /<!-- loopzero:dream:start run=([A-Za-z0-9-]+) -->\n([\s\S]*?)\n<!-- loopzero:dream:end -->/g

/** One diary entry as the operator reads it. */
export interface DreamDiaryEntry {
  readonly runId: string
  /** The entry's markdown, markers left out. */
  readonly text: string
}

/** Write `text` to `file` atomically: a sibling temporary file renamed over it, private when new. */
export function writeFileAtomic(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${String(process.pid)}.tmp`
  writeFileSync(temporary, text, { mode: 0o600 })
  renameSync(temporary, file)
}

/** The diary's text, or `undefined` when it is absent; throws when it is not valid UTF-8. */
function readDiary(file: string): string | undefined {
  if (!existsSync(file)) return undefined
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))
}

/** The markdown of one run's entry. */
/** `; replaces "<old text>"` for each memory a promotion replaced. */
function replacements(entry: DreamRunReport['promoted'][number]): string {
  return (entry.replaced ?? []).map((old) => '; replaces "' + old.text + '"').join('')
}

export function renderDiaryEntry(report: DreamRunReport, narrative: string): string {
  const lines = [`### ${report.startedAt} (run ${report.id})`, '', narrative, '']
  if (report.promoted.length === 0) lines.push('- Saved: nothing')
  else {
    lines.push(`- Saved: ${String(report.promoted.length)}`)
    for (const entry of report.promoted)
      lines.push(
        `  - ${entry.text} (score ${entry.score.toFixed(2)}; ${String(entry.traces)} traces, ${String(entry.sessions)} sessions)${replacements(entry)}`,
      )
  }
  if (report.themes.length > 0)
    lines.push(
      `- Recurring: ${report.themes
        .slice(0, 6)
        .map((theme) => `${theme.term} (${String(theme.sessions)} sessions)`)
        .join(', ')}`,
    )
  const rejected = Object.entries(report.rejected)
  if (rejected.length > 0)
    lines.push(
      `- Not saved: ${rejected.map(([why, count]) => [String(count), why.replace(/_/g, ' ')].join(' ')).join(', ')}`,
    )
  if (report.status === 'degraded') lines.push(`- Degraded: ${report.reason ?? 'no model answer'}`)
  return lines.join('\n')
}

/**
 * Put one run's entry at the top of the diary, keeping at most `maxEntries` entries (the oldest go).
 * Text outside the managed entries is kept as it was.
 */
export function appendDiaryEntry(
  file: string,
  runId: string,
  entry: string,
  maxEntries: number,
): void {
  const current = readDiary(file) ?? HEADER
  const blocks = [...current.matchAll(BLOCK)]
  const head = blocks.length === 0 ? current : current.slice(0, blocks[0]?.index ?? 0)
  const kept = blocks.slice(0, Math.max(0, maxEntries - 1)).map((block) => block[0])
  const tail =
    blocks.length === 0
      ? ''
      : current.slice((blocks.at(-1)?.index ?? 0) + (blocks.at(-1)?.[0].length ?? 0))
  const body = [`${START(runId)}\n${entry}\n${END}`, ...kept].join('\n\n')
  const rest = tail.trim() === '' ? '' : `\n${tail.trim()}\n`
  writeFileAtomic(file, `${head.trimEnd()}\n\n${body}\n${rest}`)
}

/** Add a line to one run's entry (its undo); false when the diary holds no entry for it. */
export function annotateDiaryEntry(file: string, runId: string, line: string): boolean {
  const current = readDiary(file)
  if (current === undefined) return false
  const start = current.indexOf(START(runId))
  if (start < 0) return false
  const end = current.indexOf(END, start)
  if (end < 0) return false
  writeFileAtomic(file, `${current.slice(0, end)}${line}\n${current.slice(end)}`)
  return true
}

/** The newest `limit` entries, newest first. */
export function readDiaryEntries(file: string, limit: number): DreamDiaryEntry[] {
  const current = readDiary(file)
  if (current === undefined) return []
  return [...current.matchAll(BLOCK)]
    .slice(0, limit)
    .map((block) => ({ runId: block[1], text: block[2] }))
}
