import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'

const SCRIPT = resolve(import.meta.dirname, '..', '..', 'scripts', 'sync-loopcode-version.mjs')
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function app(agent: string): string {
  const root = mkdtempSync(join(tmpdir(), 'loopcode-version-'))
  roots.push(root)
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  write('apps/loopcode/package.json', JSON.stringify({ name: 'lpzcode', version: '0.30.1' }))
  write('apps/loopcode/packages/shared/src/agent.ts', agent)
  return root
}

const run = (root: string) => spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })

it('test_the_agent_literal_takes_the_manifest_version', () => {
  const root = app(
    "export const AGENT = {\n  name: 'LoopCode',\n  version: '0.29.3',\n} as const\n",
  )

  expect(run(root).status).toBe(0)

  const agent = readFileSync(join(root, 'apps/loopcode/packages/shared/src/agent.ts'), 'utf8')
  expect(agent).toContain("  version: '0.30.1',")
})

it('test_a_file_without_the_literal_fails_naming_it', () => {
  const out = run(app('export const AGENT = {} as const\n'))

  expect(out.status).toBe(1)
  expect(out.stderr).toMatch(/agent\.ts/)
})
