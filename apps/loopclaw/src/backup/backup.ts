import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'

import {
  assertDisjoint,
  backup as hostBackup,
  BackupError,
  downloadDirectory,
  isEmptyOrAbsent,
  realOrResolved,
  rehomeTranscripts,
  restore as hostRestore,
  uploadDirectory,
} from 'loopzero-host/backup'
import { encodeProjectDir } from 'loopzero-sdk/persistence'

import { assertSupportedRuntime } from '../runtime.js'

import { loadConfiguration } from '../config-file.js'
import { resolveInstance } from '../instance.js'
import { takeInstanceLock } from '../instance.js'

/** A backup or a restore that was refused: the reason and the path, never a file's content. */
export class BackupRefusal extends Error {
  constructor(
    message: string,
    readonly path?: string,
  ) {
    super(message)
    this.name = 'BackupRefusal'
  }
}

/** One copied file: its path in the backup (`state/...`, `workspace/...` or `sdk/...`), its sha256 and size. */
export interface ManifestEntry {
  readonly path: string
  readonly sha256: string
  readonly size: number
}

export interface Manifest {
  readonly version: 1
  readonly files: readonly ManifestEntry[]
  /** The roots the backup holds; absent in a backup written before `loopzero-host/backup`, which held state and workspace. */
  readonly roots?: readonly Root[]
  /** The workspace the backup was taken from, so a restore can re-home its session transcripts. */
  readonly workspace?: string
}

export interface BackupOptions {
  readonly homeDir: string
  /** Snapshot SQLite while the instance keeps running. Other files are copied individually. */
  readonly live?: boolean
  /** Called per file (after its copy in a backup, as it is planned in a restore); a test seam to pause or fail midway. */
  readonly onFileCopied?: (path: string) => void
}

type Root = 'state' | 'workspace' | 'sdk'

interface Targets {
  readonly state: string
  readonly workspace: string
  /**
   * What the SDK keeps for the workspace, the agent registry among it: `stateRoot(<workspace>)`,
   * which is outside the two roots above since `loopzero-sdk` 0.15 (#155).
   */
  readonly sdk: string
}

/** The roots of a backup written before the SDK's state had a root of its own. */
const ROOTS: readonly Root[] = ['state', 'workspace']
const ALL_ROOTS: readonly Root[] = ['state', 'workspace', 'sdk']
const MANIFEST = 'manifest.json'

/**
 * Left out of a backup (plan T3.2): the migration import, whose `.mcp.json` holds imported MCP
 * credentials, its staging and previous copies, and its lock with that lock's claim files.
 */
function excludedFromState(name: string): boolean {
  return name === 'import' || name === 'import.lock' || /^import\.(staging|previous|lock)[-.]/.test(name)
}

function blank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

/**
 * `stateRoot(workspace)` of `loopzero-sdk/persistence` for the environment the instance runs with,
 * which may not be this process's: `LOOPZERO_STATE_DIR` when set, else
 * `<LOOPZERO_HOME or ~/.loopzero>/projects/<encoded workspace>`. The SDK function reads
 * `process.env`, so the same rule is applied here to the instance's own variables.
 */
function sdkStateRoot(env: NodeJS.ProcessEnv, overrides: Readonly<Record<string, string>>, homeDir: string, workspace: string): string {
  const explicit = blank(overrides.LOOPZERO_STATE_DIR ?? env.LOOPZERO_STATE_DIR)
  if (explicit !== undefined) return resolve(explicit)
  const home = blank(overrides.LOOPZERO_HOME ?? env.LOOPZERO_HOME) ?? join(homeDir, '.loopzero')
  return join(resolve(home), 'projects', encodeProjectDir(workspace))
}

/** The state directory and workspace the start would use: the configuration file, then the instance. */
function resolveTargets(source: NodeJS.ProcessEnv, homeDir: string): Targets {
  const env: NodeJS.ProcessEnv = { ...source }
  loadConfiguration(env, homeDir)
  const instance = resolveInstance(env, { homeDir })
  const state = instance.stateDirectory ?? blank(env.LOOPCLAW_STATE_DIR)
  const workspace = instance.workspace ?? blank(env.LOOPCLAW_WORKSPACE)
  if (state === undefined) throw new BackupRefusal('LOOPCLAW_STATE_DIR is unset: there is no state directory to back up or restore into')
  if (workspace === undefined) throw new BackupRefusal('LOOPCLAW_WORKSPACE is unset: there is no workspace to back up or restore into')
  const resolved = { state: resolve(state), workspace: resolve(workspace) }
  const targets = { ...resolved, sdk: sdkStateRoot(env, instance.overrides, homeDir, resolved.workspace) }
  try {
    assertDisjoint([
      ['LOOPCLAW_STATE_DIR', targets.state],
      ['LOOPCLAW_WORKSPACE', targets.workspace],
    ])
  } catch (error) {
    if (error instanceof BackupError) throw new BackupRefusal(`${error.message}; each must be outside the other`, error.path)
    throw error
  }
  return targets
}

function sha256Of(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function within(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`)
}

/**
 * The roots a backup copies: the SDK's state joins state and workspace when it exists and is not
 * already inside one of them (a `LOOPZERO_STATE_DIR` under the state directory is copied with it).
 */
function rootsToCopy(targets: Targets): Root[] {
  const sdk = targets.sdk
  const present = existsSync(sdk) && statSync(sdk).isDirectory()
  const covered = present && [targets.state, targets.workspace].some((root) => within(realpathSync(sdk), realpathSync(root)))
  return present && !covered ? [...ROOTS, 'sdk'] : [...ROOTS]
}

function requireSource(path: string, variable: string): void {
  if (!existsSync(path) || !statSync(path).isDirectory()) throw new BackupRefusal(`${variable} ${path} is not a directory`, path)
}

/**
 * Copy an instance's state directory and workspace to `<dir>/state` and `<dir>/workspace`, and the
 * SDK's state for the workspace to `<dir>/sdk` when there is any (#155), with a sha256 manifest, through `loopzero-host/backup`. SQLite databases use consistent snapshots
 * without their sidecars. Unless live is requested, takes the instance lock and refuses a running
 * instance. Refuses nonempty targets, targets inside either source, and symbolic links. Directories
 * are written 0700 and files 0600 (NFR-003); the migration import is left out (NFR-002). A copy that
 * fails removes what it wrote. The manifest also records the workspace path, so a restore can
 * re-home session transcripts.
 */
export async function backupInstance(env: NodeJS.ProcessEnv, dir: string, options: BackupOptions): Promise<Manifest> {
  assertSupportedRuntime()
  const targets = resolveTargets(env, options.homeDir)
  requireSource(targets.state, 'LOOPCLAW_STATE_DIR')
  requireSource(targets.workspace, 'LOOPCLAW_WORKSPACE')
  const target = resolve(dir)
  const real = realOrResolved(target)
  const roots = rootsToCopy(targets)
  for (const root of roots) {
    const source = realpathSync(targets[root])
    if (within(real, source)) throw new BackupRefusal(`the backup directory ${target} is inside ${targets[root]}, which it copies`, target)
  }
  if (!(await isEmptyOrAbsent(target))) throw new BackupRefusal(`the backup directory ${target} is not empty`, target)
  const lock = options.live ? undefined : await takeInstanceLock(targets.state)
  try {
    const written = await refusing(() =>
      hostBackup({
        roots: Object.fromEntries(roots.map((root) => [root, targets[root]])),
        out: target,
        exclude: (root, path) => root === 'state' && !path.includes('/') && excludedFromState(path),
        ...(options.onFileCopied === undefined ? {} : { onFileCopied: (path: string) => options.onFileCopied?.(join(target, path)) }),
      }),
    )
    const manifest: Manifest = { version: 1, files: written.files, workspace: targets.workspace }
    // The host manifest plus the workspace; `roots` stays so the package reads the backup directly.
    writeFileSync(join(target, MANIFEST), `${JSON.stringify({ ...manifest, roots }, null, 2)}\n`, { mode: 0o600 })
    chmodSync(join(target, MANIFEST), 0o600)
    return manifest
  } finally {
    await lock?.release()
  }
}

/** Run a package call, turning its `BackupError` into the refusal the CLI reports. */
async function refusing<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof BackupError) throw new BackupRefusal(error.message, error.path)
    throw error
  }
}

function isManifestEntry(value: unknown): value is ManifestEntry {
  const entry = value as Partial<ManifestEntry>
  return typeof entry?.path === 'string' && typeof entry.sha256 === 'string' && typeof entry.size === 'number'
}

function readManifest(dir: string): Manifest {
  const path = join(dir, MANIFEST)
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new BackupRefusal(`${path} is missing or is not a backup manifest`, path)
  }
  const manifest = parsed as Partial<Manifest>
  if (manifest?.version !== 1 || !Array.isArray(manifest.files) || !manifest.files.every(isManifestEntry)) {
    throw new BackupRefusal(`${path} is not a version 1 backup manifest`, path)
  }
  const workspace = typeof manifest.workspace === 'string' ? { workspace: manifest.workspace } : {}
  const roots = manifest.roots ?? ROOTS
  if (!Array.isArray(roots) || roots.some((root) => !ALL_ROOTS.includes(root)) || !ROOTS.every((root) => roots.includes(root))) {
    throw new BackupRefusal(`${path} names roots other than state, workspace and sdk`, path)
  }
  return { version: 1, files: manifest.files, roots, ...workspace }
}

function rootsOf(manifest: Manifest): readonly Root[] {
  return manifest.roots ?? ROOTS
}

/** `state/ and workspace/`, or `state/, workspace/ and sdk/`. */
function listed(roots: readonly Root[]): string {
  const names = roots.map((name) => `${name}/`)
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The root and the path under it of a manifest entry, refused when it leaves its root (EC-3). */
function placeOf(entry: ManifestEntry, roots: readonly Root[]): { readonly root: Root; readonly path: string } {
  const segments = entry.path.split('/')
  const [root, ...rest] = segments
  const escapes = isAbsolute(entry.path) || entry.path.includes('\\') || segments.some((segment) => segment === '..' || segment === '' || segment === '.')
  if (escapes || !roots.includes(root as Root) || rest.length === 0) {
    throw new BackupRefusal(`the manifest entry ${JSON.stringify(entry.path)} leaves ${listed(roots)}; nothing was restored`, entry.path)
  }
  return { root: root as Root, path: rest.join(sep) }
}

/** A file to restore: where it is in the backup, where it goes under its root, and what it must hash to. */
interface Restorable {
  readonly root: Root
  readonly path: string
  readonly from: string
  readonly entry: ManifestEntry
}

/**
 * Every entry's place, and its bytes checked against the manifest, before anything is written. A
 * file reached through a symbolic link anywhere on its path, inside the backup or as the backup's
 * own `state` or `workspace`, is refused.
 */
function verifyBackup(dir: string, manifest: Manifest): Restorable[] {
  const names = rootsOf(manifest)
  const roots = Object.fromEntries(names.map((root) => [root, realpathSync(join(dir, root))])) as Record<Root, string>
  for (const root of names) {
    if (roots[root] !== join(realpathSync(dir), root)) throw new BackupRefusal(`${join(dir, root)} is a symbolic link; a restore follows none`, root)
  }
  return manifest.files.map((entry) => {
    const place = placeOf(entry, names)
    const from = join(dir, place.root, place.path)
    const stat = existsSync(from) ? lstatSync(from) : undefined
    if (stat === undefined || !stat.isFile() || realpathSync(from) !== join(roots[place.root], place.path)) {
      throw new BackupRefusal(`${entry.path} is missing from the backup, is not a file or is reached through a symbolic link`, entry.path)
    }
    if (stat.size !== entry.size || sha256Of(from) !== entry.sha256) throw mismatch(entry)
    return { ...place, from, entry }
  })
}

function mismatch(entry: ManifestEntry): BackupRefusal {
  return new BackupRefusal(`${entry.path} does not match its sha256 in the manifest; nothing was restored`, entry.path)
}

async function assertEmptyOrAbsent(path: string): Promise<void> {
  if (!(await isEmptyOrAbsent(path))) throw new BackupRefusal(`${path} is not empty; a restore writes only into an empty or absent target`, path)
}

/**
 * Restore a backup into an empty profile (FR-009) through `loopzero-host/backup`: read the manifest,
 * refuse an entry that leaves its root (EC-3) and any file whose sha256 differs, before anything is
 * written; take the instance lock; refuse a non-empty target; the package stages each root beside its
 * target and renames it into place only once every file landed (EC-1), putting the first back if the
 * second fails. Session transcripts are re-homed under the target workspace's name.
 * `onFileCopied` is called once per file as the restore plans it, before anything is written.
 */
export async function restoreInstance(env: NodeJS.ProcessEnv, dir: string, options: BackupOptions): Promise<Manifest> {
  const targets = resolveTargets(env, options.homeDir)
  const source = resolve(dir)
  const manifest = readManifest(source)
  // Kept before the lock: a bad backup is refused without touching the lock.
  verifyBackup(source, manifest)
  const rehome =
    manifest.workspace === undefined
      ? undefined
      : rehomeTranscripts({ root: 'workspace', projectsDir: '.loopclaw/projects', from: manifest.workspace, to: targets.workspace })
  const lock = await takeInstanceLock(targets.state)
  try {
    const roots = rootsOf(manifest)
    for (const root of roots) await assertEmptyOrAbsent(targets[root])
    await refusing(() =>
      hostRestore({
        from: source,
        roots: Object.fromEntries(roots.map((root) => [root, targets[root]])),
        // A backup written before the package switch has a manifest without `roots`.
        legacyRoots: ROOTS,
        transform: (path, root) => {
          options.onFileCopied?.(join(targets[root as Root], path))
          return rehome === undefined ? path : rehome(path, root)
        },
      }),
    )
    for (const root of roots) chmodSync(targets[root], 0o700)
    return manifest
  } finally {
    await lock.release()
  }
}

/**
 * Upload a verified backup directory to an HTTPS object directory through `loopzero-host/backup`:
 * every file first, the manifest last as the completion marker.
 */
export async function uploadBackup(dir: string, target: string, token?: string): Promise<void> {
  await refusing(() => uploadDirectory(dir, target, token === undefined ? {} : { token }))
}

/** Download to a fresh local directory; verify all bytes before it can be restored. */
export async function downloadBackup(dir: string, target: string, token?: string): Promise<void> {
  await refusing(() => downloadDirectory(dir, target, token === undefined ? {} : { token }))
}
