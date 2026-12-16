import { createRequire } from 'node:module'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/** The part of esbuild's `build` this file reads. */
interface Metafile {
  inputs: Record<string, { imports: { path: string; external?: boolean }[] }>
}
type Build = (options: Record<string, unknown>) => Promise<{ metafile: Metafile }>

// The root has no esbuild of its own; tsx, a root dependency, has one.
const { build } = createRequire(createRequire(import.meta.url).resolve('tsx/package.json'))(
  'esbuild',
) as { build: Build }

const SERVER = resolve(import.meta.dirname, '../../packages/loopzero/src/server')

/** Every bare module the entry reaches, followed through its relative imports. */
async function externalImports(entry: string): Promise<string[]> {
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    metafile: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    logLevel: 'silent',
  })
  const found = new Set<string>()
  for (const input of Object.values(result.metafile.inputs)) {
    for (const reached of input.imports) if (reached.external) found.add(reached.path)
  }
  return [...found]
}

// `createLoopZeroHandler` loads app modules through tsx, which brings esbuild with it. A bundler
// that follows `loopzero/server/agent` put both in LoopClaw's npm bundle, so the handler has its own
// subpath and the agent building blocks reach neither.
describe('loopzero/server/agent', () => {
  it('reaches no tsx module', async () => {
    const reached = await externalImports(resolve(SERVER, 'agent/index.ts'))

    expect(reached.filter((name) => name === 'tsx' || name.startsWith('tsx/'))).toEqual([])
  })

  it('leaves the handler to loopzero/server/handler, which does reach tsx', async () => {
    const reached = await externalImports(resolve(SERVER, 'handler/index.ts'))

    expect(reached.some((name) => name.startsWith('tsx/'))).toBe(true)
  })
})
