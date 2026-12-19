import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  BUILD_OUTPUT_DIR,
  LEGACY_BUILD_OUTPUT_DIR,
  TARGET_DIR_TO_PROJECT_ROOT,
} from '../../packages/loopzero/src/config/build-output.js'
import {
  _resetLegacyBuildOutputWarningForTests,
  resolveBuildOutputForRead,
} from '../../packages/loopzero/src/config/legacy-build-output.js'
import { writeBuildOutputPackageScope } from '../../packages/loopzero/src/cli/commands/build-output-scope.js'
import { loopZeroConfigSchema } from '../../packages/loopzero/src/config/schema.js'
import { resolveGeneratedTypesEmitters } from '../../packages/loopzero/src/vite-plugin/generated-types.js'

/**
 * The build output moved from `<project>/.loopzero/` to `<project>/node_modules/.loopzero/`, so the
 * project's `.loopzero/` holds only what a person writes. A build an earlier version left in the old
 * place is still read for one minor, with one warning that names the command that cleans it up.
 */
let project: string

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), 'lz-build-output-'))
  _resetLegacyBuildOutputWarningForTests()
})

afterEach(() => {
  rmSync(project, { recursive: true, force: true })
  vi.restoreAllMocks()
})

function writeBuild(dir: string): void {
  mkdirSync(join(dir, 'client'), { recursive: true })
  writeFileSync(join(dir, 'manifest.json'), '{}')
}

describe('where the build output goes', () => {
  it('defaults distDir to node_modules/.loopzero', () => {
    expect(BUILD_OUTPUT_DIR).toBe('node_modules/.loopzero')
    expect(loopZeroConfigSchema.parse({}).distDir).toBe(BUILD_OUTPUT_DIR)
  })

  it('writes the generated declarations under node_modules/.loopzero', () => {
    const emitters = resolveGeneratedTypesEmitters({ projectRoot: project })
    const expected = resolve(project, 'node_modules', '.loopzero')
    expect(emitters.client.distDir).toBe(expected)
    expect(emitters.actions.distDir).toBe(expected)
    expect(emitters.agents.distDir).toBe(expected)
  })

  it('climbs from a target directory under the build output back to the project root', () => {
    // `<project>/node_modules/.loopzero/cloudflare/worker.mjs` imports `<project>/src/...`.
    const targetDir = resolve(project, BUILD_OUTPUT_DIR, 'cloudflare')
    expect(resolve(targetDir, TARGET_DIR_TO_PROJECT_ROOT)).toBe(resolve(project))
  })
})

describe('reading a build an earlier version wrote into .loopzero/', () => {
  it('reads the new location when it holds a build, and says nothing', () => {
    writeBuild(join(project, BUILD_OUTPUT_DIR))
    writeBuild(join(project, LEGACY_BUILD_OUTPUT_DIR))
    const warn = vi.fn()

    const dir = resolveBuildOutputForRead(project, BUILD_OUTPUT_DIR, warn)

    expect(dir).toBe(resolve(project, BUILD_OUTPUT_DIR))
    expect(warn).not.toHaveBeenCalled()
  })

  it('falls back to .loopzero/ when only the old build exists, warning once with the migrate command', () => {
    writeBuild(join(project, LEGACY_BUILD_OUTPUT_DIR))
    const warn = vi.fn()

    const first = resolveBuildOutputForRead(project, BUILD_OUTPUT_DIR, warn)
    const second = resolveBuildOutputForRead(project, BUILD_OUTPUT_DIR, warn)

    expect(first).toBe(resolve(project, LEGACY_BUILD_OUTPUT_DIR))
    expect(second).toBe(first)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('loopzero migrate layout')
  })

  it('treats a legacy .loopzero/ holding only authored files as no build', () => {
    mkdirSync(join(project, LEGACY_BUILD_OUTPUT_DIR, 'rules'), { recursive: true })
    writeFileSync(join(project, LEGACY_BUILD_OUTPUT_DIR, 'LOOPZERO.md'), '# context')
    const warn = vi.fn()

    expect(resolveBuildOutputForRead(project, BUILD_OUTPUT_DIR, warn)).toBe(
      resolve(project, BUILD_OUTPUT_DIR),
    )
    expect(warn).not.toHaveBeenCalled()
  })

  it('never falls back when the project configured its own distDir', () => {
    writeBuild(join(project, LEGACY_BUILD_OUTPUT_DIR))
    const warn = vi.fn()

    expect(resolveBuildOutputForRead(project, 'out', warn)).toBe(resolve(project, 'out'))
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('the build output is an ES module scope of its own', () => {
  // Node stops its search for a package scope at a `node_modules` segment, so a file under
  // `node_modules/.loopzero/` no longer inherits the project's `"type": "module"`. Without a scope of
  // its own, the generated entries load as CommonJS and their top-level `await` fails to compile.
  it('writes a package.json that declares the files below it ES modules', () => {
    const out = join(project, BUILD_OUTPUT_DIR)

    writeBuildOutputPackageScope(out)

    const scope = JSON.parse(readFileSync(join(out, 'package.json'), 'utf-8')) as { type?: string }
    expect(scope.type).toBe('module')
  })

  it('writes nothing into a distDir outside node_modules, which keeps the project scope', () => {
    const out = join(project, 'out')

    writeBuildOutputPackageScope(out)

    expect(existsSync(join(out, 'package.json'))).toBe(false)
  })
})
