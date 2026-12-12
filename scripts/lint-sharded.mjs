#!/usr/bin/env node
// Full-repository lint in bounded-memory shards.
//
// One `eslint .` with type-aware rules (projectService) keeps every program it opens alive in a
// single process and reached ~4.5 GiB resident, which earlyoom kills on a shared build machine
// (exit 143, no findings). The same files, split across several sequential processes, each peak
// well under 2 GiB. Nothing is dropped: every tracked lintable file lands in exactly one shard
// and ESLint still applies the root config's ignores (`--no-warn-ignored`).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)

export const LINTABLE = /\.(?:[cm]?[jt]s|[jt]sx)$/
export const MAX_FILES_PER_SHARD = 450

/** Group files by their first two path segments, then pack the groups into shards. */
export function planShards(files, max = MAX_FILES_PER_SHARD) {
  const groups = new Map()
  for (const f of [...files].sort()) {
    const key = f.split('/').slice(0, 2).join('/')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(f)
  }
  const shards = []
  let current = []
  const flush = () => {
    if (current.length > 0) shards.push(current)
    current = []
  }
  for (const group of groups.values()) {
    // A group larger than a shard is split on its own.
    for (let i = 0; i < group.length; i += max) {
      const part = group.slice(i, i + max)
      if (current.length + part.length > max) flush()
      current.push(...part)
    }
  }
  flush()
  return shards
}

/**
 * The shards one CI job lints when the lint is split across `count` jobs: every `count`-th shard,
 * starting at `index` (1-based). Round robin, so the neighbouring shards of one large directory land
 * in different jobs. Across the `count` parts every shard is taken exactly once.
 */
export function selectPart(shards, index, count) {
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > count
  ) {
    throw new RangeError(
      `lint part ${String(index)}/${String(count)} is not one of 1/${String(count)} to ${String(count)}/${String(count)}`,
    )
  }
  return shards.filter((_, i) => i % count === index - 1)
}

/** `--part=<index>/<count>` split off ESLint's own arguments; absent, the whole run is one part. */
export function readPart(argv) {
  const rest = []
  let part = { index: 1, count: 1 }
  for (const arg of argv) {
    const m = /^--part=(\d+)\/(\d+)$/.exec(arg)
    if (m) part = { index: Number(m[1]), count: Number(m[2]) }
    else if (arg.startsWith('--part'))
      throw new RangeError(`lint part not understood: ${arg}; use --part=<index>/<count>`)
    else rest.push(arg)
  }
  return { part, rest }
}

/**
 * The old-space ceiling of each ESLint process, in MiB. 1536 keeps several shards under a shared
 * developer machine's memory killer; a CI runner with 16 GB to itself sets `LINT_HEAP_MB` higher,
 * because at 1536 the `packages/loopzero` shards spent minutes collecting garbage near the ceiling
 * and one aborted four times (CI run 48888892561).
 */
export function heapMb(env) {
  const raw = env.LINT_HEAP_MB
  if (raw === undefined || raw === '') return 1536
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 256)
    throw new RangeError(`LINT_HEAP_MB must be a whole number of MiB from 256 up, not ${raw}`)
  return value
}

function trackedFiles() {
  // `git` is resolved from PATH on purpose: it is the developer's/CI's own tool, not user input.
  const out = execFileSync(
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  return lintableFiles(out, existsSync)
}

/**
 * The lintable paths of NUL-separated `git ls-files` output that exist on disk. A deleted file stays
 * in the index until the deletion is staged, and ESLint aborts the whole shard on a missing path.
 */
export function lintableFiles(listed, exists) {
  return listed.split('\0').filter((f) => f && LINTABLE.test(f) && exists(f))
}

/**
 * Node's own out-of-memory abort ends the process with SIGABRT (or exit 134 through a shell);
 * a memory killer such as earlyoom or the kernel's ends it with SIGTERM or SIGKILL.
 */
const MEMORY_SIGNALS = new Set(['SIGABRT', 'SIGKILL', 'SIGTERM'])
export function isOomAbort(r) {
  return MEMORY_SIGNALS.has(r.signal) || r.status === 134
}

/**
 * Lint one shard; when the process aborts out of memory, retry its files as two smaller
 * sequential shards. Returns true when every file linted cleanly. A single-file abort fails.
 */
export function lintShard(shard, run) {
  const r = run(shard)
  if (r.status === 0) return true
  if (!isOomAbort(r) || shard.length < 2) {
    console.error(
      `lint shard of ${shard.length} file(s) from ${shard[0]} failed: status ${r.status}, signal ${r.signal}`,
    )
    return false
  }
  const mid = Math.ceil(shard.length / 2)
  const cause = r.signal ?? 'status ' + String(r.status)
  console.error(
    `lint shard ended by ${cause}, out of memory; retrying as ${mid} + ${shard.length - mid} files`,
  )
  const first = lintShard(shard.slice(0, mid), run)
  const second = lintShard(shard.slice(mid), run)
  return first && second
}

function main() {
  const { part, rest: extra } = readPart(process.argv.slice(2))
  const heap = heapMb(process.env)
  const shards = selectPart(planShards(trackedFiles()), part.index, part.count)
  let failed = false
  shards.forEach((shard, i) => {
    console.error(
      `lint part ${part.index}/${part.count}, shard ${i + 1}/${shards.length} (${shard.length} files)`,
    )
    const ok = lintShard(shard, (files) =>
      spawnSync(
        process.execPath,
        [
          `--max-old-space-size=${String(heap)}`,
          join(dirname(require.resolve('eslint/package.json')), 'bin', 'eslint.js'),
          '--no-warn-ignored',
          ...extra,
          '--',
          ...files,
        ],
        { stdio: 'inherit' },
      ),
    )
    if (!ok) failed = true
  })
  process.exit(failed ? 1 : 0)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
