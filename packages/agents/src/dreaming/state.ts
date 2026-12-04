import { closeSync, existsSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'

import { writeFileAtomic } from './diary.js'
import { DreamingError } from './errors.js'
import type { DreamRunReport } from './report.js'

/** What `dreaming-state.json` keeps between runs and restarts. */
export interface DreamState {
  readonly version: 1
  readonly enabled?: boolean
  /** The newest trace time a finished (`ok`) run read: a run with nothing newer is skipped. */
  readonly checkpoint?: string
  readonly runs: readonly DreamRunReport[]
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** The state in `file`, empty when absent; `DREAMING_STATE_UNREADABLE` when it cannot be parsed. */
export function readState(file: string): DreamState {
  if (!existsSync(file)) return { version: 1, runs: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<DreamState>
    if (parsed.version !== 1 || !Array.isArray(parsed.runs))
      throw new Error('not a version 1 dreaming state')
    return parsed as DreamState
  } catch (error) {
    throw new DreamingError(
      'DREAMING_STATE_UNREADABLE',
      `dreaming: ${file} cannot be read (${errorText(error)}); move it aside to start over`,
      { cause: error },
    )
  }
}

/** Read, change and write the state atomically. */
export function updateState(file: string, change: (state: DreamState) => DreamState): void {
  writeFileAtomic(file, `${JSON.stringify(change(readState(file)), null, 2)}\n`)
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** The lock's holder, or an empty holder when the file is torn (a crash mid-write): stale. */
function lockHolder(file: string): { pid?: unknown; at?: unknown } {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; at?: unknown }
  } catch {
    return {}
  }
}

/**
 * Take the cross-process run lock: a file created exclusively, holding the owner's pid. A lock whose
 * process is gone, or older than `staleMs`, is taken over. `false` while a live process holds it.
 */
export function takeLock(file: string, now: number, staleMs: number): boolean {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, 'wx', 0o600)
      writeSync(fd, JSON.stringify({ pid: process.pid, at: now }))
      closeSync(fd)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const holder = lockHolder(file)
      const stale =
        typeof holder.pid !== 'number' ||
        typeof holder.at !== 'number' ||
        !processAlive(holder.pid) ||
        now - holder.at > staleMs
      if (!stale) return false
      rmSync(file, { force: true })
    }
  }
  return false
}

/** Give the lock back. */
export function releaseLock(file: string): void {
  rmSync(file, { force: true })
}
