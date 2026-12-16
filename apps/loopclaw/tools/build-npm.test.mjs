import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { build } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'

import {
  ABSENT_PACKAGES,
  chunkLocation,
  inlineManifestSource,
  installedNames,
  NpmBuildError,
  npmBundleOptions,
  npmEntries,
  owningPackage,
  packageNameOf,
  placeReferencedFiles,
  undeclaredLoads,
} from './build-npm.mjs'

/**
 * `build:npm` (getloopscale/loopzero#62, step 01): the npm package ships its JavaScript
 * dependencies bundled, so an install fetches a handful of packages instead of 642.
 */

const scratch = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-build-npm-'))
  scratch.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function writeFile(path, content) {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

describe('inlineManifestSource', () => {
  it('replaces a version lookup with the name and version Node would have found', () => {
    const dir = tempDir()
    writeFile(join(dir, 'node_modules/loopzero-sdk/package.json'), JSON.stringify({ name: 'loopzero-sdk', version: '0.4.4' }))
    const importer = join(dir, 'lib/index.js')
    const source = 'const v = createRequire(import.meta.url)("loopzero-sdk/package.json").version'

    const inlined = inlineManifestSource(source, importer)

    expect(inlined).toBe('const v = ({"name":"loopzero-sdk","version":"0.4.4"}).version')
  })

  it('handles a scoped package and a numbered createRequire', () => {
    const dir = tempDir()
    writeFile(join(dir, 'node_modules/@scope/pkg/package.json'), JSON.stringify({ name: '@scope/pkg', version: '1.0.0' }))

    const inlined = inlineManifestSource("createRequire2(import.meta.url)('@scope/pkg/package.json')", join(dir, 'a.js'))

    expect(inlined).toBe('({"name":"@scope/pkg","version":"1.0.0"})')
  })

  it('leaves a lookup Node could not resolve either', () => {
    const source = 'createRequire(import.meta.url)("not-installed-anywhere/package.json")'

    expect(inlineManifestSource(source, join(tempDir(), 'a.js'))).toBe(source)
  })
})

describe('chunkLocation', () => {
  it('gives a bundled CommonJS module the __dirname of the chunk it runs from', async () => {
    const dir = tempDir()
    writeFile(join(dir, 'src/legacy.cjs'), 'module.exports = () => [__dirname, __filename, typeof require]')
    writeFile(join(dir, 'src/entry.mjs'), "import where from './legacy.cjs'\nconsole.log(JSON.stringify(where()))")
    writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
    const location = chunkLocation()

    await build({
      absWorkingDir: dir,
      entryPoints: { entry: 'src/entry.mjs' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outdir: join(dir, 'out'),
      logLevel: 'error',
      ...location,
    })
    const printed = JSON.parse(execFileSync(process.execPath, [join(dir, 'out/entry.js')], { encoding: 'utf8' }))

    expect(printed).toEqual([join(dir, 'out'), join(dir, 'out/entry.js'), 'function'])
  })

  it('keeps a module that declares its own __dirname', async () => {
    const dir = tempDir()
    writeFile(join(dir, 'src/entry.mjs'), "const __dirname = 'mine'\nconsole.log(__dirname)")
    writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))

    await build({ absWorkingDir: dir, entryPoints: { entry: 'src/entry.mjs' }, bundle: true, platform: 'node', format: 'esm', outdir: join(dir, 'out'), logLevel: 'error', ...chunkLocation() })

    expect(execFileSync(process.execPath, [join(dir, 'out/entry.js')], { encoding: 'utf8' }).trim()).toBe('mine')
  })
})

describe('npmBundleOptions', () => {
  // loopclaw 0.6.1 to 0.6.3: esbuild renamed abort-controller's AbortSignal to AbortSignal2, and
  // node-fetch 2 (grammY's fetch) recognises a signal by `constructor.name === 'AbortSignal'`, so every
  // Telegram API call failed at once and the adapter timed out on start. 0.6.0, unbundled, connected.
  it('keeps the class names a bundled module compares at run time', async () => {
    const dir = tempDir()
    // The shape of abort-controller: a CommonJS module whose class shares its name with a global.
    writeFile(join(dir, 'src/polyfill.cjs'), 'class AbortSignal extends Object {}\nmodule.exports = { AbortSignal }')
    writeFile(
      join(dir, 'src/entry.mjs'),
      "import polyfill from './polyfill.cjs'\nexport const native = typeof AbortSignal\nconsole.log(Object.getPrototypeOf(new polyfill.AbortSignal()).constructor.name)",
    )
    writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module' }))
    const { keepNames } = npmBundleOptions({ version: '0.0.0', outdir: join(dir, 'out'), external: [], references: [], locationUsers: [], variableImporters: new Set(), appDir: dir })

    await build({ absWorkingDir: dir, entryPoints: { entry: 'src/entry.mjs' }, bundle: true, platform: 'node', format: 'esm', outdir: join(dir, 'out'), logLevel: 'error', keepNames })

    expect(execFileSync(process.execPath, [join(dir, 'out/entry.js')], { encoding: 'utf8' }).trim()).toBe('AbortSignal')
  })
})

describe('placeReferencedFiles', () => {
  const entries = { cli: 'dist/cli.js', 'proxy-entry': 'x/proxy-entry.js' }

  it('copies a WebAssembly file to the same place beside the chunks', () => {
    const app = tempDir()
    writeFile(join(app, 'node_modules/wasm-pkg/dist/module.wasm'), 'wasm')
    const serviceDir = join(app, 'dist/service')
    const references = [{ importer: join(app, 'node_modules/wasm-pkg/dist/index.mjs'), relativePath: 'module.wasm' }]

    const placed = placeReferencedFiles(references, serviceDir, app, entries)

    expect(placed).toEqual([join(serviceDir, 'module.wasm')])
    expect(readFileSync(join(serviceDir, 'module.wasm'), 'utf8')).toBe('wasm')
  })

  it('leaves the WebChat assets where the reference already points', () => {
    const app = tempDir()
    writeFile(join(app, 'dist/web/assets/app.js'), '')
    const references = [{ importer: join(app, 'dist/webchat/page.js'), relativePath: '../../dist/web/assets/' }]

    expect(placeReferencedFiles(references, join(app, 'dist/service'), app, entries)).toEqual([])
  })

  it('accepts a script reference that is an entry', () => {
    const app = tempDir()
    const references = [{ importer: join(app, 'node_modules/host/browser/index.js'), relativePath: './proxy-entry.js' }]

    expect(placeReferencedFiles(references, join(app, 'dist/service'), app, entries)).toEqual([])
  })

  it('refuses a script reference that no entry builds', () => {
    const app = tempDir()
    const references = [{ importer: join(app, 'node_modules/x/index.js'), relativePath: './worker.js' }]

    expect(() => placeReferencedFiles(references, join(app, 'dist/service'), app, entries)).toThrow(NpmBuildError)
  })

  it('skips the version lookups the package does not need', () => {
    const app = tempDir()
    const references = [{ importer: join(app, 'dist/cli.js'), relativePath: '../package.json' }]

    expect(placeReferencedFiles(references, join(app, 'dist/service'), app, entries)).toEqual([])
  })
})

describe('undeclaredLoads', () => {
  const metafile = (paths) => ({ outputs: { 'out/a.js': { imports: paths.map((path) => ({ path, kind: 'import-statement', external: true })) } } })

  it('names an external import the package does not install', () => {
    const serviceDir = tempDir()

    expect(undeclaredLoads(metafile(['left-out/sub', 'ws', 'node:fs', 'fs']), serviceDir, ['ws'])).toEqual(['left-out'])
  })

  it('names a package loaded by name at run time', () => {
    const serviceDir = tempDir()
    writeFile(join(serviceDir, 'chunk.js'), 'createRequire(import.meta.url)("by-name")')

    expect(undeclaredLoads(metafile([]), serviceDir, [])).toEqual(['by-name'])
  })

  it('accepts a package listed as absent', () => {
    const [absent] = Object.keys(ABSENT_PACKAGES)

    expect(undeclaredLoads(metafile([absent]), tempDir(), [])).toEqual([])
  })
})

describe('package helpers', () => {
  it('reads the package name of a specifier', () => {
    expect(packageNameOf('@scope/pkg/sub')).toBe('@scope/pkg')
    expect(packageNameOf('pkg/sub')).toBe('pkg')
    expect(packageNameOf('./local')).toBeUndefined()
    expect(packageNameOf('node:fs')).toBeUndefined()
    expect(packageNameOf('fs')).toBeUndefined()
  })

  it('finds the owning package past a package.json that only sets the module type', () => {
    const dir = tempDir()
    writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'owner' }))
    writeFile(join(dir, 'dist/esm/package.json'), JSON.stringify({ type: 'module' }))

    expect(owningPackage(join(dir, 'dist/esm/index.js'))).toBe('owner')
  })

  it('lists dependencies and optional dependencies as what the package installs', () => {
    expect(installedNames({ dependencies: { ws: '1' }, optionalDependencies: { 'better-sqlite3': '2' } })).toEqual(['better-sqlite3', 'ws'])
  })
})

describe('the LoopClaw manifest', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

  it('runs the bundled command line', () => {
    expect(manifest.bin).toEqual({ loopclaw: './dist/service/cli.js' })
    expect(manifest.scripts.prepublishOnly).toContain('build:npm')
  })

  it('builds an entry for every process the command line starts', () => {
    expect(Object.keys(npmEntries()).sort()).toEqual(
      ['cli', 'code-mode-quickjs-worker', 'import-main', 'main', 'main-acp', 'proxy-entry', 'skills-registry-main', 'tui/main'].sort(),
    )
    expect(existsSync(npmEntries()['proxy-entry'])).toBe(true)
    expect(existsSync(npmEntries()['code-mode-quickjs-worker'])).toBe(true)
  })
})
