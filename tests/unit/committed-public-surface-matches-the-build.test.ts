/**
 * The committed public-surface baselines match the built declarations of `loopzero-agents` and
 * `loopzero`.
 *
 * The gate in `scripts/check-public-surface.mjs` ran in no script and no CI job, so both baselines
 * fell behind by hundreds of lines and the gate failed on a clean checkout. A gate that is always red
 * cannot point at the one change that broke the API (getloopscale/loopzero#14). This case runs the
 * script the way `check:all` and CI do, on the `dist/` they build first.
 *
 * Exit 2 means the script could not run, most often because a package was not built; it fails here
 * as well, because the script never reports that as a pass.
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..', '..')
const script = resolve(root, 'scripts', 'check-public-surface.mjs')

describe('the committed public surface', () => {
  it.for(['loopzero-agents', 'loopzero'])(
    'of %s matches its built declarations',
    { timeout: 120_000 },
    (pkg) => {
      const run = spawnSync(process.execPath, [script, pkg], { cwd: root, encoding: 'utf8' })
      expect(
        run.status,
        `check-public-surface ${pkg} exited ${String(run.status)}. After \`pnpm build:packages\`, ` +
          `a drift is refreshed with \`node scripts/check-public-surface.mjs ${pkg} --write\`.\n` +
          `${run.stdout}${run.stderr}`,
      ).toBe(0)
    },
  )
})
