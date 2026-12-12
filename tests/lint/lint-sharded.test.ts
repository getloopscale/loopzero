/**
 * The full-repository lint runs in bounded shards (B-431): one `eslint .` reached ~4.5 GiB
 * resident and was killed by earlyoom. Splitting must never drop a file.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  heapMb,
  lintableFiles,
  planShards,
  readPart,
  selectPart,
  lintShard,
  MAX_FILES_PER_SHARD,
  LINTABLE,
} from '../../scripts/lint-sharded.mjs'

const make = (dir: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`)

describe('lint-sharded planShards', () => {
  const files = [
    ...make('packages/a/src', 700),
    ...make('tests/unit', 900),
    ...make('x', 3),
    'vitest.config.ts',
  ]
  const shards: string[][] = planShards(files)

  it('keeps every file exactly once', () => {
    expect(shards.flat().sort((a, b) => a.localeCompare(b))).toEqual(
      [...files].sort((a, b) => a.localeCompare(b)),
    )
  })

  it('bounds each shard', () => {
    for (const s of shards) expect(s.length).toBeLessThanOrEqual(MAX_FILES_PER_SHARD)
    expect(shards.length).toBeGreaterThan(1)
  })

  it('selects lintable extensions only', () => {
    expect(LINTABLE.test('a/b.tsx')).toBe(true)
    expect(LINTABLE.test('a/b.mjs')).toBe(true)
    expect(LINTABLE.test('a/b.md')).toBe(false)
  })
})

describe('lint-sharded lintShard', () => {
  const oom = { status: null, signal: 'SIGABRT' }
  const ok = { status: 0, signal: null }

  it('splits an aborted shard and lints every file', () => {
    const linted: string[] = []
    const files = ['a', 'b', 'c', 'd', 'e']
    const result = lintShard(files, (s: string[]) => {
      if (s.length > 2) return oom
      linted.push(...s)
      return ok
    })
    expect(result).toBe(true)
    expect(linted).toEqual(files)
  })

  it('keeps ordinary lint failures as failures without retrying', () => {
    let calls = 0
    const result = lintShard(['a', 'b'], () => {
      calls++
      return { status: 1, signal: null }
    })
    expect(result).toBe(false)
    expect(calls).toBe(1)
  })

  it('fails when a single file still aborts', () => {
    expect(lintShard(['a'], () => oom)).toBe(false)
  })

  it.each(['SIGKILL', 'SIGTERM'])(
    'splits a shard a memory killer ended with %s and lints every file',
    (signal) => {
      const linted: string[] = []
      const files = ['a', 'b', 'c', 'd']
      const result = lintShard(files, (s: string[]) => {
        if (s.length > 2) return { status: null, signal }
        linted.push(...s)
        return ok
      })
      expect(result).toBe(true)
      expect(linted).toEqual(files)
    },
  )

  it('names the exit status and signal of a shard that failed', () => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((line: string) => errors.push(line))
    try {
      lintShard(['a'], () => ({ status: 2, signal: null }))
    } finally {
      spy.mockRestore()
    }
    expect(errors.join('\n')).toContain('status 2')
  })
})

describe('lint-sharded lintableFiles', () => {
  it('drops a path git still lists that is gone from the working tree', () => {
    const listed = 'src/kept.ts\0src/deleted.ts\0README.md\0'
    const exists = (path: string) => path !== 'src/deleted.ts'
    expect(lintableFiles(listed, exists)).toEqual(['src/kept.ts'])
  })
})

describe('lint-sharded parts, for a lint split across CI jobs', () => {
  const shards = [['a'], ['b'], ['c'], ['d'], ['e']]

  it('takes every shard exactly once across the parts, neighbours in different parts', () => {
    const parts = [1, 2, 3].map((index) => selectPart(shards, index, 3))
    expect(parts).toEqual([[['a'], ['d']], [['b'], ['e']], [['c']]])
    expect(
      parts
        .flat()
        .flat()
        .sort((x, y) => x.localeCompare(y)),
    ).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('is the whole run when there is one part', () => {
    expect(selectPart(shards, 1, 1)).toEqual(shards)
  })

  it.each([
    [0, 3],
    [4, 3],
    [1, 0],
  ])('refuses part %i/%i', (index, count) => {
    expect(() => selectPart(shards, index, count)).toThrow(RangeError)
  })

  it('reads --part and hands every other argument to ESLint', () => {
    expect(readPart(['--part=2/4', '--max-warnings=0'])).toEqual({
      part: { index: 2, count: 4 },
      rest: ['--max-warnings=0'],
    })
    expect(readPart(['--fix'])).toEqual({ part: { index: 1, count: 1 }, rest: ['--fix'] })
    expect(() => readPart(['--part', '2/4'])).toThrow(RangeError)
  })

  it('keeps the 1536 MiB ceiling unless LINT_HEAP_MB names another', () => {
    expect(heapMb({})).toBe(1536)
    expect(heapMb({ LINT_HEAP_MB: '6144' })).toBe(6144)
    expect(() => heapMb({ LINT_HEAP_MB: 'lots' })).toThrow(RangeError)
  })
})
