/**
 * Neutral cross-product manifest (T1.4).
 *
 * Emitted by `loopzero build` at `<cwd>/node_modules/.loopzero/services.json` (schemaVersion 1).
 * Consumed by EVERY deploy adapter (Vercel, Node, Cloudflare, future LoopScaleCloud).
 *
 * Shape is INTENTIONALLY platform-neutral (ADR-0015 invariant + D5). No
 * `vercel`/`cloudflare`/`loopScaleCloud` keys — platform-specific tuning lives in
 * `loopzero.config.ts` and is read by each adapter's own code, NOT serialized
 * into this manifest.
 *
 * Topological ordering enforced (dependsOn-resolved deps first) so adapters
 * that need boot order (docker-compose, K8s) can consume the array verbatim.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
 * Manifest read/write paths are derived from the trusted `cwd` plus a fixed
 * subpath (`node_modules/.loopzero/services.json`). No user input flows into the path.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { ServiceDefinition, ServicesConfig } from '../schema.js'

/**
 * Plan v1.2 T2.2 — service shape enum, mirrored from
 * `loopscale-cloud/api/internal/source/services.schema.json`. Optional in
 * services.json v2; LoopScaleCloud Go-side defaults to `server` when absent.
 */
// `frontend` removed in simplify-deploy-loopzero-only v2.0 (D5) — LoopScaleCloud
// serves no static frontends; service shape is server | worker only.
export type ManifestServiceType = 'server' | 'worker'

export interface ManifestServiceEntry {
  name: string
  runtime: 'python' | 'node'
  /** Plan v1.2 T2.2 — service shape. Omit to keep default `server`. */
  type?: ManifestServiceType
  port: number
  proxy: string
  dev: string
  build?: string
  start: string
  openapi?: string
  healthcheck: string
  cors: boolean
  env?: Record<string, string>
  dependsOn?: string[]
  passSetCookie: boolean
}

/**
 * Plan v1.2 T2.1 — services.json now ships in 2 shapes:
 *
 *   v1 (deprecated, still accepted): { version: 1, services: [...] }
 *   v2 (current):                    { version: 2, project: <name>, services: [...] }
 *
 * `buildManifest()` selects which version to emit based on whether a
 * project name is supplied. Consumers (LoopScaleCloud Go-side validator)
 * accept both via the JSON Schema 7 `oneOf` block.
 */
export interface ServicesManifestV1 {
  version: 1
  services: ManifestServiceEntry[]
}

export interface ServicesManifestV2 {
  version: 2
  project: string
  services: ManifestServiceEntry[]
}

export type ServicesManifest = ServicesManifestV1 | ServicesManifestV2

/**
 * The build output directory and the one an earlier version used. Restated rather than imported
 * from `config/build-output.ts` because `services/` depends on no other module (ADR-0001 v3);
 * `tests/unit/services-manifest.test.ts` pins where the file lands.
 */
const SERVICES_MANIFEST_DIR = 'node_modules/.loopzero'
const LEGACY_SERVICES_MANIFEST_DIR = '.loopzero'
const MANIFEST_FILE = 'services.json'

let legacyManifestWarned = false

/**
 * Topological sort using Kahn's algorithm.
 * Returns service names in dependency order (deps before dependants).
 * Schema validation guarantees no cycles, no self-deps, no missing references —
 * but we still defensively handle missing deps as no-op.
 */
function topoSort(services: ServicesConfig): string[] {
  const names = Object.keys(services)
  const indeg: Record<string, number> = Object.fromEntries(names.map((n) => [n, 0]))
  const adj: Record<string, string[]> = Object.fromEntries(names.map((n) => [n, []]))

  // By code unit, not by collation: this comparator breaks ties in the topological
  // sort, so it decides service start order and the emitted manifest. A collated
  // order is derived from `LC_ALL` and would differ per machine
  // (getloopscale/loopzero#351). Inlined rather than imported: `server/_internal/` is
  // private to `server/` by architecture invariant 3, and one three-line
  // comparator is a cheaper duplicate than a new cross-module public util.
  const cmp = (a: string, b: string): number => {
    if (a < b) return -1
    if (a > b) return 1
    return 0
  }

  for (const name of names) {
    const deps = services[name].dependsOn ?? []
    for (const dep of deps) {
      if (!(dep in indeg)) continue
      adj[dep].push(name)
      indeg[name] = (indeg[name] ?? 0) + 1
    }
  }

  // Sort initial roots for determinism
  const queue: string[] = names.filter((n) => indeg[n] === 0).sort(cmp)
  const result: string[] = []
  while (queue.length > 0) {
    const cur = queue.shift()
    if (cur === undefined) break
    result.push(cur)
    const adjacent = (adj[cur] ?? []).slice().sort(cmp)
    for (const next of adjacent) {
      indeg[next] = (indeg[next] ?? 0) - 1
      if (indeg[next] === 0) {
        queue.push(next)
      }
    }
  }
  return result.length === names.length ? result : names // fallback (should not hit; schema rejects cycles)
}

function definitionToEntry(name: string, def: ServiceDefinition): ManifestServiceEntry {
  const entry: ManifestServiceEntry = {
    name,
    runtime: def.runtime,
    port: def.port,
    proxy: def.proxy,
    dev: def.dev,
    start: def.start,
    healthcheck: def.healthcheck,
    cors: def.cors,
    passSetCookie: def.passSetCookie,
  }
  // Plan v1.2 T2.2 — only emit `type` when explicitly set so v1 fixtures
  // (no type field at all) stay byte-identical.
  if (def.type !== undefined) entry.type = def.type
  if (def.build !== undefined) entry.build = def.build
  if (def.openapi !== undefined) entry.openapi = def.openapi
  if (def.env !== undefined) entry.env = def.env
  if (def.dependsOn !== undefined) entry.dependsOn = [...def.dependsOn]
  return entry
}

/**
 * Build a services manifest. Plan v1.2 T2.1: pass a `project` name to emit
 * v2; omit it to emit v1 (deprecated, still accepted by LoopScaleCloud; no removal
 * is scheduled).
 */
export function buildManifest(services: ServicesConfig, project?: string): ServicesManifest {
  const ordered = topoSort(services)
  const entries = ordered.map((name) => definitionToEntry(name, services[name]))
  if (project !== undefined && project.length > 0) {
    return { version: 2, project, services: entries }
  }
  return { version: 1, services: entries }
}

function manifestPath(cwd: string): string {
  return join(cwd, SERVICES_MANIFEST_DIR, MANIFEST_FILE)
}

/**
 * The file to read: the current one, or the one an earlier version wrote into `<cwd>/.loopzero/`
 * when only that one exists, warning once per process with the command that removes it.
 */
function readableManifestPath(cwd: string): string {
  const current = manifestPath(cwd)
  if (existsSync(current)) return current
  const legacy = join(cwd, LEGACY_SERVICES_MANIFEST_DIR, MANIFEST_FILE)
  if (!existsSync(legacy)) return current
  if (!legacyManifestWarned) {
    legacyManifestWarned = true
    console.warn(
      `[loopzero] Read ${legacy}, written by an earlier version. Builds now write ${current}; ` +
        'run `loopzero build`, then `loopzero migrate layout` to remove the old build output.',
    )
  }
  return legacy
}

/**
 * Write the manifest to `<cwd>/node_modules/.loopzero/services.json`.
 *
 * EC-6 fix: creates the directory recursively if absent (fresh project on first
 * `pnpm build` would otherwise hit ENOENT).
 */
export function writeManifest(cwd: string, manifest: ServicesManifest): void {
  const file = manifestPath(cwd)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf-8')
}

/**
 * Read the manifest from `<cwd>/node_modules/.loopzero/services.json`, or from the `.loopzero/`
 * an earlier version wrote it to when only that one exists.
 *
 * Returns null if the file does not exist (adapter's job to handle).
 * Throws with an actionable message if the file is malformed JSON.
 */
export function readManifest(cwd: string): ServicesManifest | null {
  const file = readableManifestPath(cwd)
  if (!existsSync(file)) return null
  const raw = readFileSync(file, 'utf-8')
  try {
    return JSON.parse(raw) as ServicesManifest
  } catch (err) {
    throw new Error(
      `failed to parse services.json at ${file}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    )
  }
}
