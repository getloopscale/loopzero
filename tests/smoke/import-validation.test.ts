import { describe, it, expect, beforeAll } from 'vitest'
import { execSync, execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  BUILD_HOOK_TIMEOUT_MS,
  buildLoopZeroPackageOnce,
} from '../integration/_helpers/build-loopzero-package.js'

const loopZeroDistDir = resolve(__dirname, '../../packages/loopzero/dist')
// create-loopzero was absorbed into create-loopzero (ADR-0023). The live, published
// scaffolder package is create-loopzero — validate its build outputs here.
const createLoopZeroDistDir = resolve(__dirname, '../../packages/create-loopzero/dist')

describe('Smoke: Package Build Outputs', () => {
  beforeAll(() => {
    // Shared mutex-guarded build of loopzero; create-loopzero built separately if missing
    buildLoopZeroPackageOnce()
    if (!existsSync(resolve(createLoopZeroDistDir, 'cli.js'))) {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- developer-local smoke test
      execSync('pnpm --filter create-loopzero build', {
        cwd: resolve(__dirname, '../..'),
        stdio: 'pipe',
      })
    }
  }, BUILD_HOOK_TIMEOUT_MS)

  describe('loopzero package dist/', () => {
    it('should have dist/index.js', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'index.js'))).toBe(true)
    })

    it('should have dist/index.d.ts', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'index.d.ts'))).toBe(true)
    })

    it('should have dist/server/index.js', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'server/index.js'))).toBe(true)
    })

    it('should have dist/server/index.d.ts', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'server/index.d.ts'))).toBe(true)
    })

    it('should have dist/vite-plugin/index.js', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'vite-plugin/index.js'))).toBe(true)
    })

    it('should have dist/vite-plugin/index.d.ts', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'vite-plugin/index.d.ts'))).toBe(true)
    })

    it('should have dist/cli/index.js', () => {
      expect(existsSync(resolve(loopZeroDistDir, 'cli/index.js'))).toBe(true)
    })

    it('should have shebang in CLI', () => {
      const content = readFileSync(resolve(loopZeroDistDir, 'cli/index.js'), 'utf-8')
      expect(content.startsWith('#!/usr/bin/env node')).toBe(true)
    })

    it('should have exactly one shebang in CLI (no duplicate)', () => {
      const content = readFileSync(resolve(loopZeroDistDir, 'cli/index.js'), 'utf-8')
      const shebangs = content.match(/^#!\/usr\/bin\/env node$/gm)
      expect(shebangs).toHaveLength(1)
    })
  })

  describe('create-loopzero package dist/', () => {
    it('should have dist/cli.js', () => {
      expect(existsSync(resolve(createLoopZeroDistDir, 'cli.js'))).toBe(true)
    })

    it('should have shebang in CLI', () => {
      const content = readFileSync(resolve(createLoopZeroDistDir, 'cli.js'), 'utf-8')
      expect(content.startsWith('#!/usr/bin/env node')).toBe(true)
    })

    it('should have templates accessible from dist/', () => {
      // Templates live at packages/create-loopzero/templates/ (sibling to dist/).
      // Template set narrowed to `default`-only per ADR-0023 (dashboard/api-only
      // removed) — polyglot backends come via the --backend flag, not extra templates.
      const templatesDir = resolve(createLoopZeroDistDir, '..', 'templates')
      expect(existsSync(resolve(templatesDir, 'default'))).toBe(true)
    })
  })
})

describe('Smoke: Import Validation from dist/', () => {
  it('exposes the config() builder from loopzero dist (M31 builder-only)', async () => {
    const mod = await import('../../packages/loopzero/dist/index.js')
    expect(typeof mod.config).toBe('function')
    // The legacy defineConfig is removed from the public API (ADR-0043 D1).
    expect((mod as Record<string, unknown>).defineConfig).toBeUndefined()
  })

  it('should import loadConfig from loopzero dist', async () => {
    const mod = await import('../../packages/loopzero/dist/index.js')
    expect(typeof mod.loadConfig).toBe('function')
  })

  it('should import loopZeroPlugin from loopzero dist', async () => {
    const mod = await import('../../packages/loopzero/dist/index.js')
    expect(typeof mod.loopZeroPlugin).toBe('function')
  })

  it('should import validateProjectStructure from loopzero dist', async () => {
    const mod = await import('../../packages/loopzero/dist/index.js')
    expect(typeof mod.validateProjectStructure).toBe('function')
  })

  it('exposes the route() builder from loopzero/server dist (M31 builder-only)', async () => {
    const mod = await import('../../packages/loopzero/dist/server/index.js')
    expect(typeof mod.route).toBe('function')
    // The legacy define* functions are removed from the public API (ADR-0043 D1).
    expect((mod as Record<string, unknown>).defineRoute).toBeUndefined()
  })

  it('exposes the action() builder from loopzero/server dist (M31 builder-only)', async () => {
    const mod = await import('../../packages/loopzero/dist/server/index.js')
    expect(typeof mod.action).toBe('function')
    expect((mod as Record<string, unknown>).defineAction).toBeUndefined()
  })

  it('exposes the middleware() builder from loopzero/server dist (M31 builder-only)', async () => {
    const mod = await import('../../packages/loopzero/dist/server/index.js')
    expect(typeof mod.middleware).toBe('function')
    expect((mod as Record<string, unknown>).defineMiddleware).toBeUndefined()
  })

  it('should import cookie helpers from loopzero/server dist', async () => {
    const mod = await import('../../packages/loopzero/dist/server/index.js')
    expect(typeof mod.getCookie).toBe('function')
    expect(typeof mod.setCookie).toBe('function')
    expect(typeof mod.deleteCookie).toBe('function')
  })

  it('should import loopZeroPlugin from loopzero/vite-plugin dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/vite-plugin/index.js')) as {
      loopZeroPlugin: unknown
    }
    expect(typeof mod.loopZeroPlugin).toBe('function')
  })

  it('should import loopZeroFetch from loopzero/client dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/client/index.js')) as {
      loopZeroFetch: unknown
    }
    expect(typeof mod.loopZeroFetch).toBe('function')
  })

  it('should import LoopZeroFetchError from loopzero/client dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/client/index.js')) as {
      LoopZeroFetchError: unknown
    }
    expect(typeof mod.LoopZeroFetchError).toBe('function')
  })

  // The action surface #453 added, asserted on the BUILT entry rather than on `src/`.
  // `client-action-surface.test.ts` covers the source barrel; it cannot see a symbol that the
  // bundler drops on the way to `dist/`, and the consumer only ever holds `dist/`. Each name is
  // checked one at a time, matching the two above, so a failure says which one went missing.
  it('should import useAction from loopzero/client dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/client/index.js')) as {
      useAction: unknown
    }
    expect(typeof mod.useAction).toBe('function')
  })

  it('should import ActionClient from loopzero/client dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/client/index.js')) as {
      ActionClient: unknown
    }
    expect(typeof mod.ActionClient).toBe('function')
  })

  // The error hierarchy travels with the hook: `useAction` hands back an `ActionError`, and a
  // component narrowing it must not have to import the SERVER barrel into a browser bundle to do
  // so. A dropped re-export here would put it back in that position silently.
  it('should import the action error hierarchy from loopzero/client dist', async () => {
    const mod = (await import('../../packages/loopzero/dist/client/index.js')) as {
      ActionError: unknown
      ActionInputError: unknown
      isActionError: unknown
      isInputError: unknown
    }
    expect(typeof mod.ActionError).toBe('function')
    expect(typeof mod.ActionInputError).toBe('function')
    expect(typeof mod.isActionError).toBe('function')
    expect(typeof mod.isInputError).toBe('function')
  })

  it('should run CLI --help without error', () => {
    // `execFileSync` with an argv array, not a command string: the paths interpolated here are
    // absolute and come from wherever the repository happens to sit, so a directory with a
    // space (or anything the shell treats as syntax) changed what ran. No shell, no parsing
    // (CodeQL `js/shell-command-injection-from-environment`).
    const output = execFileSync(
      process.execPath,
      [resolve(loopZeroDistDir, 'cli/index.js'), '--help'],
      {
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    expect(output).toContain('loopzero')
  })
})

describe('Smoke: Package.json Validation', () => {
  it('loopzero exports should point to dist/', () => {
    const pkg = JSON.parse(readFileSync(resolve(loopZeroDistDir, '../package.json'), 'utf-8'))
    expect(pkg.exports['.'].import).toBe('./dist/index.js')
    expect(pkg.exports['.'].types).toBe('./dist/index.d.ts')
    expect(pkg.exports['./server'].import).toBe('./dist/server/index.js')
    expect(pkg.exports['./vite-plugin'].import).toBe('./dist/vite-plugin/index.js')
    expect(pkg.exports['./client'].import).toBe('./dist/client/index.js')
    expect(pkg.exports['./client'].types).toBe('./dist/client/index.d.ts')
  })

  it('loopzero bin should point to dist/', () => {
    const pkg = JSON.parse(readFileSync(resolve(loopZeroDistDir, '../package.json'), 'utf-8'))
    expect(pkg.bin.loopzero).toBe('./dist/cli/index.js')
  })

  it('loopzero files should include only dist', () => {
    const pkg = JSON.parse(readFileSync(resolve(loopZeroDistDir, '../package.json'), 'utf-8'))
    expect(pkg.files).toContain('dist')
    expect(pkg.files).not.toContain('src')
  })

  it('create-loopzero bin should point to dist/', () => {
    const pkg = JSON.parse(readFileSync(resolve(createLoopZeroDistDir, '../package.json'), 'utf-8'))
    expect(pkg.bin['create-loopzero']).toBe('./dist/cli.js')
  })

  it('create-loopzero files should include dist and templates', () => {
    const pkg = JSON.parse(readFileSync(resolve(createLoopZeroDistDir, '../package.json'), 'utf-8'))
    expect(pkg.files).toContain('dist')
    expect(pkg.files).toContain('templates')
  })
})

describe('Smoke: publint Validation', () => {
  beforeAll(() => {
    // Ensure build has been run (publint needs dist/)
    if (!existsSync(resolve(loopZeroDistDir, 'index.js'))) {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- developer-local smoke test
      execSync('pnpm build', { cwd: resolve(__dirname, '../..'), stdio: 'pipe' })
    }
  }, BUILD_HOOK_TIMEOUT_MS)

  // publint spawns `pnpm pack` under the hood — flakes at the default 5s under parallel load.
  it('loopzero should pass publint', () => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- developer-local smoke test
    const result = execSync('npx publint packages/loopzero', {
      cwd: resolve(__dirname, '../..'),
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    expect(result).toContain('All good')
  }, 30_000)

  it('create-loopzero should pass publint', () => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- developer-local smoke test
    const result = execSync('npx publint packages/create-loopzero', {
      cwd: resolve(__dirname, '../..'),
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    expect(result).toContain('All good')
  }, 30_000)
})
