import { cpus } from 'node:os'

import { defineConfig } from 'vitest/config'

/**
 * `packages/loopzero/tests/**` ran in no project at all until this file existed
 * (getloopscale/loopzero#357). The package's `test` script says the tests run from
 * the root — `vitest.config.ts` there covers `tests/**` and the sibling packages,
 * and never included this one. Six files typechecked and never executed.
 */
export default defineConfig({
  test: {
    // Named here, not left to vitest's package.json default, because the root config extends this
    // file inline on a `--typecheck.enabled=false` run, and an inline project gets no default name.
    name: 'loopzero',
    // Default is os.availableParallelism(): one fork per core, each booting a full
    // test environment. Capping leaves headroom for the host, and costs no wall-clock
    // because the gain above this point was already noise when measured.
    maxWorkers: Math.max(2, cpus().length - 4),
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
