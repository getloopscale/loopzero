import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

import { afterAll, describe, expect, it } from 'vitest'

const REPO = resolve(__dirname, '../..')
const VITEST = resolve(REPO, 'node_modules/.bin/vitest')
const OUT = mkdtempSync(join(tmpdir(), 'typecheck-split-'))

afterAll(() => {
  rmSync(OUT, { recursive: true, force: true })
})

/** The files one run would collect, each with the project it runs in, as `<project> <file>`. */
function collected(label: string, flags: string[]): string[] {
  const out = join(OUT, `${label}.json`)
  execFileSync(VITEST, ['list', '--filesOnly', `--json=${out}`, ...flags], {
    cwd: REPO,
    stdio: 'ignore',
  })
  const entries = JSON.parse(readFileSync(out, 'utf8')) as { file: string; projectName?: string }[]
  return entries.map((entry) => `${entry.projectName ?? ''} ${relative(REPO, entry.file)}`)
}

/** `whole` with every entry of `part` taken out once; throws if `part` holds one `whole` lacks. */
function withoutEach(whole: string[], part: string[]): string[] {
  const rest = [...whole]
  for (const entry of part) {
    const at = rest.indexOf(entry)
    if (at === -1) throw new Error(`collected without typecheck but not by a full run: ${entry}`)
    rest.splice(at, 1)
  }
  return rest
}

const fileOf = (entry: string): string => entry.slice(entry.indexOf(' ') + 1)

// The unit shards in CI run with `--typecheck.enabled=false` and the `Type tests` job runs
// `--typecheck.only`. Together they must check what one plain run checks: what the shards stop
// collecting is exactly what the type run collects, file for file.
describe('splitting the type tests from the unit shards', () => {
  it('leaves the type run collecting exactly the files the shards stop collecting', () => {
    const full = collected('full', [])
    const withoutTypes = collected('without-types', ['--typecheck.enabled=false'])
    const typesOnly = collected('types-only', ['--typecheck.only'])

    const dropped = withoutEach(full, withoutTypes)
      .map(fileOf)
      .sort((a, b) => a.localeCompare(b))

    expect(dropped.length).toBeGreaterThan(0)
    expect(dropped.every((file) => file.endsWith('.test-d.ts'))).toBe(true)
    expect(typesOnly.map(fileOf).sort((a, b) => a.localeCompare(b))).toEqual(dropped)
  }, 120_000)
})
