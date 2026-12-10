import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The standalone and npm builds inline the version (tools/build-sea.mjs, tools/build-npm.mjs). */
declare const __LOOPCLAW_VERSION__: string | undefined

/**
 * The installed LoopClaw version. A bundled build has it inlined; a checkout reads the app's
 * `package.json`, one or two levels above the compiled module (`dist/` or `dist/<area>/`), and
 * accepts only a manifest named `loopclaw`. `unknown` when neither is there.
 */
export function loopclawVersion(here: string = dirname(fileURLToPath(import.meta.url))): string {
  if (typeof __LOOPCLAW_VERSION__ === 'string') return __LOOPCLAW_VERSION__
  for (const candidate of [join(here, '..', 'package.json'), join(here, '..', '..', 'package.json')]) {
    let pkg: { name?: unknown; version?: unknown }
    try {
      pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown }
    } catch {
      // Not there, or not JSON: try the next candidate.
      continue
    }
    if (pkg.name === 'loopclaw' && typeof pkg.version === 'string') return pkg.version
  }
  return 'unknown'
}
