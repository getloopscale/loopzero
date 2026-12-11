import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { subset, validRange } from 'semver'
import { describe, expect, it } from 'vitest'

/**
 * Every Node version LoopClaw declares in `engines.node` satisfies the `engines.node` of each of its
 * direct dependencies.
 *
 * `loopclaw@0.1.0` accepted Node `^22.16.0 || >=23.8.0` and pinned `unpdf` 2.1.0, which declares
 * `node >=24`. `npm install` on Node 22 printed `EBADENGINE`, and with `engine-strict=true` it fails
 * (getloopscale/loopzero#29). A dependency's engines field is only read at install time, so nothing
 * else in the suite notices it.
 *
 * The manifests read are the installed ones, under this app's `node_modules`, and each must be the
 * version the app pins: a stale copy left by an earlier install would answer for the wrong release.
 */

const app = join(__dirname, '..')

interface Manifest {
  name: string
  version: string
  engines?: { node?: string }
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/**
 * Mismatches that are tracked, each with the range it was filed for. An entry fails the case when the
 * dependency's range changes or the mismatch is gone, so it is removed instead of left to hide a
 * new one.
 */
const KNOWN_NARROWER: Readonly<Record<string, { node: string; issue: string }>> = {
  'better-sqlite3': {
    node: '20.x || 22.x || 23.x || 24.x || 25.x || 26.x',
    issue: 'getloopscale/loopzero#37',
  },
}

const read = (path: string): Manifest => JSON.parse(readFileSync(path, 'utf8')) as Manifest

const own = read(join(app, 'package.json'))
const supported = own.engines?.node ?? ''
// The npm package bundles the devDependencies its code imports (tools/build-npm.mjs), so their
// engines bind the install as much as those of the dependencies it installs.
const direct = Object.entries({ ...own.dependencies, ...own.optionalDependencies, ...own.devDependencies })

describe('the engines of the direct dependencies', () => {
  it('reads a Node range LoopClaw declares, and the dependencies it pins', () => {
    expect(validRange(supported), `engines.node of loopclaw: "${supported}"`).not.toBeNull()
    expect(direct.map(([name]) => name)).toContain('unpdf')
  })

  it.each(direct)('%s accepts every Node version LoopClaw accepts', (name, spec) => {
    const installed = read(join(app, 'node_modules', name, 'package.json'))
    if (/^\d+\.\d+\.\d+$/.test(spec)) {
      expect(installed.version, `the installed ${name} is the pinned release`).toBe(spec)
    }
    const required = installed.engines?.node
    const known = KNOWN_NARROWER[name]
    if (known !== undefined) {
      expect(required, `${name} changed its range since ${known.issue}: recheck it`).toBe(known.node)
      expect(
        subset(supported, required ?? '*'),
        `${name} accepts loopclaw's range now: close ${known.issue} and drop the entry`,
      ).toBe(false)
      return
    }
    if (required === undefined) return
    expect(
      subset(supported, required),
      `${name}@${installed.version} declares node "${required}", narrower than loopclaw's "${supported}": npm prints EBADENGINE on a Node version loopclaw supports`,
    ).toBe(true)
  })
})
