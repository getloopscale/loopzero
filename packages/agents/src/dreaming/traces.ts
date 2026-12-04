import { existsSync, readFileSync } from 'node:fs'

/**
 * Where a piece of past conversation came from. Only `interactive` material from a trusted sender
 * reaches the model: a scheduled run, a heartbeat or a subagent did not hear the owner say anything.
 */
export type DreamTraceOrigin = 'interactive' | 'scheduled' | 'heartbeat' | 'subagent' | 'system'

/** One piece of past conversation a dream may learn from. */
export interface DreamTrace {
  /** Unique within one read of the sources. */
  readonly id: string
  readonly text: string
  /** ISO 8601. */
  readonly at: string
  /** The conversation it belongs to: two traces of one session are one recurrence, not two. */
  readonly session: string
  readonly origin: DreamTraceOrigin
  /**
   * `false` for material whose sender is not the owner or is unknown. It never reaches the model
   * and never backs a memory, whatever its origin.
   */
  readonly trusted: boolean
  /** Where the trace was read, for the run report: `<file>#L<line>`. */
  readonly source: string
}

/** A store of past conversations the dream reads. */
export interface DreamingSource {
  readonly name: string
  /** The traces at or after `since`, oldest first. */
  read(since: Date): Promise<readonly DreamTrace[]> | readonly DreamTrace[]
}

/** How a JSONL row is classified, or `undefined` to skip it. */
export interface DreamRowClass {
  readonly origin: DreamTraceOrigin
  readonly trusted: boolean
}

/** One parsed row of a turn log, as {@link jsonlTurnSource} reads it. */
export interface DreamTurnRow {
  readonly user?: unknown
  readonly assistant?: unknown
  readonly at?: unknown
  readonly sessionKey?: unknown
  readonly surface?: unknown
  readonly [field: string]: unknown
}

export interface JsonlTurnSourceOptions {
  /** A file of one JSON object per line: `{ user, assistant, at, sessionKey, surface, ... }`. */
  readonly file: string
  readonly name?: string
  /**
   * Classifies each row. The default trusts nothing: a host that knows which rows are the owner's
   * says so here, because a row nobody vouched for must never become a memory.
   */
  readonly classify?: (row: DreamTurnRow) => DreamRowClass | undefined
}

const untrusted = (): DreamRowClass => ({ origin: 'interactive', trusted: false })

/**
 * A turn log as a dreaming source: each row gives one trace holding what the user said and what the
 * assistant answered. A torn or unparsable line is skipped; a missing file reads as empty.
 */
export function jsonlTurnSource(options: JsonlTurnSourceOptions): DreamingSource {
  const classify = options.classify ?? untrusted
  const name = options.name ?? 'turns'
  return {
    name,
    read(since) {
      if (!existsSync(options.file)) return []
      const traces: DreamTrace[] = []
      const lines = readFileSync(options.file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (line.trim() === '') return
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          return
        }
        if (typeof parsed !== 'object' || parsed === null) return
        const row = parsed as DreamTurnRow
        const { user, assistant, at } = row
        if (typeof user !== 'string' || typeof at !== 'string') return
        const time = Date.parse(at)
        if (Number.isNaN(time) || time < since.getTime()) return
        const kind = classify(row)
        if (kind === undefined) return
        const answer = typeof assistant === 'string' ? assistant : ''
        traces.push({
          id: `${name}:${String(index + 1)}`,
          text: answer === '' ? `User: ${user}` : `User: ${user}\nAssistant: ${answer}`,
          at: new Date(time).toISOString(),
          session: `${typeof row.surface === 'string' ? row.surface : 'unknown'}/${typeof row.sessionKey === 'string' ? row.sessionKey : 'unknown'}`,
          origin: kind.origin,
          trusted: kind.trusted,
          source: `${options.file}#L${String(index + 1)}`,
        })
      })
      return traces
    },
  }
}
