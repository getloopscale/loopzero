/**
 * `loopzero migrate layout`: move a project an earlier version ran to the current layout.
 *
 * Before, the project's `.loopzero/` mixed three things: what a person writes, the runtime state the
 * agent runtime wrote, and the build output. The framework also wrote session transcripts into
 * `<project>/.data/agent-sessions/`. Now `.loopzero/` holds only what a person writes, runtime state
 * lives in the state root (`LOOPZERO_STATE_DIR`, else `~/.loopzero/projects/<encoded path>`), MCP
 * tokens in the user root, and the build in `node_modules/.loopzero/`.
 *
 * This command:
 *
 * - moves the runtime state (`agents/registry.json`, `memory/`, `credential-pool.json`,
 *   `personality.json`) to the state root, `mcp-tokens.json` to the user root, and the transcripts
 *   under `.data/agent-sessions/projects/` to where the SDK writes them now;
 * - deletes from `.loopzero/` the build output an earlier build wrote, by an explicit list of names
 *   the framework generates ({@link GENERATED_BUILD_OUTPUT_ENTRIES}), never anything else;
 * - replaces the `.gitignore` lines the old template added.
 *
 * A dry run unless `apply` is set. It never overwrites: a destination that exists is reported and
 * its source left in place, the rest still moves, and the command exits non-zero. While anything is
 * left that way, `.gitignore` keeps its old lines, so state still in the project cannot reach git.
 * A second run over a migrated project finds nothing to do and says so.
 */
import {
  constants,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'

import { encodeProjectDir, stateRoot, userRoot } from 'loopzero-sdk/persistence'

import {
  GENERATED_BUILD_OUTPUT_ENTRIES,
  LEGACY_BUILD_OUTPUT_DIR,
  MIGRATE_LAYOUT_COMMAND,
} from '../../../config/build-output.js'
import { LOCAL_AGENT_STATE } from '../../cleanup/cleanup.js'

/** The project's `.loopzero/` as the earlier version used it. */
const PROJECT_DIR = LEGACY_BUILD_OUTPUT_DIR

/** Runtime state the SDK kept in `<project>/.loopzero/`, by its path there; it moves to the state root. */
const STATE_ENTRIES = ['agents/registry.json', 'memory', 'credential-pool.json', 'personality.json']

/**
 * The state entry the SDK rewrites on every run. A project run once on an SDK that keeps state
 * outside it, before it migrated, has a newer registry at the state root than in `.loopzero/`, and
 * nothing reads the project copy any more: it moves beside the newer one with this suffix instead
 * of blocking the migration. Every other existing destination is still refused (#152).
 */
const REWRITTEN_EVERY_RUN = 'agents/registry.json'
const STALE_SUFFIX = '.stale'

/** MCP OAuth tokens belong to the user, not to one project; they move to the user root. */
const USER_ENTRIES = ['mcp-tokens.json']

/** Where the framework wrote session transcripts: `<dir>/projects/<encoded cwd>/<id>.jsonl`. */
const LEGACY_SESSIONS_DIR = join('.data', 'agent-sessions')

/** The ignore lines the old template wrote, matched exactly after trimming. */
const OLD_GITIGNORE_LINES = new Set([
  '# `.loopzero/` holds the agent context you write AND what `loopzero build` generates. The context',
  '# (LOOPZERO.md, rules, personalities, skills, agents, commands, hooks.json) is versioned; build',
  '# output, agent memory, local overrides and MCP tokens stay out (#1075).',
  '.loopzero/*',
  '!.loopzero/LOOPZERO.md',
  '!.loopzero/rules/',
  '!.loopzero/personalities/',
  '!.loopzero/skills/',
  '!.loopzero/agents/',
  '!.loopzero/commands/',
  '!.loopzero/hooks.json',
  "# The SDK's runtime agent registry lives beside the agent definitions; it is state, not source (#141).",
  '.loopzero/agents/registry.json',
])

/** The line that keeps personal overrides (`config.local.json`, `LOOPZERO.local.md`) out of git. */
const LOCAL_OVERRIDES_LINE = '.loopzero/*.local.*'

interface FileMove {
  readonly from: string
  readonly to: string
}

interface GitignoreEdit {
  readonly path: string
  readonly content: string
  readonly removed: number
  readonly added: readonly string[]
}

interface LayoutPlan {
  readonly moves: readonly FileMove[]
  /** Moves refused because the destination exists. */
  readonly conflicts: readonly FileMove[]
  /** Older copies of a file the SDK rewrites, moved beside the newer destination with {@link STALE_SUFFIX}. */
  readonly superseded: readonly FileMove[]
  readonly deletions: readonly string[]
  readonly gitignore: GitignoreEdit | undefined
  /** Directories that may be left empty by the moves, pruned bottom-up after them. */
  readonly sourceTrees: readonly string[]
  readonly keepsLegacyBuild: boolean
}

/** Every file under `path` (itself, when it is a file), as absolute paths. */
function filesUnder(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    filesUnder(join(path, entry.name)),
  )
}

/** The moves for one source path into `destinationRoot`, keeping each file's path below `sourceRoot`. */
function movesFor(source: string, sourceRoot: string, destinationRoot: string): FileMove[] {
  if (!existsSync(source)) return []
  return filesUnder(source).map((from) => ({
    from,
    to: join(destinationRoot, relative(sourceRoot, from)),
  }))
}

/**
 * Transcripts the framework wrote, each to where the SDK writes them now: a project's own directory
 * becomes its state root, and any other encoded cwd keeps its key under the user root.
 */
function sessionMoves(projectRoot: string): FileMove[] {
  const projectsDir = join(projectRoot, LEGACY_SESSIONS_DIR, 'projects')
  if (!existsSync(projectsDir)) return []
  // The key the SDK gives a project directory under `<user root>/projects/`.
  const ownKey = encodeProjectDir(projectRoot)
  return readdirSync(projectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const source = join(projectsDir, entry.name)
      const destination =
        entry.name === ownKey ? stateRoot(projectRoot) : join(userRoot(), 'projects', entry.name)
      return movesFor(source, source, destination)
    })
}

/**
 * The `.gitignore` with the old template's lines replaced, or `undefined` when it has none of them.
 * `stillInProject` names local state that stays in `.loopzero/`, which keeps an ignore line each.
 */
function planGitignore(
  projectRoot: string,
  stillInProject: readonly string[],
): GitignoreEdit | undefined {
  const path = join(projectRoot, '.gitignore')
  if (!existsSync(path)) return undefined
  const lines = readFileSync(path, 'utf-8').split('\n')
  const firstOld = lines.findIndex((line) => OLD_GITIGNORE_LINES.has(line.trim()))
  if (firstOld === -1) return undefined
  const kept = lines.filter((line) => !OLD_GITIGNORE_LINES.has(line.trim()))
  const insertAt = lines
    .slice(0, firstOld)
    .filter((line) => !OLD_GITIGNORE_LINES.has(line.trim())).length
  const added = [
    ...(kept.some((line) => line.trim() === LOCAL_OVERRIDES_LINE) ? [] : [LOCAL_OVERRIDES_LINE]),
    ...stillInProject.map((entry) => `${PROJECT_DIR}/${entry}`),
  ]
  const content = [...kept.slice(0, insertAt), ...added, ...kept.slice(insertAt)].join('\n')
  return { path, content, removed: lines.length - kept.length, added }
}

function planLayoutMigration(projectRoot: string, distDir: string): LayoutPlan {
  const legacy = join(projectRoot, PROJECT_DIR)
  const state = stateRoot(projectRoot)
  const user = userRoot()
  const sdkMoves = [
    ...STATE_ENTRIES.flatMap((entry) => movesFor(join(legacy, entry), legacy, state)),
    ...USER_ENTRIES.flatMap((entry) => movesFor(join(legacy, entry), legacy, user)),
  ]
  const candidates = [...sdkMoves, ...sessionMoves(projectRoot)]
  const existing = candidates.filter((move) => existsSync(move.to))
  const isSuperseded = (move: FileMove): boolean =>
    move.from === join(legacy, REWRITTEN_EVERY_RUN) &&
    statSync(move.to).mtimeMs >= statSync(move.from).mtimeMs
  const superseded = existing
    .filter(isSuperseded)
    .map((move) => ({ from: move.from, to: `${move.to}${STALE_SUFFIX}` }))
  const conflicts = existing.filter((move) => !isSuperseded(move))
  const moves = candidates.filter((move) => !existsSync(move.to))

  const keepsLegacyBuild = distDir === PROJECT_DIR
  const deletions = keepsLegacyBuild
    ? []
    : GENERATED_BUILD_OUTPUT_ENTRIES.map((entry) => join(legacy, entry)).filter((path) =>
        existsSync(path),
      )

  const sdkEntries = [...STATE_ENTRIES, ...USER_ENTRIES]
  const moved = new Set(sdkEntries.map((entry) => entry.split('/')[0]))
  const stillInProject = LOCAL_AGENT_STATE.filter(
    (entry) => !moved.has(entry) && !entry.includes('.local.') && existsSync(join(legacy, entry)),
  )
  return {
    moves,
    conflicts,
    superseded,
    deletions,
    gitignore: planGitignore(projectRoot, stillInProject),
    sourceTrees: [join(legacy, 'memory'), join(projectRoot, LEGACY_SESSIONS_DIR)],
    keepsLegacyBuild,
  }
}

/** Move one file without ever replacing an existing destination. */
function moveFile(move: FileMove): 'moved' | 'exists' {
  mkdirSync(dirname(move.to), { recursive: true, mode: 0o700 })
  try {
    // `link` fails with EEXIST instead of replacing, which `rename` would do silently.
    linkSync(move.from, move.to)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'EEXIST') return 'exists'
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'ENOTSUP') throw err
    // Another filesystem (the project and the home directory often differ), or one without hard
    // links: copy, refusing an existing destination, then remove the source.
    try {
      copyFileSync(move.from, move.to, constants.COPYFILE_EXCL)
    } catch (copyErr) {
      if ((copyErr as NodeJS.ErrnoException).code === 'EEXIST') return 'exists'
      throw copyErr
    }
  }
  unlinkSync(move.from)
  return 'moved'
}

/** Remove the directories under `root` (and `root`) that the moves left empty, deepest first. */
function pruneEmptyDirectories(root: string): void {
  if (!existsSync(root) || !statSync(root).isDirectory()) return
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) pruneEmptyDirectories(join(root, entry.name))
  }
  if (readdirSync(root).length === 0) rmdirSync(root)
}

/** One move, deletion or edit that failed, with the error that stopped it. */
class LayoutMigrationStepError extends Error {
  override readonly name = 'LayoutMigrationStepError'
  readonly path: string

  constructor(path: string, cause: unknown) {
    super(`could not migrate ${path}: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    })
    this.path = path
  }
}

interface MigrateLayoutOptions {
  /** The project root, where `loopzero.config.ts` lives. */
  projectRoot: string
  /** Perform the plan. Without it, print it and change nothing. */
  apply: boolean
  /** The project's `distDir`. When it is still `.loopzero`, the build there is left alone. */
  distDir?: string
  print: (line: string) => void
}

function describePlan(
  plan: LayoutPlan,
  verb: { move: string; delete: string },
  print: (line: string) => void,
): void {
  for (const move of plan.moves) print(`  ${verb.move}  ${move.from} -> ${move.to}`)
  for (const move of plan.superseded) {
    const kept = move.to.slice(0, -STALE_SUFFIX.length)
    print(`  ${verb.move}  ${move.from} -> ${move.to}: ${kept} is newer and stays`)
  }
  for (const conflict of plan.conflicts) {
    print(`  Skip    ${conflict.from} -> ${conflict.to}: the destination already exists`)
  }
  for (const path of plan.deletions) print(`  ${verb.delete}  ${path} (generated build output)`)
  if (plan.gitignore !== undefined && plan.conflicts.length === 0) {
    print(
      `  .gitignore: remove ${String(plan.gitignore.removed)} line(s) the old template added` +
        (plan.gitignore.added.length > 0 ? `, add ${plan.gitignore.added.join(', ')}` : ''),
    )
  }
}

/**
 * Plan, print and, with `apply`, perform the migration. Returns 0 when the project is in the new
 * layout afterwards (or would be, for a dry run) and 1 when a destination already existed or a step
 * failed.
 */
export function migrateLayoutCommand(options: MigrateLayoutOptions): 0 | 1 {
  const { print, projectRoot } = options
  const plan = planLayoutMigration(projectRoot, options.distDir ?? '')

  if (plan.keepsLegacyBuild) {
    print(
      `  distDir is set to "${PROJECT_DIR}" in loopzero.config.ts, so the build there is left alone. ` +
        'Remove distDir to build into node_modules/.loopzero.',
    )
  }
  const pending =
    plan.moves.length +
    plan.conflicts.length +
    plan.superseded.length +
    plan.deletions.length +
    (plan.gitignore ? 1 : 0)
  if (pending === 0) {
    print('  Nothing to migrate: this project already uses the current layout.')
    return 0
  }

  if (!options.apply) {
    print('  loopzero migrate layout (dry run, nothing changed):')
    describePlan(plan, { move: 'Move  ', delete: 'Delete' }, print)
    print(`  Run \`${MIGRATE_LAYOUT_COMMAND} --apply\` to make these changes.`)
    return 0
  }

  const refused: FileMove[] = [...plan.conflicts]
  const failures: LayoutMigrationStepError[] = []
  const attempt = (path: string, step: () => void): void => {
    try {
      step()
    } catch (cause) {
      failures.push(new LayoutMigrationStepError(path, cause))
    }
  }
  for (const move of [...plan.moves, ...plan.superseded]) {
    attempt(move.from, () => {
      if (moveFile(move) === 'exists') refused.push(move)
    })
  }
  for (const path of plan.deletions) {
    attempt(path, () => {
      rmSync(path, { recursive: true, force: true })
    })
  }
  for (const tree of plan.sourceTrees)
    attempt(tree, () => {
      pruneEmptyDirectories(tree)
    })
  const edit = plan.gitignore
  if (edit !== undefined && refused.length === 0 && failures.length === 0) {
    attempt(edit.path, () => {
      writeFileSync(edit.path, edit.content)
    })
  }

  print('  loopzero migrate layout:')
  const done = (move: FileMove): boolean => !refused.includes(move)
  describePlan(
    {
      ...plan,
      moves: plan.moves.filter(done),
      superseded: plan.superseded.filter(done),
      conflicts: refused,
    },
    { move: 'Moved ', delete: 'Deleted' },
    print,
  )
  for (const failure of failures) print(`  ✗ ${failure.message}`)
  if (refused.length > 0) {
    print(
      `  ✗ Refused to overwrite ${String(refused.length)} file(s) that already exist at the destination. ` +
        'Their sources stay in the project, and .gitignore keeps its old lines until they are resolved. ' +
        `Merge or remove each one, then run \`${MIGRATE_LAYOUT_COMMAND} --apply\` again.`,
    )
  }
  return refused.length > 0 || failures.length > 0 ? 1 : 0
}
