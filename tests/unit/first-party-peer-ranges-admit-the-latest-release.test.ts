import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * Every peer range a published package here declares on a first-party package admits that
 * package's latest release on npm.
 *
 * `loopzero@0.2.0` declared `loopzero-ui` as `^0.1.0` when `loopzero-ui` 0.2.0 was already out.
 * Under `^0` caret rules that range excludes 0.2.0, so `npm ci` of the latest of both answered
 * ERESOLVE (getloopscale/loopzero#33). A local install over an existing `node_modules` did not
 * fail, which is how the gap shipped. Nothing in the repository changes when a sibling repository
 * publishes a new minor, so the only place to see the drift is the registry.
 *
 * A range may also start at a version of this repository that the pending changesets will publish:
 * the two packages go out in the same release, so nobody can install the one without the other.
 *
 * Without network the case is skipped and says why: an offline run proves nothing about the
 * registry, and failing it would teach people to ignore the gate.
 */

const root = resolve(__dirname, '../..')
const FIRST_PARTY = (name: string): boolean =>
  name === 'loopzero' || name === 'create-loopzero' || name.startsWith('loopzero-')

interface Manifest {
  name: string
  version: string
  private?: boolean
  peerDependencies?: Record<string, string>
}

function publishedManifests(): Manifest[] {
  return readdirSync(join(root, 'packages'))
    .map(
      (dir) =>
        JSON.parse(readFileSync(join(root, 'packages', dir, 'package.json'), 'utf8')) as Manifest,
    )
    .filter((m) => m.private !== true)
}

type Version = [number, number, number]

const BUMPS = ['patch', 'minor', 'major']

/** The version the pending changesets give a package of this repository; its current one without any. */
function versionAfterChangesets({ name, version }: Manifest): Version {
  const [major, minor, patch] = parseVersion(version)
  const bumps = readdirSync(join(root, '.changeset'))
    .filter((file) => file.endsWith('.md'))
    .flatMap((file) => {
      const text = readFileSync(join(root, '.changeset', file), 'utf8')
      const line = text.split('\n').find((l) => /^['"]?([\w-]+)['"]?:/.exec(l)?.[1] === name)
      return line === undefined ? [] : [BUMPS.indexOf(line.split(':')[1]?.trim() ?? '')]
    })
  switch (Math.max(-1, ...bumps)) {
    case 2:
      return [major + 1, 0, 0]
    case 1:
      return [major, minor + 1, 0]
    case 0:
      return [major, minor, patch + 1]
    default:
      return [major, minor, patch]
  }
}

function parseVersion(text: string): Version {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  if (m === null) throw new Error(`not a plain release version: "${text}"`)
  return [Number(m[1]), Number(m[2]), Number(m[3])]
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/** The upper bound npm gives `^X.Y.Z`: the next major, or for 0.x the next minor, or for 0.0.x the next patch. */
function caretCeiling([maj, min, pat]: Version): Version {
  if (maj > 0) return [maj + 1, 0, 0]
  if (min > 0) return [0, min + 1, 0]
  return [0, 0, pat + 1]
}

/**
 * npm range semantics for the shapes the manifests here use: `^X.Y.Z`, `>=A`, `<B`, `>A`, `<=B`,
 * an exact version, space-joined comparators and `||` alternatives. Any other shape throws, so a
 * new form makes this test fail loudly instead of reading as "not admitted".
 */
function rangeAdmits(range: string, version: Version): boolean {
  return range.split('||').some((alternative) =>
    alternative
      .trim()
      .split(/\s+/)
      .every((comparator) => {
        const m = /^(\^|>=|<=|>|<|=)?(\d+\.\d+\.\d+)$/.exec(comparator)
        if (m === null)
          throw new Error(`unsupported range comparator "${comparator}" in "${range}"`)
        const bound = parseVersion(m[2] ?? '')
        const c = compare(version, bound)
        switch (m[1]) {
          case '^':
            return c >= 0 && compare(version, caretCeiling(bound)) < 0
          case '>=':
            return c >= 0
          case '<=':
            return c <= 0
          case '>':
            return c > 0
          case '<':
            return c < 0
          default:
            return c === 0
        }
      }),
  )
}

const NETWORK_FAILURE =
  /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ECONNRESET|ENETUNREACH|EHOSTUNREACH/

/** Answers per package name, so one unreachable registry costs one timeout, not one per case. */
const latestByName = new Map<string, string | undefined>()
let registryUnreachable = false

/** The `latest` dist-tag on npm, or `undefined` when the registry cannot be reached. */
function latestOnNpm(name: string): string | undefined {
  if (registryUnreachable) return undefined
  if (latestByName.has(name)) return latestByName.get(name)
  try {
    const version = execFileSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- fixed npm query, the name comes from a manifest here
      'npm',
      ['view', name, 'version', '--fetch-retries=0', '--fetch-timeout=10000'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 },
    ).trim()
    latestByName.set(name, version)
    return version
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: unknown }
    const text = `${String(failure.code ?? '')} ${String(failure.stderr ?? '')}`
    if (NETWORK_FAILURE.test(text)) {
      registryUnreachable = true
      return undefined
    }
    throw new Error(`npm view ${name} version failed: ${text}`, { cause: error })
  }
}

const manifests = publishedManifests()
const peers = manifests.flatMap((m) =>
  Object.entries(m.peerDependencies ?? {})
    .filter(([name]) => FIRST_PARTY(name))
    .map(([name, range]) => ({ owner: m.name, name, range })),
)

describe('first-party peer ranges against npm', () => {
  it('reads the cases from the manifests', () => {
    // `loopzero` declares `loopzero-ui`, the peer behind #33; an empty list would pass every case.
    expect(peers.map((p) => `${p.owner} -> ${p.name}`)).toContain('loopzero -> loopzero-ui')
  })

  it('reads ranges the way npm does', () => {
    expect(rangeAdmits('^0.1.0', [0, 2, 0])).toBe(false)
    expect(rangeAdmits('^0.1.0 || ^0.2.0', [0, 2, 1])).toBe(true)
    expect(rangeAdmits('>=0.1.0 <1.0.0', [0, 9, 3])).toBe(true)
    expect(rangeAdmits('>=0.1.0 <1.0.0', [1, 0, 0])).toBe(false)
    expect(rangeAdmits('^1.2.0', [1, 1, 9])).toBe(false)
  })

  it.for(peers)(
    '$owner admits the latest $name in "$range"',
    { timeout: 30_000 },
    ({ name, range }, ctx) => {
      const latest = latestOnNpm(name)
      if (latest === undefined) {
        ctx.skip(`the npm registry could not be reached, so the latest ${name} is unknown`)
        return
      }
      const sibling = manifests.find((m) => m.name === name)
      const next = sibling && versionAfterChangesets(sibling)
      const releasedTogether =
        next !== undefined && compare(next, parseVersion(latest)) > 0 && rangeAdmits(range, next)
      expect(
        releasedTogether || rangeAdmits(range, parseVersion(latest)),
        `npm has ${name}@${latest}, outside "${range}": an npm install of the latest of both fails with ERESOLVE`,
      ).toBe(true)
    },
  )
})
