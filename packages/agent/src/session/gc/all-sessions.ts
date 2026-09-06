import { basename } from 'node:path'

import { transcriptPath, transcriptRoot } from '@getloopscale/loopzero-agents/persistence'

import { classifyEntry, type ArtifactKind } from '../artifacts.js'
/**
 * The GC's own verdict vocabulary.
 *
 * Moved here from `liveness-oracle.ts` when that file was deleted in favour of `classifyProjects`
 * from `@getloopscale/loopzero-agents/session`. The ALGORITHM was absorbed; this TYPE was not, and should not be:
 * it is a discriminated union that guarantees a `cwd` on ALIVE, which is what lets `resolveGuards`
 * consult the registry and the pointer without a null check on every line. The framework's
 * `LivenessVerdict` carries `cwd` as optional because `undetermined` has none — correct there,
 * weaker here. The adapter that bridges the two lives at the seam, in `filesystem.ts`.
 */
export type Liveness =
  | { state: 'ALIVE'; cwd: string }
  | { state: 'DEAD'; cwd?: string }
  | { state: 'UNDETERMINED'; reason: string }

const FLOOR_DAYS = 1

const KEEP_PER_PROJECT = 10

const DEFAULT_WINDOW_DAYS = 30

export interface ProjectEntry {
  name: string
  isDirectory: boolean
  /** B-020 — `undefined` when the entry could not be stat-ed. An entry with no age is never collected. */
  mtimeMs: number | undefined
}

interface RegistryEntry {
  agentId: string
  archived?: boolean
  lastModified?: number
}

export type CollectableKind = ArtifactKind | 'registry'

interface AllCandidate {
  project: string
  kind: CollectableKind
  target: string
  id?: string
  ageDays: number
  inRegistry?: boolean
}

export interface AllPlan {
  candidates: AllCandidate[]
  kept: string[]
  touchedProjects: string[]
  liveCwds: string[]
  totalByKind: Record<CollectableKind, number>
  errors: string[]
}

export interface PlanAllOptions {
  projectsRoot: string
  now?: () => number
  keepLast?: number
  maxAgeDays?: number
  listProjects: () => string[]
  listProject: (project: string) => ProjectEntry[]
  classify: (project: string) => Liveness
  listRegistry: (cwd: string) => Promise<RegistryEntry[]>
  hasLiveWriter: (transcriptPath: string) => boolean
  readPointer: (cwd: string) => string | undefined
}

interface ApplyAllOptions {
  apply?: boolean
  unlink: (path: string) => Promise<void>
  rmdir: (path: string) => Promise<void>
  deleteAgent: (id: string) => Promise<void>
  readPointer: (cwd: string) => string | undefined
  // B-021 — REQUIRED, matching the sibling PlanAllOptions. Optional made the apply-phase TOCTOU
  // backstop opt-in, and backstopRefusal returned undefined outright when it was absent.
  hasLiveWriter: (transcriptPath: string) => boolean
  listProject?: (project: string) => ProjectEntry[]
}

export interface AllResult {
  dryRun: boolean
  removed: string[]
  errors: string[]
}

function transcriptId(name: string): string {
  return name.slice(0, -'.jsonl'.length)
}

/**
 * The suffix a lock adds to the transcript it guards. One definition, because the plan phase and the
 * apply phase both strip it and a divergence between them would let the apply phase delete a lock
 * whose transcript the plan phase believed was still on disk (B-020).
 */
const LOCK_SUFFIX = /\.jsonl(\.writer)?\.lock$/

function lockId(name: string): string {
  return name.replace(LOCK_SUFFIX, '')
}

function empty(): Record<CollectableKind, number> {
  return { transcript: 0, 'lock-file': 0, 'lock-directory': 0, tmp: 0, registry: 0 }
}

/**
 * Either the guards, or WHICH read failed.
 *
 * B-143 moved the pointer read inside the guard that already wrapped the registry read, and left the
 * caller reporting `registry unavailable` for both. A widened catch with an unwidened message sends
 * the operator to the wrong file, so the failure carries its own name.
 */
type GuardResult =
  | { protectedIds: Set<string>; registry: RegistryEntry[] }
  | { failedRead: 'pointer' | 'registry' }

async function resolveGuards(
  liveness: ReturnType<PlanAllOptions['classify']>,
  transcripts: readonly ProjectEntry[],
  keepLast: number,
  opts: PlanAllOptions,
): Promise<GuardResult> {
  const protectedIds = new Set<string>()
  if (liveness.state !== 'ALIVE' && liveness.state !== 'DEAD') {
    return { protectedIds, registry: [] }
  }

  // B-020 — retention applies to DEAD projects too, and they are the ONLY kind the collector deletes
  // from. Returning an empty set here made `KEEP_PER_PROJECT` and the `--keep-last` flag apply
  // exclusively to the projects that were being spared anyway. Neither existing test could see it:
  // both force ALIVE or pass `keepLast: 0`.
  // B-140 — the quota is spent on DATABLE entries only.
  //
  // An entry the collector could not `stat` has `mtimeMs: undefined`, and the sort above reads that
  // as `Infinity` — so it lands at the FRONT, where `slice(0, keepLast)` spends a slot on it. Those
  // entries are already safe: `collectableAge` returns undefined without an mtime and the planner
  // skips them. So the quota was being spent on files that were never at risk, and the stale
  // transcripts it exists to protect fell through to deletion. Measured: 10 unstattable entries
  // beside 5 stale ones planned all 5 for removal, at the default quota of 10.
  //
  // This is the mirror of the bug B-020 fixed on the line above. `mtimeMs` used to be `0`, which
  // sorted LAST and dated the file to 1970, so it was collected every window; that comment reasons
  // about sort position and concludes `keepLast` "could not protect it either". Moving the entry to
  // the front protected it twice and unprotected its neighbours.
  const datable = transcripts.filter((t) => t.mtimeMs !== undefined)
  for (const t of datable.slice(0, keepLast)) protectedIds.add(transcriptId(t.name))

  // The registry and pointer guards need a live cwd to consult, so they stay ALIVE-only.
  if (liveness.state === 'DEAD') return { protectedIds, registry: [] }

  // Same reason as the quota: an unstattable entry must not consume the most-recent slot either, or
  // the genuinely newest transcript of a live project loses its guard to a file nobody could read.
  if (datable[0] !== undefined) protectedIds.add(transcriptId(datable[0].name))
  // B-143 — the pointer read is inside the same guard as the registry read, and for the same reason.
  //
  // `readPointerId` fails fast on any errno but ENOENT because what it returns is a deletion
  // decision: swallowing an EACCES would drop a live session from the protected set. That argument
  // is about THIS PROJECT. The call used to sit outside every `try` here, so the throw unwound past
  // both catches, out of `planOneProject` and out of `planSessionGCAllProjects` — measured: the
  // whole plan rejected. One project with a permissions problem meant nothing anywhere was
  // collected, and under the automatic trigger the stamp was already written, so it would not retry
  // for a day. Every day.
  //
  // Returning undefined skips THIS project and reports it, which is what the caller already does for
  // an unavailable registry. The safe direction is kept where it belongs and stops being contagious.
  let registry: RegistryEntry[]
  let reading: 'pointer' | 'registry' = 'pointer'
  try {
    const pointer = opts.readPointer(liveness.cwd)
    // The pointer holds a SESSION ID and this set is keyed by FILENAME, which is derived from the id
    // and never equal to it — measured: `exec-522dc0ef-…` names a file called `7dc7d4ef-….jsonl`.
    // Adding the raw id put a value in that the lookup can never ask for, so the guard standing
    // between a running TUI and the loss of its own conversation matched nothing. It went unseen
    // because the quota and most-recent guards cover the live session whenever it is also the newest;
    // it failed exactly when it was not, and deletion here calls `unlink` with no restore.
    //
    // The SDK's own forward mapping does the conversion. The INVERSE cannot exist over a hash
    // (getloopscale/loopzero-sdk#577) and is not needed: the id is already in hand, so ask what it is
    // called rather than trying to read an id out of a name.
    if (pointer !== undefined) {
      const named = transcriptPath(transcriptRoot(), liveness.cwd, pointer)
      protectedIds.add(transcriptId(basename(named)))
    }
    reading = 'registry'
    registry = await opts.listRegistry(liveness.cwd)
  } catch {
    return { failedRead: reading }
  }
  // #102 — mapped, like the pointer above. `ca3db5c` converted the pointer and left this loop
  // adding RAW session ids to a set that is queried with transcript names, so a registered
  // non-archived session in another project stayed unprotected — the exact defect that commit was
  // cut to close, surviving in the path it did not touch. Found by `loopcode review` on its first
  // working run, against the commit that introduced the half-fix.
  for (const e of registry) {
    if (e.archived === true) continue
    // #102 — BOTH names. 5.x hashes the id into the filename; 4.x used the id itself, so an
    // upgraded machine has both on disk. Mapping ALONE stops protecting every legacy transcript,
    // which is the trade `ca3db5c` made without noticing. See `per-session.ts § namesOf`.
    protectedIds.add(transcriptId(basename(transcriptPath(transcriptRoot(), liveness.cwd, e.agentId))))
    protectedIds.add(e.agentId)
  }
  return { protectedIds, registry }
}

/**
 * #102 — every name a registered session can wear on disk, for THIS project.
 *
 * Both conventions: 5.x hashes the id into the filename, 4.x used the id itself, and an upgraded
 * machine has both. A DEAD project has no cwd to map against and `resolveGuards` already hands back
 * an empty registry for one, so the empty set is the same answer without a cast.
 */
function registryNames(
  liveness: { state: string; cwd?: string },
  registry: readonly RegistryEntry[],
): Set<string> {
  if (liveness.state !== 'ALIVE' || liveness.cwd === undefined) return new Set()
  const cwd = liveness.cwd
  return new Set(
    registry.flatMap((e) => [
      transcriptId(basename(transcriptPath(transcriptRoot(), cwd, e.agentId))),
      e.agentId,
    ]),
  )
}

async function planOneProject(
  project: string,
  previewWindow: CollectionWindow,
  keepLast: number,
  opts: PlanAllOptions,
  plan: AllPlan,
): Promise<void> {
  const { candidates, kept, touchedProjects, liveCwds, errors, totalByKind } = plan
  const { maxAgeDays, now } = previewWindow
  const liveness = opts.classify(project)
  if (liveness.state === 'UNDETERMINED') {
    kept.push(project)
    return
  }

  let entries: ProjectEntry[]
  try {
    entries = opts.listProject(project)
  } catch (err) {
    errors.push(`${project}: could not list — ${(err as Error).message}`)
    return
  }

  const dir = `${opts.projectsRoot}/${project}`
  // Newest first, BY MTIME rather than by id — and the reason is a decision nobody wrote down until
  // an audit named it (SD-07.2). Session ids are random UUIDs handed out by the SDK
  // (`session-ops.ts:52`), so they carry no order at all: sorting by name would produce an arbitrary
  // permutation that LOOKS deterministic. The filesystem timestamp is the only ordering signal this
  // layer has, which is why `keepLast` has to reason about entries that cannot be `stat`ed — the
  // whole class of bug B-140 fixed below exists downstream of this choice.
  //
  // `localeCompare` is the tiebreaker so equal mtimes still yield a stable order.
  const transcripts = entries
    .filter((e) => classifyEntry(e.name, e.isDirectory) === 'transcript')
    .sort(
      (a, b) => (b.mtimeMs ?? Infinity) - (a.mtimeMs ?? Infinity) || a.name.localeCompare(b.name),
    )
  const idsOnDisk = new Set(transcripts.map((t) => transcriptId(t.name)))

  const guards = await resolveGuards(liveness, transcripts, keepLast, opts)
  if ('failedRead' in guards) {
    errors.push(`${project}: ${guards.failedRead} unavailable — project skipped`)
    return
  }
  const { protectedIds, registry } = guards
  if (liveness.state === 'ALIVE') liveCwds.push(liveness.cwd)
  // #102 — keyed by TRANSCRIPT name, because that is what `has(id)` is asked with further down
  // (`planTranscript`). Holding session ids here made `inRegistry` permanently false on this path,
  // so every registered transcript in every other project was reported as an orphan.
  // A DEAD project has no cwd to map against, and `resolveGuards` already returns an empty registry
  // for one — so the empty set is the same answer, arrived at without a cast.
  const idsInRegistry = registryNames(liveness, registry)

  let plannedSomething = false
  const recordCandidate = (c: AllCandidate): void => {
    candidates.push(c)
    totalByKind[c.kind] += 1
    plannedSomething = true
  }

  planOnDiskEntries(
    { project, dir, entries, protectedIds, idsOnDisk, idsInRegistry },
    { maxAgeDays, now },
    recordCandidate,
    opts.hasLiveWriter,
  )

  if (liveness.state === 'ALIVE') {
    planRegistryEntries(project, registry, idsOnDisk, { maxAgeDays, now }, recordCandidate)
  }

  if (plannedSomething) touchedProjects.push(dir)
  else kept.push(project)
}

interface CollectionWindow {
  readonly maxAgeDays: number
  readonly now: () => number
}

interface ProjectState {
  readonly project: string
  readonly dir: string
  readonly entries: readonly ProjectEntry[]
  readonly protectedIds: ReadonlySet<string>
  readonly idsOnDisk: ReadonlySet<string>
  readonly idsInRegistry: ReadonlySet<string>
}

/**
 * The entry's age in days when it is past the window, or `undefined` when it must not be collected.
 *
 * B-020 — an entry with no mtime has NO AGE, and the window is the primary guard on this path. It
 * used to arrive here as `mtimeMs = 0`, which computed to ~20 000 days and cleared every window.
 *
 * DO NOT delete this line because a mutation test survives it. Measured 2026-09-03: removing it
 * leaves every case green, because `now() - undefined` is NaN and `NaN > maxAgeDays` is false, so
 * the entry is spared anyway. The OUTCOME is covered — `fail-open.test.ts` asserts an unreadable
 * mtime produces no candidate — and what this line adds is that the sparing is INTENDED rather than
 * a property of NaN comparison that a later refactor could remove without noticing.
 *
 * This shape recurred three times in this release (here, `readLastRun`'s NaN branch, and the env
 * coercion guard) and only one of the three was independently observable. A surviving mutant is
 * evidence about the test, not about the code.
 */
function collectableAge(e: ProjectEntry, window: CollectionWindow): number | undefined {
  if (e.mtimeMs === undefined) return undefined
  const ageDays = (window.now() - e.mtimeMs) / 86_400_000
  return ageDays > window.maxAgeDays ? ageDays : undefined
}

function planOnDiskEntries(
  st: ProjectState,
  previewWindow: CollectionWindow,
  recordCandidate: (c: AllCandidate) => void,
  hasLiveWriter: (transcriptPath: string) => boolean,
): void {
  for (const e of st.entries) {
    const kind = classifyEntry(e.name, e.isDirectory)
    if (kind === undefined) continue
    const ageDays = collectableAge(e, previewWindow)
    if (ageDays === undefined) continue
    const target = `${st.dir}/${e.name}`
    const project = st.project

    switch (kind) {
      case 'transcript': {
        const candidate = planTranscript(e.name, { st, target, ageDays, hasLiveWriter })
        if (candidate !== undefined) recordCandidate(candidate)
        break
      }
      case 'lock-file':
      case 'lock-directory': {
        if (st.idsOnDisk.has(lockId(e.name))) continue
        recordCandidate({ project, kind, target, ageDays })
        break
      }
      case 'tmp':
        recordCandidate({ project, kind, target, ageDays })
        break
      default:
        assertNeverKind(kind)
    }
  }
}

/**
 * Decide whether a stale transcript may be collected, or `undefined` when it must be kept.
 *
 * Two independent guards, and they see different things. `protectedIds` covers the live-session
 * pointer, `keepLast` and the registry — all id-based. The writer lease covers a session whose
 * writer is alive but whose id none of those knows, which is precisely the case where the id-based
 * set is silent.
 */
function planTranscript(
  name: string,
  ctx: {
    st: ProjectState
    target: string
    ageDays: number
    hasLiveWriter: (transcriptPath: string) => boolean
  },
): AllCandidate | undefined {
  const id = transcriptId(name)
  if (ctx.st.protectedIds.has(id)) return undefined
  // B-003 — ask the SDK's cross-process lease, not just the mtime window. Before this, only mtime
  // freshness stood between a live transcript and unlink: a heuristic standing in for a lease the
  // caller had already wired and the plan phase never called.
  if (ctx.hasLiveWriter(ctx.target)) return undefined
  return {
    project: ctx.st.project,
    kind: 'transcript',
    target: ctx.target,
    id,
    ageDays: ctx.ageDays,
    inRegistry: ctx.st.idsInRegistry.has(id),
  }
}

function planRegistryEntries(
  project: string,
  registry: readonly RegistryEntry[],
  idsOnDisk: ReadonlySet<string>,
  previewWindow: CollectionWindow,
  recordCandidate: (c: AllCandidate) => void,
): void {
  for (const entry of registry) {
    if (entry.archived === true) continue
    if (idsOnDisk.has(entry.agentId)) continue
    const ageDays = (previewWindow.now() - (entry.lastModified ?? 0)) / 86_400_000
    if (ageDays <= previewWindow.maxAgeDays) continue
    recordCandidate({
      project,
      kind: 'registry',
      target: entry.agentId,
      id: entry.agentId,
      ageDays,
    })
  }
}

export async function planSessionGCAllProjects(opts: PlanAllOptions): Promise<AllPlan> {
  const maxAgeDays = opts.maxAgeDays ?? DEFAULT_WINDOW_DAYS
  if (maxAgeDays < FLOOR_DAYS) {
    throw new RangeError(
      `maxAgeDays=${String(maxAgeDays)} is below the floor of ${String(FLOOR_DAYS)} day(s) — ` +
        `refusing: silently normalising would delete yesterday's session`,
    )
  }
  const now = opts.now ?? Date.now
  const keepLast = opts.keepLast ?? KEEP_PER_PROJECT

  const candidates: AllCandidate[] = []
  const kept: string[] = []
  const touchedProjects: string[] = []
  const liveCwds: string[] = []
  const errors: string[] = []
  const totalByKind = empty()

  let projects: string[]
  try {
    projects = opts.listProjects()
  } catch (err) {
    // B-020 — an empty plan AND an empty error list is the shape the renderer prints as "nothing to
    // collect". "I found nothing" and "I could not look" are different facts, and swallowing this
    // reported the reassuring one.
    errors.push(`could not list projects — ${(err as Error).message}`)
    return { candidates, kept, touchedProjects, liveCwds, totalByKind, errors }
  }

  const plan: AllPlan = { candidates, kept, touchedProjects, liveCwds, totalByKind, errors }
  for (const project of projects) {
    await planOneProject(project, { maxAgeDays, now }, keepLast, opts, plan)
  }

  return { candidates, kept, touchedProjects, liveCwds, totalByKind, errors }
}

function backstopRefusal(
  c: AllCandidate,
  livePointers: ReadonlySet<string>,
  opts: ApplyAllOptions,
): string | undefined {
  if (c.id !== undefined && livePointers.has(c.id)) {
    return `${c.target}: refused — the live-session pointer changed between plan and apply`
  }
  if (opts.hasLiveWriter === undefined) return undefined
  // B-003 — transcripts are re-checked here too. The early return used to drop everything that was
  // not a lock, so a transcript that gained a writer between plan and apply was deleted anyway.
  if (c.kind === 'transcript') {
    return opts.hasLiveWriter(c.target)
      ? `${c.target}: refused — the transcript gained a live writer between plan and apply`
      : undefined
  }
  if (c.kind !== 'lock-file' && c.kind !== 'lock-directory') return undefined
  const transcript = c.target.replace(LOCK_SUFFIX, '.jsonl')
  return opts.hasLiveWriter(transcript)
    ? `${c.target}: refused — the sibling transcript gained a live writer between plan and apply`
    : undefined
}

async function removeCandidate(c: AllCandidate, opts: ApplyAllOptions): Promise<void> {
  switch (c.kind) {
    case 'transcript':
      if (c.inRegistry === true && c.id !== undefined) await opts.deleteAgent(c.id)
      else await opts.unlink(c.target)
      return
    case 'registry':
      await opts.deleteAgent(c.target)
      return
    case 'lock-file':
    case 'tmp':
      await opts.unlink(c.target)
      return
    case 'lock-directory':
      await opts.rmdir(c.target)
      return
    default:
      assertNeverKind(c.kind)
  }
}

export async function runSessionGCAllProjects(
  plan: AllPlan,
  opts: ApplyAllOptions,
): Promise<AllResult> {
  if (opts.apply !== true) {
    return { dryRun: true, removed: plan.candidates.map((c) => c.target), errors: [] }
  }
  const removed: string[] = []
  const errors: string[] = []

  const livePointers = new Set<string>()
  if (opts.readPointer !== undefined) {
    for (const cwd of new Set(plan.liveCwds)) {
      const p = opts.readPointer(cwd)
      if (p !== undefined) livePointers.add(p)
    }
  }

  for (const c of plan.candidates) {
    const refusal = backstopRefusal(c, livePointers, opts)
    if (refusal !== undefined) {
      errors.push(refusal)
      continue
    }
    try {
      await removeCandidate(c, opts)
      removed.push(c.target)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        removed.push(c.target)
        continue
      }
      errors.push(`${c.target}: ${(err as Error).message}`)
    }
  }

  await removeEmptyProjects(plan, opts, removed, errors)

  return { dryRun: false, removed, errors }
}

async function removeEmptyProjects(
  plan: AllPlan,
  opts: ApplyAllOptions,
  removed: string[],
  errors: string[],
): Promise<void> {
  const list = opts.listProject
  if (list === undefined) return
  for (const dir of plan.touchedProjects) {
    const project = dir.slice(dir.lastIndexOf('/') + 1)
    try {
      if (list(project).length === 0) {
        await opts.rmdir(dir)
        removed.push(dir)
      }
    } catch (err) {
      errors.push(`${dir}: ${(err as Error).message}`)
    }
  }
}

function assertNeverKind(kind: never): never {
  throw new Error(`unhandled artifact shape: ${String(kind)}`)
}
