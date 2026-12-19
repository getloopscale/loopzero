/**
 * M48 (ecosystem-integration-guarantee) T3.1 — the SDK-family version ranges are CLOSED and
 * aligned to the framework's v4 floor. Guards the drift discovered during discovery: the root
 * devDep pinned a stale `^3.5.0` (so root-level tests resolved 3.5.0, not the framework's 4.0.2)
 * and the `loopzero-sdk-tools` peer was left open (`>=0.11.0`). A closed range is the install-time
 * half of the seam guarantee (the boot check + contract test are the runtime half).
 *
 * ## Rewritten (backlog B-M67-01, item 6)
 *
 * `test_sdk_tools_peer_is_closed_caret` demanded `peerDependencies['loopzero-sdk-tools'] === '^0.11.0'`.
 * Two things changed since, and neither was reflected here: the package moved from optional peer to
 * **dependency** (the `loopzero-agents/tools` subpath does a static `export *` from it — a missing
 * optional peer would break the import), and the line moved 15 minors. The guard went red by default,
 * and a permanently red guard trains the team to ignore red.
 *
 * The property it always meant to express is not the literal: it is that **no SDK-family range is
 * left open**, and that the manifest does not lie about where the dependency lives. This version
 * asserts that, and adds the lens that was missing — a `peerDependenciesMeta` entry with no matching
 * `peerDependencies` entry is inert metadata, a claim of optionality npm never reads.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const readPkg = (rel: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(ROOT, rel), 'utf8')) as Record<string, unknown>

/** A range is closed when it has a ceiling: caret/tilde, or an explicit `<`/`<=`. */
function isClosed(range: string): boolean {
  if (/^[\^~]/.test(range)) return true
  return /<=?\s*\d/.test(range)
}

const MANIFESTS = ['packages/loopzero/package.json', 'packages/agents/package.json'] as const
const BUCKETS = ['dependencies', 'peerDependencies'] as const

describe('SDK-family peer/version ranges are closed + aligned', () => {
  it('test_no_open_sdk_family_range_remains', () => {
    // A ceiling-less `>=0.11.0` lets the consumer inherit a new major without review — the original
    // M48 defect, and it applies to `dependencies` just as much as to `peerDependencies`.
    for (const manifest of MANIFESTS) {
      const pkg = readPkg(manifest)
      for (const bucket of BUCKETS) {
        const entries = (pkg[bucket] ?? {}) as Record<string, string>
        for (const [name, range] of Object.entries(entries)) {
          if (!name.startsWith('loopzero-sdk')) continue
          expect(isClosed(range), `${manifest} § ${bucket} declares an open ${name}=${range}`).toBe(
            true,
          )
        }
      }
    }
  })

  it('test_the_sdk_family_lives_in_exactly_one_bucket_per_manifest', () => {
    // Declaring the same package in `dependencies` and `devDependencies` with DIFFERENT ranges is the
    // failure mode ADR 0062 documented on the presenter: the suite runs against one version and the
    // consumer installs another, and the divergence only surfaces in production.
    for (const manifest of MANIFESTS) {
      const pkg = readPkg(manifest)
      const seen = new Map<string, { bucket: string; range: string }>()
      for (const bucket of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
        for (const [name, range] of Object.entries((pkg[bucket] ?? {}) as Record<string, string>)) {
          if (!name.startsWith('loopzero-sdk')) continue
          const prior = seen.get(name)
          if (prior !== undefined && prior.range !== range) {
            expect.fail(
              `${manifest} declares ${name} twice with different ranges: ` +
                `${prior.bucket}=${prior.range} vs ${bucket}=${range}`,
            )
          }
          seen.set(name, { bucket, range })
        }
      }
    }
  })

  it('test_every_peer_meta_entry_has_a_matching_peer', () => {
    // `peerDependenciesMeta` only qualifies an existing peer. An orphan entry makes nothing optional
    // — it merely asserts, in the published manifest, a contract npm never reads.
    for (const manifest of MANIFESTS) {
      const pkg = readPkg(manifest)
      const peers = (pkg.peerDependencies ?? {}) as Record<string, string>
      const meta = (pkg.peerDependenciesMeta ?? {}) as Record<string, unknown>
      for (const name of Object.keys(meta)) {
        expect(
          Object.hasOwn(peers, name),
          `${manifest} marks ${name} optional in peerDependenciesMeta but declares no such peer`,
        ).toBe(true)
      }
    }
  })

  it('test_root_devdep_sdk_spans_the_declared_range', () => {
    // The root devDep is what the workspace installs, so it spans the range the packages declare.
    // A narrower devDep would refuse the floor that dep-check's floor leg overrides the tree to.
    const root = readPkg('package.json')
    const dev = root.devDependencies as Record<string, string>
    // The workspace's own loopzero-agents needs 0.15.0, so the tree cannot install anything lower.
    expect(dev['loopzero-sdk']).toBe('>=0.15.0 <1.0.0')
  })

  it('test_the_published_packages_declare_the_sdk_range_of_the_current_line', () => {
    // The version line restarted at 0.1.0, and presenter calls nothing newer. loopzero peers the
    // floor of the loopzero-agents it depends on, 0.15.0, which is also the first SDK whose
    // `persistence` subpath exports `stateRoot` and `userRoot` (SDK CHANGELOG 0.15.0). host reads
    // `ServiceTier`, absent from 0.1.x, and takes the same 0.15.0 floor as the rest of the tree (#94).
    const floors: Record<string, string> = {
      'packages/loopzero/package.json': '>=0.15.0 <1.0.0',
      'packages/host/package.json': '>=0.15.0 <1.0.0',
      'packages/presenter/package.json': '>=0.1.0 <1.0.0',
    }
    for (const [manifest, expected] of Object.entries(floors)) {
      const peers = readPkg(manifest).peerDependencies as Record<string, string>
      expect(peers['loopzero-sdk'], manifest).toBe(expected)
    }
    // loopzero-agents depends on the SDK directly, and the same range as the peers: `^0.1.0` gave an
    // app on loopzero-sdk 0.2 a second copy of the SDK inside loopzero-agents.
    const agents = readPkg('packages/agents/package.json').dependencies as Record<string, string>
    expect(agents['loopzero-sdk']).toBe('>=0.15.0 <1.0.0')
    // 0.3.0 moved the computer tool to `loopzero-sdk-tools/computer`, which `./tools` re-exports.
    expect(agents['loopzero-sdk-tools']).toBe('>=0.3.0 <1.0.0')
    const root = readPkg('package.json') as { pnpm: { overrides: Record<string, string> } }
    // The tree runs on one exact SDK, and it has to be a release of the declared line.
    const override = root.pnpm.overrides['loopzero-sdk'] ?? ''
    expect(override, `the root override installs loopzero-sdk ${override}`).toMatch(
      /^0\.[1-9]\d*\.\d+$/,
    )
  })

  it('test_the_apps_pin_an_sdk_of_the_current_line', () => {
    for (const manifest of ['apps/loopcode/package.json', 'apps/loopclaw/package.json']) {
      const pkg = readPkg(manifest)
      const deps = {
        ...(pkg.dependencies as object),
        ...(pkg.devDependencies as object),
      } as Record<string, string>
      const pin = deps['loopzero-sdk'] ?? ''
      expect(pin, `${manifest} pins loopzero-sdk ${pin}`).toMatch(/^0\.[1-9]\d*\.\d+$/)
    }
  })

  it('test_floor_installs_tolerate_an_unused_patch_and_the_sdk_carries_none', () => {
    // dep-check installs other versions of a patched dependency; an unused patch must not abort
    // them (ERR_PNPM_UNUSED_PATCH). The SDK itself is installed as published, with no patch.
    const ws = readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8')
    expect(ws).toMatch(/^allowUnusedPatches:\s*true\s*$/m)
    const patched = (
      readPkg('package.json').pnpm as { patchedDependencies: Record<string, string> }
    ).patchedDependencies
    // The framework packages are unscoped, so they are told apart by name, not by a scope.
    const firstParty = (name: string) =>
      ['loopzero', 'create-loopzero', 'loopclaw'].includes(name.split('@')[0]) ||
      name.startsWith('loopzero-')
    expect(Object.keys(patched).filter(firstParty)).toEqual([])
  })

  it('test_isClosed_rejects_the_open_shapes', () => {
    // Negative lens over the oracle: if `isClosed` accepted everything, the first two tests would go
    // green without proving a thing.
    for (const open of ['>=0.11.0', '>0.11.0', '*', 'latest', '']) {
      expect(isClosed(open), `should reject "${open}"`).toBe(false)
    }
    for (const closed of ['^0.26.1', '~1.2.3', '>=0.2.0 <1.0.0', '>=1 <=2']) {
      expect(isClosed(closed), `should accept "${closed}"`).toBe(true)
    }
  })
})
