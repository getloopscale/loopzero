/**
 * T2.1 — Detect `@getloopscale/loopzero-ui` presence in the user's project.
 *
 * Uses `require.resolve` with explicit `paths` instead of `existsSync` so
 * pnpm-hoist layouts (LoopZeroUI at workspace root, app in `apps/<x>/`) still
 * detect correctly. Returns `{ enabled: false }` on any failure — never throws.
 */

/* eslint-disable security/detect-non-literal-fs-filename --
 * Reads `package.json` of `@getloopscale/loopzero-ui` via filesystem walk under `node_modules`.
 * Paths come from a controlled CLI/config inputs; this is a build-time tool.
 *
 * D13 invariant (ADR 0021): @getloopscale/loopzero-ui is ESM-only by design (`type: "module"`,
 * exports['.'] with no `require` condition). Do NOT use `createRequire(...).resolve()` —
 * `ERR_PACKAGE_PATH_NOT_EXPORTED` at runtime. Use a direct filesystem walk instead.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// The theme contract lives in core/contracts/ — config/, router/ and this plugin all need it and
// may not depend on each other. Re-exported here so existing importers keep working.
export {
  THEME_NAME_PATTERN,
  type BuiltinThemeName,
  type LoopZeroUIFonts,
  type LoopZeroUITheme,
} from '../core/contracts/loopzero-ui-theme.js'
import type { LoopZeroUIFonts, LoopZeroUITheme } from '../core/contracts/loopzero-ui-theme.js'

export interface LoopZeroUIConfig {
  theme: LoopZeroUITheme
  fonts: LoopZeroUIFonts
}

export interface LoopZeroUIDetectResult {
  enabled: boolean
  config: LoopZeroUIConfig
}

/**
 * Raw user config shape (from loopzero.config.ts > ui field).
 * `false` = opt-out (force disabled); object = explicit config; undefined = default.
 */
type RawLoopZeroUIConfig = false | undefined | { theme?: LoopZeroUITheme; fonts?: LoopZeroUIFonts }

/**
 * Resolve the LoopZeroUI config with defaults applied.
 * `false` → returns disabled defaults (caller checks `enabled`).
 */
export function resolveLoopZeroUIConfig(
  raw: { theme?: LoopZeroUITheme; fonts?: LoopZeroUIFonts } | undefined,
): LoopZeroUIConfig {
  return {
    theme: raw?.theme ?? 'violet-forge',
    fonts: raw?.fonts ?? 'bundled',
  }
}

/**
 * Detect whether `@getloopscale/loopzero-ui` is installed under `projectRoot` (or any
 * parent dir via Node module resolution — handles pnpm hoist).
 *
 * EC-1: uses `require.resolve` with `paths: [projectRoot]` not `existsSync`.
 * EC-5: corrupted installs (dir without an importable entry) fall through to disabled.
 * EC-9: theme validation happens in the Zod schema, not here.
 *
 * Note: we resolve a known subpath (`./styles.css`) instead of `./package.json`
 * or the root specifier because (a) `@getloopscale/loopzero-ui` declares `exports` with no
 * CJS entry, so `require.resolve('@getloopscale/loopzero-ui')` fails inside CJS contexts,
 * and (b) `./package.json` is not listed in `exports`. The `styles.css`
 * subpath IS exported and is exactly what entry-client imports — if it
 * resolves, the package is installed and usable.
 */
/** Resolver fn — abstracted so tests can stub Node's walk-up behavior. */
export type SubpathResolver = (specifier: string, projectRoot: string) => boolean

/**
 * D13 invariant: replace `require.resolve` with a filesystem walk that READS exports.
 *
 * Specifier shape: `<pkgScope>/<pkgName>/<subpath>` (e.g. `@getloopscale/loopzero-ui/styles.css`)
 * OR `<pkgName>/<subpath>` (e.g. `react/jsx-runtime`).
 *
 * Algorithm:
 *   1. Walk up node_modules from projectRoot (handles pnpm hoist + workspaces).
 *   2. At each candidate, read package.json and resolve the subpath through the exports field.
 *   3. If exports maps the subpath, check existsSync on the mapped path.
 *
 * Mimics Node ESM resolution without using createRequire (D13).
 */
function resolveExportSubpath(pkgRoot: string, subpath: string): string | null {
  const pkgJsonPath = join(pkgRoot, 'package.json')
  if (!existsSync(pkgJsonPath)) return null
  try {
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as {
      exports?: Record<string, unknown>
    }
    const exportKey = `./${subpath}`
    const exp = pkg.exports?.[exportKey]
    if (!exp) {
      // Fallback: try the direct path (dist/<subpath> is a common convention)
      const fallback = join(pkgRoot, 'dist', subpath)
      return existsSync(fallback) ? fallback : null
    }
    // exports value: string OR { import, require, default, types, ... }
    let target: string | undefined
    if (typeof exp === 'string') target = exp
    else if (typeof exp === 'object') {
      const e = exp as { import?: string; default?: string }
      target = e.import ?? e.default
    }
    if (!target) return null
    const cleaned = target.replace(/^\.\//, '')
    const candidate = join(pkgRoot, cleaned)
    return existsSync(candidate) ? candidate : null
  } catch {
    return null
  }
}

const defaultResolver: SubpathResolver = (specifier, projectRoot) => {
  const parts = specifier.split('/')
  const pkgName =
    parts[0]?.startsWith('@') && parts.length >= 2 ? `${parts[0]}/${parts[1]}` : parts[0]
  if (!pkgName) return false
  const subpath = specifier.slice(pkgName.length + 1)
  if (!subpath) return false
  // Walk up node_modules (handle pnpm hoist)
  let dir = projectRoot
  for (let depth = 0; depth < 10; depth++) {
    const pkgRoot = join(dir, 'node_modules', ...pkgName.split('/'))
    if (existsSync(pkgRoot)) {
      const resolved = resolveExportSubpath(pkgRoot, subpath)
      if (resolved) return true
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return false
}

/** Reads `<projectRoot>/package.json` and returns whether `@getloopscale/loopzero-ui`
 *  is declared as a (dev)dependency. Conservative gate: pnpm hoist still
 *  works because pnpm rewrites the consumer's package.json to include the
 *  declared dep, even when the install lives at the workspace root. */
function isDeclaredInPackageJson(projectRoot: string): boolean {
  try {
    const raw = readFileSync(join(projectRoot, 'package.json'), 'utf-8')
    const pkg = JSON.parse(raw) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      peerDependencies?: Record<string, string>
    }
    // `||` is intentional — any truthy version string (including '0.0.0')
    // counts as a declaration. `??` would let '' fall through, but version
    // strings are never empty.
    return Boolean(
      pkg.dependencies?.['@getloopscale/loopzero-ui'] ??
      pkg.devDependencies?.['@getloopscale/loopzero-ui'] ??
      pkg.peerDependencies?.['@getloopscale/loopzero-ui'],
    )
  } catch {
    return false
  }
}

export function detectLoopZeroUI(
  projectRoot: string,
  rawConfig: RawLoopZeroUIConfig,
  resolver: SubpathResolver = defaultResolver,
): LoopZeroUIDetectResult {
  const config = resolveLoopZeroUIConfig(typeof rawConfig === 'object' ? rawConfig : undefined)

  // Explicit opt-out wins over detection
  if (rawConfig === false) {
    return { enabled: false, config }
  }

  // **Conservative gate** — require the dep to be DECLARED in the user's
  // package.json. Stops the monorepo workspace from being detected as
  // having LoopZeroUI inside fixtures that never asked for it (and would
  // 500 on the import).
  if (!isDeclaredInPackageJson(projectRoot)) {
    return { enabled: false, config }
  }

  // EC-1 + EC-5: prefer a subpath that's guaranteed to be in `exports`.
  // Try several known subpaths; success on any one means the package is usable.
  const probes = ['@getloopscale/loopzero-ui/styles.css', '@getloopscale/loopzero-ui/fonts.css']
  for (const probe of probes) {
    if (resolver(probe, projectRoot)) {
      return { enabled: true, config }
    }
  }
  return { enabled: false, config }
}
