import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  bundleOptions,
  copyReferencedAssets,
  copyRuntimePackage,
  runtimeRequiredNames,
  SeaBuildError,
  SERVICE_ENTRIES,
  serviceBundleOptions,
} from './build-sea.mjs'

const scratch = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-build-sea-'))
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

function writePackage(dir, manifest, files = {}) {
  writeFile(join(dir, 'package.json'), JSON.stringify(manifest))
  for (const [name, content] of Object.entries(files)) writeFile(join(dir, name), content)
}

describe('build-sea', () => {
  it('bundles the launcher to one CJS file whose import.meta.url points into runtime/dist/service', () => {
    const options = bundleOptions('1.2.3', 'dist/sea/x.cjs')
    expect(options.entryPoints).toEqual(['tools/sea-launcher.cjs'])
    expect(options.format).toBe('cjs')
    expect(options.define.__LOOPCLAW_VERSION__).toBe('"1.2.3"')
    expect(options.define['import.meta.url']).toBe('__loopclawImportMetaUrl')
    expect(options.banner.js).toContain('"runtime"')
    expect(options.banner.js).toContain(JSON.stringify(join('dist', 'service')))
    expect(options.banner.js).toContain("'cli.js'")
  })

  it('bundles every service entry the command line spawns as ES modules with the addons kept external', () => {
    const options = serviceBundleOptions('1.2.3', '/out', [])
    expect(options.entryPoints).toBe(SERVICE_ENTRIES)
    expect(Object.keys(SERVICE_ENTRIES).sort()).toEqual(['import-main', 'main', 'main-acp', 'tui/main'])
    expect(options.format).toBe('esm')
    expect(options.splitting).toBe(true)
    expect(options.external).toEqual(expect.arrayContaining(['node-pty', 'better-sqlite3']))
    expect(options.external).not.toContain('ws')
  })

  it('copies a referenced file and directory to the same place relative to the service directory', () => {
    const app = tempDir()
    const runtime = join(tempDir(), 'runtime')
    const serviceDir = join(runtime, 'dist', 'service')
    writeFile(join(app, 'node_modules', 'q', 'dist', 'module.wasm'), 'wasm')
    writeFile(join(app, 'dist', 'web', 'assets', 'app.js'), 'page')
    const references = [
      { importer: join(app, 'node_modules', 'q', 'dist', 'index.js'), relativePath: 'module.wasm' },
      { importer: join(app, 'dist', 'webchat', 'page.js'), relativePath: '../../dist/web/assets/' },
      { importer: join(app, 'packages', 'host', 'dist', 'browser', 'index.js'), relativePath: './proxy-entry.js' },
    ]

    const result = copyReferencedAssets(references, serviceDir, runtime)

    expect(readFileSync(join(serviceDir, 'module.wasm'), 'utf8')).toBe('wasm')
    expect(readFileSync(join(runtime, 'dist', 'web', 'assets', 'app.js'), 'utf8')).toBe('page')
    expect(result.notShipped).toEqual([join(app, 'packages', 'host', 'dist', 'browser', 'proxy-entry.js')])
  })

  it('refuses a referenced asset that would land outside the runtime directory', () => {
    const app = tempDir()
    const runtime = join(tempDir(), 'runtime')
    writeFile(join(app, 'a', 'secret.txt'), 'x')
    const references = [{ importer: join(app, 'a', 'b', 'c', 'index.js'), relativePath: '../../../../../../secret.txt' }]
    expect(() => copyReferencedAssets(references, join(runtime, 'dist', 'service'), runtime)).toThrow(SeaBuildError)
  })

  it('refuses a referenced asset that does not exist and names it', () => {
    const app = tempDir()
    const runtime = join(tempDir(), 'runtime')
    const references = [{ importer: join(app, 'dist', 'webchat', 'page.js'), relativePath: '../../dist/web/assets/' }]
    expect(() => copyReferencedAssets(references, join(runtime, 'dist', 'service'), runtime)).toThrow(/pnpm build:web/)
  })

  it('finds the package names a bundle loads through createRequire(import.meta.url), builtins left out', () => {
    const dir = tempDir()
    writeFile(
      join(dir, 'chunk.js'),
      [
        'createRequire(import.meta.url)("ws");',
        "createRequire2(import.meta.url)('loopzero-sdk/package.json');",
        'createRequire(import.meta.url).resolve("@playwright/mcp/package.json");',
        'createRequire(import.meta.url)("node:fs"); createRequire(import.meta.url)("path"); createRequire(import.meta.url)("./local.js");',
      ].join('\n'),
    )
    expect(runtimeRequiredNames(dir)).toEqual(['@playwright/mcp', 'loopzero-sdk', 'ws'])
  })

  it('copies a runtime package with its dependencies, without addon sources, build-only dependencies or foreign prebuilds', () => {
    const app = tempDir()
    const modules = join(app, 'node_modules')
    writePackage(join(modules, 'owner'), { name: 'owner', version: '1.0.0' })
    writePackage(
      join(modules, 'addon'),
      { name: 'addon', version: '2.0.0', dependencies: { helper: '^1', 'prebuild-install': '^7' } },
      {
        'lib/index.js': 'module.exports = 1',
        'build/Release/addon.node': 'binary',
        'deps/sqlite.c': 'source',
        'prebuilds/linux-x64/addon.node': 'binary',
        'prebuilds/win32-x64/addon.node': 'binary',
      },
    )
    writePackage(join(modules, 'helper'), { name: 'helper', version: '1.5.0' }, { 'index.js': 'module.exports = 2' })
    const out = join(tempDir(), 'node_modules')

    const copied = copyRuntimePackage({ name: 'addon', owner: 'owner', addon: true, sourceOnly: ['deps'] }, out, app, 'linux-x64')

    expect(copied).toEqual(['addon@2.0.0', 'helper@1.5.0'])
    expect(existsSync(join(out, 'addon', 'build', 'Release', 'addon.node'))).toBe(true)
    expect(existsSync(join(out, 'addon', 'prebuilds', 'linux-x64', 'addon.node'))).toBe(true)
    expect(existsSync(join(out, 'addon', 'prebuilds', 'win32-x64'))).toBe(false)
    expect(existsSync(join(out, 'addon', 'deps'))).toBe(false)
    expect(existsSync(join(out, 'helper', 'index.js'))).toBe(true)
    expect(existsSync(join(out, 'prebuild-install'))).toBe(false)
  })

  it('copies only package.json of a manifest-only runtime package', () => {
    const app = tempDir()
    writePackage(join(app, 'node_modules', 'sdk'), { name: 'sdk', version: '0.1.2' }, { 'dist/index.js': 'x' })
    const out = join(tempDir(), 'node_modules')

    expect(copyRuntimePackage({ name: 'sdk', owner: '.', manifestOnly: true }, out, app)).toEqual(['sdk@0.1.2 (package.json)'])
    expect(existsSync(join(out, 'sdk', 'package.json'))).toBe(true)
    expect(existsSync(join(out, 'sdk', 'dist'))).toBe(false)
  })

  it('fails when two versions of one package would share the flat runtime node_modules', () => {
    const app = tempDir()
    writePackage(join(app, 'node_modules', 'helper'), { name: 'helper', version: '1.0.0' })
    const out = join(tempDir(), 'node_modules')
    writePackage(join(out, 'helper'), { name: 'helper', version: '9.9.9' })

    expect(() => copyRuntimePackage({ name: 'helper', owner: '.' }, out, app)).toThrow(/helper@1\.0\.0 collides/)
  })

  it('fails naming the package when it cannot be resolved', () => {
    const app = tempDir()
    expect(() => copyRuntimePackage({ name: 'absent', owner: '.' }, join(tempDir(), 'nm'), app)).toThrow(/cannot resolve absent/)
  })
})
