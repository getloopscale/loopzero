import { cpus } from 'node:os'
import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  resolve: {
    alias: {
      'loopzero-http/guards': resolve(__dirname, '../http/src/guards-entry.ts'),
      'loopzero-http/runtime/node': resolve(__dirname, '../http/src/runtime-node.ts'),
      'loopzero-http': resolve(__dirname, '../http/src/index.ts'),
      // The subpath comes BEFORE the barrel: the alias is prefix-first, so mapping only
      // `loopzero-presenter` would make `loopzero-presenter/wire` resolve to the barrel and fail.
      'loopzero-presenter/wire': resolve(__dirname, '../presenter/src/wire/index.ts'),
      'loopzero-presenter': resolve(__dirname, '../presenter/src/index.ts'),
    },
  },
  test: {
    // Named here, not left to vitest's package.json default, because the root config extends this
    // file inline on a `--typecheck.enabled=false` run, and an inline project gets no default name.
    name: 'loopzero-agents',
    // Default is os.availableParallelism(): one fork per core, each booting a full
    // test environment. Capping leaves headroom for the host, and costs no wall-clock
    // because the gain above this point was already noise when measured.
    maxWorkers: Math.max(2, cpus().length - 4),
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // `tests/live/**` hits a real provider: excluded from the deterministic suite
    // (rules/testing.md § 3 — flaky-by-nature tests are not unit tests) and run on demand
    // via `npm run test:live`. It is still typechecked by the root tsconfig.
    exclude: ['**/node_modules/**', '**/dist/**', 'tests/live/**'],
    // `tests/type/*.test-d.ts` matched no `include` and no typecheck config, so six
    // type tests were compiled by `tsc` as ordinary source and asserted nothing —
    // `expectTypeOf` is inert without the typechecker driving it
    // (getloopscale/loopzero#357). The root project has carried this block since the
    // split; this package never got it.
    typecheck: {
      enabled: true,
      include: ['tests/**/*.test-d.ts'],
      // The PACKAGE's test tsconfig, not the root one. The root config expects the
      // whole monorepo built, and the CI job that runs this builds only
      // `loopzero-agents...` — so pointing at the root turned every unbuilt
      // sibling into `Cannot find module 'loopzero/client/core'`. This one carries
      // the package's own path mappings and includes `tests/**`.
      tsconfig: './tsconfig.test.json',
    },
  },
})
