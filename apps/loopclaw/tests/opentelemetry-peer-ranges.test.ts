import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// npm refuses to install a package whose own dependencies disagree about a peer. LoopClaw pins
// @opentelemetry/api and every OpenTelemetry package it lists declares the api range it accepts,
// so one stale pin makes `npm install loopclaw` stop with ERESOLVE. pnpm only warns, which is why
// the workspace install never showed it.

interface Manifest {
  readonly name: string
  readonly version: string
  readonly dependencies?: Record<string, string>
  readonly peerDependencies?: Record<string, string>
}

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const requireFromApp = createRequire(join(appRoot, 'package.json'))

function readManifest(path: string): Manifest {
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest
}

function installedManifest(packageName: string): Manifest {
  let directory = dirname(requireFromApp.resolve(packageName))
  for (;;) {
    try {
      const manifest = readManifest(join(directory, 'package.json'))
      if (manifest.name === packageName) return manifest
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`no package.json found for ${packageName}`)
    directory = parent
  }
}

function compare(left: string, right: string): number {
  const a = left.split('.').map(Number)
  const b = right.split('.').map(Number)
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

/** Understands the two forms OpenTelemetry publishes: `>=1.3.0 <1.10.0` and `^1.3.0`. */
function accepts(range: string, version: string): boolean {
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
  if (caret) {
    const lower = `${caret[1]}.${caret[2]}.${caret[3]}`
    const upper = `${Number(caret[1]) + 1}.0.0`
    return compare(version, lower) >= 0 && compare(version, upper) < 0
  }
  const bounded = /^>=(\d+\.\d+\.\d+) <(\d+\.\d+\.\d+)$/.exec(range)
  if (bounded) return compare(version, bounded[1]!) >= 0 && compare(version, bounded[2]!) < 0
  throw new Error(`unrecognised peer range "${range}": teach this test the new form`)
}

describe('OpenTelemetry dependencies', () => {
  const app = readManifest(join(appRoot, 'package.json'))
  const apiVersion = app.dependencies?.['@opentelemetry/api']
  const dependents = Object.keys(app.dependencies ?? {}).filter(
    (name) => name.startsWith('@opentelemetry/') && name !== '@opentelemetry/api',
  )

  it('pins @opentelemetry/api to an exact version', () => {
    expect(apiVersion).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it('lists OpenTelemetry packages to check', () => {
    expect(dependents.length).toBeGreaterThan(0)
  })

  it.each(dependents)('%s accepts the pinned @opentelemetry/api', (name) => {
    const manifest = installedManifest(name)
    const range = manifest.peerDependencies?.['@opentelemetry/api']
    expect(range, `${name}@${manifest.version} declares no api peer`).toBeDefined()
    expect(
      accepts(range!, apiVersion!),
      `${name}@${manifest.version} wants @opentelemetry/api ${range}, the app pins ${apiVersion}`,
    ).toBe(true)
  })
})
