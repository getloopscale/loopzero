/* eslint-disable security/detect-non-literal-fs-filename --
 * Scaffold transform. Mutates files inside the freshly-created target
 * directory whose absolute path is the function input. No HTTP input.
 */
/**
 * T4.1 — `--bare` transformation.
 *
 * Applied AFTER the default template is copied. Removes:
 *   - `@getloopscale/ui` from `package.json` dependencies
 *   - `app/page.tsx` agent-surface content (replaces with Hello LoopZero)
 *   - `server/routes/chat.ts` (mock chat — depends on LoopZeroUI events)
 *
 * EC-4: callers MUST wrap this in try/catch + `rmSync` rollback so a partial
 * transform never leaves the target dir in a broken state.
 */

import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

const HELLO_PAGE = `export default function Page() {
  return <h1>Hello LoopZero</h1>
}
`

export interface BareTransformOptions {
  /** Test-only — force a synthetic write failure to validate rollback path. */
  _testForceError?: string
}

export function applyBareTransform(targetDir: string, options: BareTransformOptions = {}): void {
  if (options._testForceError) {
    throw new Error(`Forced transform failure: ${options._testForceError}`)
  }

  // 1. Remove @getloopscale/ui from package.json deps
  const pkgPath = join(targetDir, 'package.json')
  if (existsSync(pkgPath)) {
    interface PartialPackageJson {
      dependencies?: Record<string, string>
      [key: string]: unknown
    }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as PartialPackageJson
    if (pkg.dependencies && '@getloopscale/ui' in pkg.dependencies) {
      delete pkg.dependencies['@getloopscale/ui']
    }
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
  }

  // 2. Replace app/page.tsx with Hello LoopZero
  const pagePath = join(targetDir, 'app/page.tsx')
  if (existsSync(pagePath)) {
    writeFileSync(pagePath, HELLO_PAGE)
  }

  // 3. Remove mock chat route (depends on AgentEvent type and LoopZeroUI deps)
  const chatPath = join(targetDir, 'server/routes/chat.ts')
  if (existsSync(chatPath)) {
    unlinkSync(chatPath)
  }
}
