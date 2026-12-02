import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'

// The app's own ESLint config, resolved the way `pnpm --filter loopclaw exec eslint` resolves it.
// Until B-664 it ignored `src/**` and `tests/**`, and the root config ignores `apps/**`, so no
// linter read a LoopClaw TypeScript file and a clean run had analysed nothing.
const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const eslint = new ESLint({ cwd: appRoot })

describe('the loopclaw ESLint config', () => {
  // The first query loads the config and its plugins: 3.3 to 5.1 s alone on 2026-12-02, past the 5 s
  // test limit on a loaded machine. Loading it here keeps that cost out of the cases below.
  beforeAll(async () => {
    await eslint.calculateConfigForFile(join(appRoot, 'src/composition.ts'))
  }, 60_000)

  it('does not ignore a test file', async () => {
    expect(await eslint.isPathIgnored(join(appRoot, 'tests/owner-policy-hook.test.ts'))).toBe(false)
  })

  it('does not ignore a source file', async () => {
    expect(await eslint.isPathIgnored(join(appRoot, 'src/composition.ts'))).toBe(false)
  })

  it('reports an unused variable in a test file as an error', async () => {
    const [result] = await eslint.lintText('const unusedProbe: number = 1\n', {
      filePath: join(appRoot, 'tests/lint-probe.test.ts'),
    })
    expect(result?.messages.map((message) => message.ruleId)).toEqual([
      '@typescript-eslint/no-unused-vars',
    ])
    expect(result?.errorCount).toBe(1)
  })
})
