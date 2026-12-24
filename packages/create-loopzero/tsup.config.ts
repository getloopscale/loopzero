import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { defineConfig } from 'tsup'

/** Name to version of every public package in this repository, read when the build runs. */
function firstPartyVersions(): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const dir of readdirSync('..', { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    let manifest: { name?: unknown; version?: unknown; private?: unknown }
    try {
      manifest = JSON.parse(
        readFileSync(join('..', dir.name, 'package.json'), 'utf8'),
      ) as typeof manifest
    } catch {
      continue
    }
    if (manifest.private === true) continue
    if (typeof manifest.name === 'string' && typeof manifest.version === 'string') {
      versions[manifest.name] = manifest.version
    }
  }
  return versions
}

/**
 * The lowest `loopzero-sdk` that `loopzero` accepts beside it. The SDK lives in another repository,
 * so it has no version here to read, and a pin written by hand in the templates fell behind the
 * range: a caret on 0.x stays inside its minor, and `npm install` of a new app stopped (ERESOLVE).
 */
function sdkFloor(): string {
  const manifest = JSON.parse(readFileSync('../loopzero/package.json', 'utf8')) as {
    peerDependencies?: Record<string, string>
  }
  const range = manifest.peerDependencies?.['loopzero-sdk'] ?? ''
  const floor = /^>=(\d+\.\d+\.\d+)/.exec(range)?.[1]
  if (floor === undefined) {
    throw new Error(`loopzero's peer range on loopzero-sdk has no '>=x.y.z' floor: '${range}'`)
  }
  return floor
}

export default defineConfig({
  entry: {
    cli: 'src/cli.ts',
  },
  format: ['esm'],
  dts: false,
  sourcemap: true,
  // loopzero#154 — keep the mapping, drop the embedded sources.
  //
  // `sourcemap: true` alone shipped `sourcesContent`, which embeds the ORIGINAL TypeScript in the
  // published map. Measured on loopzero-agents before this change: 652K of a 1.2M `dist` was maps
  // (54%), and the largest one carried 303 889 bytes of source across 48 files. Nobody decided to
  // publish the sources — it fell out of the bundler default.
  //
  // `sourcesContent: false` keeps what the map is FOR (a readable stack trace pointing at file and
  // line) and drops what it was leaking. The alternative, turning sourcemaps off entirely, would
  // also take the stack traces, which is a real loss for a consumer debugging against our dist.
  esbuildOptions(options) {
    options.sourcesContent = false
  },
  clean: true,
  target: 'node20',
  banner: {
    js: '#!/usr/bin/env node',
  },
  external: ['cross-spawn'],
  // The scaffold pins the packages released with this build (src/first-party-pins.ts).
  define: {
    __FIRST_PARTY_VERSIONS__: JSON.stringify({
      ...firstPartyVersions(),
      'loopzero-sdk': sdkFloor(),
    }),
  },
})
