import type { Dreaming, DreamingStatus } from './dreaming.js'
import { DreamingError } from './errors.js'
import type { DreamRunReport } from './report.js'

/** What `/dreaming` answers to an unknown word, and to `help`. */
export const DREAMING_COMMAND_USAGE = [
  'Usage: /dreaming status | on | off | run | preview | undo [run] | diary',
  '- status: whether dreaming is on, when it runs next, and how the last run went',
  '- on, off: turn the scheduled runs on or off (owner only)',
  '- run: dream now; preview: dream without saving or writing anything (owner only)',
  '- undo: remove what the newest run saved, or the run you name (owner only)',
  '- diary: the newest Dream Diary entries (owner only)',
  'Each run reads the recent conversations, saves only memories that recur across sessions, and writes one diary entry.',
].join('\n')

/** What a caller who may not change dreaming is told. */
export const DREAMING_OWNER_ONLY = 'Only an owner can do that, in a direct message.'

/** A run in one line: its id, outcome, and what it saved and left out. */
export function describeDreamRunBrief(report: DreamRunReport): string {
  const reason = report.reason ?? report.error
  const left = Object.entries(report.rejected)
    .map(([why, count]) => [String(count), why.replace(/_/g, ' ')].join(' '))
    .join(', ')
  const preview = report.dryRun ? ' (preview)' : ''
  const why = reason === undefined ? '' : ` (${reason})`
  const notSaved = left === '' ? '' : `; not saved: ${left}`
  return [
    `Run ${report.id}${preview}: ${report.status}${why}.`,
    `Read ${String(report.tracesUsed)} of ${String(report.tracesRead)} turns; ${report.dryRun ? 'would save' : 'saved'} ${String(report.promoted.length)}${notSaved}.`,
    ...report.promoted.map((entry) => `- ${entry.text}`),
    ...(report.undoneAt === undefined ? [] : [`Undone ${report.undoneAt}.`]),
  ].join('\n')
}

/** The status in a few lines, times in ISO 8601 UTC. */
export function describeDreamingStatus(status: DreamingStatus): string {
  return [
    `Dreaming is ${status.enabled ? 'on' : 'off'}: ${status.schedule}${status.timezone === undefined ? '' : ' (' + status.timezone + ')'}.`,
    status.nextRunAt === undefined
      ? 'No run is scheduled.'
      : `Next run: ${new Date(status.nextRunAt).toISOString()}.`,
    ...(status.model ? [] : ['No model is wired: runs only write a fallback diary entry.']),
    ...(status.running ? ['A run is in progress.'] : []),
    status.lastRun === undefined ? 'No run yet.' : `Last: ${describeDreamRunBrief(status.lastRun)}`,
  ].join('\n')
}

/**
 * The answer to `/dreaming <arg>` (OpenClaw's `/dreaming status|on|off|help`, plus `run`, `preview`,
 * `undo` and `diary`). `mayChange` says whether the caller is an owner in a direct message: every
 * word but `status` and `help` needs it. A refusal of the dreaming (busy, nothing to undo) is
 * answered as text; any other failure is thrown.
 */
export async function answerDreamingCommand(
  dreaming: Dreaming,
  arg: string,
  mayChange: boolean,
): Promise<string> {
  const [word = '', ...rest] = arg.trim().split(/\s+/)
  const choice = word.toLowerCase()
  if (choice === '' || choice === 'help')
    return `${DREAMING_COMMAND_USAGE}\n\n${describeDreamingStatus(await dreaming.status())}`
  if (choice === 'status') return describeDreamingStatus(await dreaming.status())
  if (!['on', 'off', 'run', 'preview', 'undo', 'diary'].includes(choice))
    return DREAMING_COMMAND_USAGE
  if (!mayChange) return DREAMING_OWNER_ONLY
  try {
    if (choice === 'on' || choice === 'off') {
      const status = await dreaming.setEnabled(choice === 'on')
      return `Dreaming ${choice === 'on' ? 'enabled' : 'disabled'}.\n${describeDreamingStatus(status)}`
    }
    if (choice === 'run' || choice === 'preview')
      return describeDreamRunBrief(
        await dreaming.run({ dryRun: choice === 'preview', trigger: 'command' }),
      )
    if (choice === 'undo') {
      const undone = await dreaming.undo(rest[0])
      const gone = undone.missing === 0 ? '' : `, ${String(undone.missing)} were already gone`
      return `Undid run ${undone.runId}: removed ${String(undone.removed)} memories${gone}.`
    }
    const entries = dreaming.diary(3)
    return entries.length === 0
      ? 'The Dream Diary is empty.'
      : entries.map((entry) => entry.text).join('\n\n')
  } catch (error) {
    if (error instanceof DreamingError && error.code !== 'DREAMING_STATE_UNREADABLE')
      return error.message
    throw error
  }
}
