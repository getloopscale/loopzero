#!/usr/bin/env node
// Splits LoopClaw's live tests into CI shards by measured duration.
//
// `vitest --shard` splits by file count, and the live files run from 1 s to about 4 min each, so
// one of the 12 count-based shards reached the job's 10 minute limit with no failing test (run
// 48978303255, shard 2). Here every file gets its duration from `loopclaw-live-durations.json`
// (seconds per file, measured in that run) and the files are packed, longest first, into the
// shard with the least time so far. A file the table does not name counts as DEFAULT_SECONDS, so a
// new live test still runs, in exactly one shard, before anyone measures it.
//
// Usage: node .github/actions/live-model/loopclaw-live-shards.mjs <shard> <count>
// Prints the shard's files, one per line, as paths relative to apps/loopclaw.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', '..')
export const LOOPCLAW = join(ROOT, 'apps', 'loopclaw')
export const DEFAULT_SECONDS = 60

/** Every test file under apps/loopclaw/tests/live, relative to apps/loopclaw, sorted. */
export function liveTestFiles(dir = join(LOOPCLAW, 'tests', 'live')) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.ts'))
    .map((entry) => relative(LOOPCLAW, join(entry.parentPath, entry.name)).split('\\').join('/'))
    .sort((a, b) => a.localeCompare(b))
}

/** Seconds per file, keyed by the path under tests/live. */
export function measuredSeconds() {
  return JSON.parse(readFileSync(join(HERE, 'loopclaw-live-durations.json'), 'utf8'))
}

/** The estimated seconds of one file. */
export function secondsOf(file, durations) {
  return durations[file.replace(/^tests\/live\//, '')] ?? DEFAULT_SECONDS
}

/**
 * `files` in `count` shards, longest file first into the shard with the least time so far (ties:
 * the lower shard). The result depends only on the files and the table, so every job computes
 * the same plan.
 */
export function planLiveShards(files, durations, count) {
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError(`shard count must be a positive integer, not ${count}`)
  const shards = Array.from({ length: count }, () => ({ seconds: 0, files: [] }))
  const ordered = [...files].sort(
    (a, b) => secondsOf(b, durations) - secondsOf(a, durations) || a.localeCompare(b),
  )
  for (const file of ordered) {
    const lightest = shards.reduce((best, shard) => (shard.seconds < best.seconds ? shard : best))
    lightest.files.push(file)
    lightest.seconds += secondsOf(file, durations)
  }
  for (const shard of shards) shard.files.sort((a, b) => a.localeCompare(b))
  return shards
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [shardArg, countArg] = process.argv.slice(2)
  const shard = Number(shardArg)
  const count = Number(countArg)
  if (!Number.isInteger(shard) || shard < 1 || shard > count) {
    console.error(
      `usage: loopclaw-live-shards.mjs <shard> <count>, with 1 <= shard <= count (got ${shardArg} ${countArg})`,
    )
    process.exit(2)
  }
  const { files } = planLiveShards(liveTestFiles(), measuredSeconds(), count)[shard - 1]
  // An empty shard would hand vitest no filter, and vitest would run every LoopClaw test.
  if (files.length === 0) {
    console.error(`shard ${shard}/${count} has no live test file`)
    process.exit(1)
  }
  process.stdout.write(`${files.join('\n')}\n`)
}
