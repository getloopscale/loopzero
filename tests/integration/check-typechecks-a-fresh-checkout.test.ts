import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scaffold } from '../../packages/create-loopzero/src/index.js'
import { runCheck } from '../../packages/loopzero/src/cli/commands/check.js'

/**
 * `.loopzero/client.d.ts` declares `@loopzero/client`. It is git-ignored and only the Vite plugin
 * wrote it, so on a fresh checkout `loopzero check` typechecked without it and every page that
 * imports the typed client failed with TS2307.
 *
 * The fixture is a `--bare` scaffold with one page module that calls the scaffold's own `health`
 * route through `@loopzero/client`. The generated declarations are deleted, as a fresh clone has
 * none, and `runCheck` runs with its real types step. Only `tsc` is swapped for the repository's
 * binary, because the fixture links its dependencies instead of installing them.
 *
 * Reads `packages/loopzero/dist` declarations: build it first.
 */
const REPO = resolve(__dirname, '../..')
const TSC = join(REPO, 'node_modules', '.bin', 'tsc')
const repoRequire = createRequire(resolve(REPO, 'package.json'))

const LINKED_PACKAGES = [
  'react',
  'react-dom',
  'react-router',
  'zod',
  'vitest',
  '@types/node',
  '@types/react',
  '@types/react-dom',
]

let root: string
let app: string

function runTsc(): Promise<{ ok: boolean; output: string }> {
  try {
    const output = execFileSync(TSC, ['--noEmit', '-p', 'tsconfig.json'], {
      cwd: app,
      encoding: 'utf8',
      stdio: 'pipe',
    })
    return Promise.resolve({ ok: true, output })
  } catch (err) {
    const failed = err as { stdout?: string; stderr?: string }
    return Promise.resolve({ ok: false, output: `${failed.stdout ?? ''}${failed.stderr ?? ''}` })
  }
}

describe('loopzero check on a checkout with no generated declarations', () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'loopzero-check-fresh-'))
    app = join(root, 'fresh')
    scaffold(app, 'fresh', 'default', { bare: true })
    const modules = join(app, 'node_modules')
    mkdirSync(join(modules, '@types'), { recursive: true })
    symlinkSync(resolve(REPO, 'packages/loopzero'), join(modules, 'loopzero'), 'dir')
    for (const name of LINKED_PACKAGES) {
      const target = join(modules, name)
      mkdirSync(dirname(target), { recursive: true })
      symlinkSync(dirname(repoRequire.resolve(`${name}/package.json`)), target, 'dir')
    }
    writeFileSync(
      join(app, 'src/app/health-status.ts'),
      [
        "import { client } from '@loopzero/client'",
        '',
        'export async function healthStatus(): Promise<string> {',
        '  const body = await client.health.get()',
        '  return body.status',
        '}',
        '',
      ].join('\n'),
    )
    rmSync(join(app, '.loopzero/client.d.ts'), { force: true })
    rmSync(join(app, '.loopzero/actions.d.ts'), { force: true })
    rmSync(join(app, '.loopzero/agents.d.ts'), { force: true })
  })

  afterAll(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('writes the typed client before the typecheck, so the typecheck passes', async () => {
    const result = await runCheck({ cwd: app, hasEslintConfig: () => false, runTsc })
    const typecheck = result.steps.find((step) => step.name === 'typecheck')
    expect(typecheck?.output ?? '').not.toContain('TS2307')
    expect(typecheck?.status, typecheck?.output).toBe('ok')
    expect(result.steps.find((step) => step.name === 'types')?.status).toBe('ok')
    expect(result.exitCode).toBe(0)
  }, 180_000)
})
