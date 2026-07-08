/**
 * Regression test — loopzero 0.2.2 fix.
 *
 * `cli/commands/build.ts` must invoke `loopZeroPluginAsync` (NOT the sync
 * `loopZeroPlugin`) because only the async factory returns the full Plugin[]
 * chain — including the `@loopzero/actions` virtual module + the typed-client
 * plugin + the services-typed-client plugin + @getloopscale/loopzero-ui auto-chain.
 *
 * Previous (broken in 0.2.1):
 *   const { loopZeroPlugin } = await import('../../vite-plugin/index.js')
 *   makeVitePlugins: (opts) => [react(), loopZeroPlugin(opts)].flat()
 *
 * Result: `pnpm build` of any app that imports `@loopzero/actions` (which is
 * any G3 consumer using `useAction(actions.foo)`) failed with:
 *   `Rollup failed to resolve import "@loopzero/actions" from app/...`
 *
 * Fix: switch to `loopZeroPluginAsync` + `AdapterBuildContext.makeVitePlugins`
 * accepts `Plugin[] | Promise<Plugin[]>`; `adapter-node.ts` awaits the call.
 *
 * This test reads `build.ts` source to assert the regression cannot recur
 * via a silent revert. A full integration test would require dogfood-style
 * E2E build — covered separately in `loopzero-build-succeeds.test.ts`.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const BUILD_TS = resolve(__dirname, '../../packages/loopzero/src/cli/commands/build.ts')
const ADAPTER_TYPES = resolve(__dirname, '../../packages/loopzero/src/adapters/types.ts')
const ADAPTER_NODE = resolve(__dirname, '../../packages/loopzero/src/adapters/node.ts')

describe('regression: build command wires loopZeroPluginAsync (0.2.2 fix)', () => {
  it('build.ts imports loopZeroPluginAsync (not sync loopZeroPlugin)', () => {
    // Given: the build command source
    const source = readFileSync(BUILD_TS, 'utf8')

    // When: we look at the vite-plugin import
    const importMatch = source.match(
      /const\s+\{\s*([A-Za-z, \n\t]+?)\s*\}\s*=\s*await\s+import\(['"]\.\.\/\.\.\/vite-plugin\/index\.js['"]\)/,
    )

    // Then: it must destructure `loopZeroPluginAsync`, NOT `loopZeroPlugin`
    expect(importMatch, 'build.ts must dynamically import from vite-plugin/index.js').not.toBeNull()
    const destructured = importMatch![1].trim()
    expect(destructured).toContain('loopZeroPluginAsync')
    expect(destructured).not.toMatch(/^loopZeroPlugin\b/) // bare `loopZeroPlugin` is the broken sync version
  })

  it('build.ts makeVitePlugins is async + spreads loopZeroPluginAsync result', () => {
    // Given: the build command source
    const source = readFileSync(BUILD_TS, 'utf8')

    // When: we look at the makeVitePlugins factory
    // Then: it must be `async (opts) =>` and `await loopZeroPluginAsync(...)`. Since #95 the call spreads
    // `opts` with the config dirs (`loopZeroPluginAsync({ ...opts, appDir, serverDir, agentsDir })`), so we
    // assert the async call + the opts spread rather than the exact `(opts)` literal.
    expect(source).toMatch(/makeVitePlugins:\s*async\s*\(/)
    expect(source).toMatch(/await loopZeroPluginAsync\(\s*\{?\s*\.\.\.opts/)
  })

  it('AdapterBuildContext.makeVitePlugins type accepts Promise<Plugin[]>', () => {
    // Given: the adapters/types.ts contract
    const source = readFileSync(ADAPTER_TYPES, 'utf8')

    // Then: the return type union must include Promise<Plugin[]>
    expect(source).toMatch(/makeVitePlugins\?:.*Plugin\[\]\s*\|\s*Promise<Plugin\[\]>/s)
  })

  it('adapter-node.ts awaits ctx.makeVitePlugins (both client + ssr builds)', () => {
    // Given: the node adapter source
    const source = readFileSync(ADAPTER_NODE, 'utf8')

    // Then: both viteBuild calls must `await ctx.makeVitePlugins(...)`
    const awaitCalls = source.match(/await\s+ctx\.makeVitePlugins\(/g) ?? []
    expect(
      awaitCalls.length,
      'expected 2 awaited makeVitePlugins calls (client + SSR build)',
    ).toBeGreaterThanOrEqual(2)
  })
})
