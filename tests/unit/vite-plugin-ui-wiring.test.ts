import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * T3.3 — vite-plugin/index.ts auto-wires UI plugins via integrateUseLoopZeroUI.
 *
 * Static check: index.ts imports integrateUseLoopZeroUI, calls it in config()
 * with consumer-config detection, returns the plugins array via config()
 * hook return value.
 *
 * Functional coverage of integrateUseLoopZeroUI is in tests/unit/integrate-ui.test.ts.
 */

const VP = resolve(process.cwd(), 'packages/loopzero/src/vite-plugin/index.ts')

describe('T3.3 — vite-plugin wires integrateUseLoopZeroUI', () => {
  it('imports integrateUseLoopZeroUI', () => {
    const src = readFileSync(VP, 'utf-8')
    expect(src).toMatch(/import\s+\{\s*integrateUseLoopZeroUI\s*\}\s+from\s+['"]\.\/integrate-ui/)
  })

  it('config() hook is sync (auto-chain moved to loopZeroPluginAsync; no awaits left)', () => {
    const src = readFileSync(VP, 'utf-8')
    // Vite drops plugins returned from a child plugin's `config()` hook
    // (verified empirically 2026-05-23). The auto-chain moved to the
    // top-level `loopZeroPluginAsync` factory. The `config()` hook itself
    // is now sync — no awaits remain.
    expect(src).toMatch(/^\s*config\(\)/m)
  })

  it('loopZeroPluginAsync calls integrateUseLoopZeroUI with projectRoot + consumer-config detection', () => {
    const src = readFileSync(VP, 'utf-8')
    expect(src).toMatch(/integrateUseLoopZeroUI\(projectRoot/)
    expect(src).toMatch(/consumerTailwindConfig/)
    expect(src).toMatch(/consumerPostcssConfig/)
  })

  it('exports loopZeroPluginAsync that returns Plugin[] (Vite-canonical auto-chain)', () => {
    const src = readFileSync(VP, 'utf-8')
    // The auto-chain moved out of config()'s `plugins:` return (Vite drops
    // plugins returned that way) into a top-level `loopZeroPluginAsync` factory
    // that returns `[loopZeroPlugin, ...uiPlugins, ...servicesPlugins]`.
    // Consumers spread its result into the plugins array.
    expect(src).toMatch(/export\s+async\s+function\s+loopZeroPluginAsync/)
    expect(src).toMatch(
      /return\s*\[\s*loopZeroPlugin\(rootOrOptions\)\s*,\s*\.\.\.uiPlugins[\s\S]*\]/,
    )
  })

  it('findConsumerConfig helper walks for tailwind.config + postcss.config', () => {
    const src = readFileSync(VP, 'utf-8')
    expect(src).toMatch(/findConsumerConfig\(projectRoot,\s+['"]tailwind\.config['"]\)/)
    expect(src).toMatch(/findConsumerConfig\(projectRoot,\s+['"]postcss\.config['"]\)/)
  })
})
