/* eslint-disable security/detect-non-literal-fs-filename -- every path is built from this package's own location */
import { execSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PACKAGE = resolve(import.meta.dirname, '..')

/** Whether `dist/` was written after every input of the build. */
function distIsCurrent(): boolean {
  const built = join(PACKAGE, 'dist/index.d.ts')
  if (!existsSync(built)) return false
  const sources = readdirSync(join(PACKAGE, 'src'), { recursive: true, encoding: 'utf8' })
  const inputs = [...sources.map((file) => join('src', file)), 'tsup.config.ts', 'package.json']
  const builtAt = statSync(built).mtimeMs
  return inputs.every((file) => statSync(join(PACKAGE, file)).mtimeMs <= builtAt)
}

/**
 * Build `dist/` at most ONCE for the whole run, and only when it is older than its sources.
 *
 * `dist-build-validation` used to rebuild inside its own `beforeAll` while `bundle-size` read the
 * same directory from another worker — so the two raced and either could fail depending on timing.
 * A flaky test is a bug (rules/testing.md § 3), and the cause here was duplicated work, not the
 * assertions. Building once removes the race and the duplication.
 *
 * The age check removes the same race against another process: `pnpm check:all` builds every package
 * and then runs `tsc` beside the suite. A second build here wiped `dist/` while `tsc` read it, which
 * failed with TS7016 in each test that imports this package.
 */
export default function setup(): void {
  if (distIsCurrent()) return
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- the suite validates real build output
  execSync('npx tsup', { cwd: PACKAGE, stdio: 'pipe' })
}
