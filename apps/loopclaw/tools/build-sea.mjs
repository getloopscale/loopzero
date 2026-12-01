/**
 * `build:sea`: a standalone distribution of `loopclaw` that runs on a machine without Node and
 * without a checkout (OC-122, OC-132). Run `pnpm build && pnpm build:web` first.
 *
 * Usage: `node tools/build-sea.mjs [outFile]` (default `dist/sea/loopclaw`). It writes two things
 * side by side, and both must be copied together:
 *
 * - `loopclaw`: a copy of the running `node` binary with `tools/sea-launcher.cjs` (which bundles
 *   `dist/cli.js`) injected as a single executable application. It answers every command line.
 * - `runtime/`: what is read from disk rather than embedded. `runtime/dist/service/` holds the
 *   service entries (`main.js`, `main-acp.js`, `import-main.js`, `tui/main.js`) bundled as ES
 *   modules, plus the WebAssembly files they load; `runtime/dist/web/assets/` the WebChat bundle;
 *   `runtime/node_modules/` the packages loaded by name at run time (`RUNTIME_PACKAGES`),
 *   among them the native addons `node-pty` and `better-sqlite3`, compiled for this Node; and `runtime/load-entry.cjs`, the loader the executable
 *   imports an entry through.
 *
 * `loopclaw start` re-executes the executable with `runtime/dist/service/main.js` as its argument,
 * which the launcher runs in service mode. `runtime/` mirrors the app's root, so a path a module
 * resolves from its compiled location (`new URL('../../dist/web/assets/', import.meta.url)` from
 * `dist/webchat/`) lands on the same layout from `runtime/dist/service/`.
 */
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

const APP_DIR = fileURLToPath(new URL('..', import.meta.url))
const POSTJECT = 'postject@1.0.0-alpha.6'
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'

export const RUNTIME_DIR_NAME = 'runtime'
/** Where the service bundles go inside `runtime/`: two levels down, as `dist/webchat/` is in the app. */
export const SERVICE_DIR = join('dist', 'service')
/** Must match `ENTRY_LOADER_NAME` in `tools/sea-launcher.cjs`. */
export const ENTRY_LOADER_NAME = 'load-entry.cjs'

/** Every process entry the command line starts as a child, by its path under `dist/` without `.js`. */
export const SERVICE_ENTRIES = {
  main: 'dist/main.js',
  'main-acp': 'dist/main-acp.js',
  'import-main': 'dist/import-main.js',
  'tui/main': 'dist/tui/main.js',
}

/**
 * Packages the service loads by name at run time, which the bundle therefore cannot contain. They
 * are copied to `runtime/node_modules/`, where a `require` from `runtime/dist/service/` finds them.
 *
 * - `addon`: a compiled `.node` file esbuild cannot embed; the package is also kept external.
 * - `owner`: a package that depends on it, the place it is resolved from (`.` is LoopClaw itself).
 * - `sourceOnly`: top-level directories needed only to compile the addon.
 * - `manifestOnly`: only `package.json` is read (a version lookup).
 *
 * Packages loaded through `createRequire(import.meta.url)` are found by `runtimeRequiredNames`, and
 * the build fails on one that is in neither this list nor `NOT_SHIPPED`. `node-pty` and
 * `jsonrepair` go through a stored `require` function that scan cannot see, so they are listed by hand.
 */
export const RUNTIME_PACKAGES = [
  { name: 'node-pty', owner: 'loopzero-sdk-pty', addon: true, sourceOnly: ['deps', 'src', 'third_party', 'scripts'] },
  { name: 'better-sqlite3', owner: 'loopzero', addon: true, sourceOnly: ['deps', 'src'] },
  { name: 'ws', owner: '.' },
  { name: 'jsonrepair', owner: 'loopzero-sdk' },
  { name: 'loopzero-sdk', owner: '.', manifestOnly: true },
  { name: 'loopzero-gateway', owner: '.', manifestOnly: true },
]

/**
 * Packages the service resolves at run time that the standalone runtime leaves out, and why. The
 * feature that needs one reports it missing when used, as it would in an install without it.
 */
export const NOT_SHIPPED = {
  '@playwright/mcp': 'the browser and meeting tools also need the browser proxy script and a Chrome; use an npm install for them',
}

/** Dependencies a runtime package declares that only its install-time build uses. */
export const BUILD_ONLY_DEPENDENCIES = ['node-addon-api', 'prebuild-install']

/** A standalone build that cannot be produced as asked; the message names what is missing. */
export class SeaBuildError extends Error {
  name = 'SeaBuildError'
}

/**
 * esbuild options for the executable's embedded script: CJS (a single executable runs a script,
 * not a module). `import.meta.url` is the location `dist/cli.js` would have inside `runtime/`, so
 * the command line spawns its entries from `runtime/dist/service/`.
 */
export function bundleOptions(version, outfile) {
  return {
    absWorkingDir: APP_DIR,
    entryPoints: ['tools/sea-launcher.cjs'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile,
    logLevel: 'warning',
    define: {
      __LOOPCLAW_VERSION__: JSON.stringify(version),
      'import.meta.url': '__loopclawImportMetaUrl',
    },
    banner: {
      js:
        "const __loopclawImportMetaUrl = require('node:url').pathToFileURL(require('node:path').join(" +
        `require('node:path').dirname(process.execPath), ${JSON.stringify(RUNTIME_DIR_NAME)}, ` +
        `${JSON.stringify(SERVICE_DIR)}, 'cli.js')).href;`,
    },
  }
}

/** `new URL('<relative>', import.meta.url)`: a file a module reads from beside its own location. */
const ASSET_REFERENCE = /new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g

/**
 * An esbuild plugin that records every `new URL('<relative>', import.meta.url)` in the modules it
 * bundles, as `{ importer, relativePath }`. The bundle moves the code but not those files.
 */
export function assetReferencePlugin(references) {
  return {
    name: 'loopclaw-asset-references',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.[cm]?js$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8')
        for (const match of source.matchAll(ASSET_REFERENCE)) {
          const relativePath = match[2]
          if (relativePath.startsWith('data:') || /^[a-z]+:/i.test(relativePath)) continue
          references.push({ importer: args.path, relativePath })
        }
        return undefined
      })
    },
  }
}

/** esbuild options for the service entries: ES modules (they use top-level await), split into shared chunks. */
export function serviceBundleOptions(version, outdir, references) {
  return {
    absWorkingDir: APP_DIR,
    entryPoints: SERVICE_ENTRIES,
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outdir,
    logLevel: 'error',
    external: [
      ...RUNTIME_PACKAGES.filter(({ addon }) => addon === true).flatMap(({ name }) => [name, `${name}/*`]),
      // Ink imports it only when DEV=true, and it is not installed: an npm install fails the same way.
      'react-devtools-core',
    ],
    define: { __LOOPCLAW_VERSION__: JSON.stringify(version) },
    // CommonJS dependencies inside an ES module bundle call `require`.
    banner: {
      js: "import { createRequire as __loopclawCreateRequire } from 'node:module'; const require = __loopclawCreateRequire(import.meta.url);",
    },
    plugins: [assetReferencePlugin(references)],
  }
}

function isInside(directory, path) {
  const rest = relative(directory, path)
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest)
}

/**
 * Copies each referenced file or directory to the same relative place from `serviceDir`, the
 * directory every bundled chunk lives in. A reference to JavaScript is code the bundle did not
 * include (a script some feature spawns as its own process): it is not copied and is returned in
 * `notShipped`, so the build can name the feature it leaves out.
 */
export function copyReferencedAssets(references, serviceDir, runtimeDir) {
  const copied = new Map()
  const notShipped = new Set()
  for (const { importer, relativePath } of references) {
    const source = resolve(dirname(importer), relativePath)
    if (/\.[cm]?js$/.test(relativePath)) {
      notShipped.add(source)
      continue
    }
    const target = resolve(serviceDir, relativePath)
    if (!isInside(runtimeDir, target)) {
      throw new SeaBuildError(`${importer} reads ${relativePath}, which lands at ${target}, outside ${runtimeDir}`)
    }
    const previous = copied.get(target)
    if (previous !== undefined) {
      if (previous !== source) throw new SeaBuildError(`${target} is wanted both from ${previous} and from ${source}`)
      continue
    }
    if (!existsSync(source)) {
      throw new SeaBuildError(`${importer} reads ${relativePath}, but ${source} does not exist (run pnpm build:web for the WebChat bundle)`)
    }
    mkdirSync(dirname(target), { recursive: true })
    cpSync(source, target, { recursive: true, dereference: true })
    copied.set(target, source)
  }
  return { copied: [...copied.keys()], notShipped: [...notShipped] }
}

/** `createRequire(import.meta.url)('<name>')` or `.resolve('<name>')`: a package loaded by name at run time. */
const RUNTIME_REQUIRE = /createRequire\w*\(\s*import\.meta\.url\s*\)(?:\.resolve)?\(\s*(['"])([^'"]+)\1/g

/** The package names the bundled files in `dir` load through `createRequire(import.meta.url)`, builtins left out. */
export function runtimeRequiredNames(dir) {
  const names = new Set()
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!String(file).endsWith('.js')) continue
    for (const match of readFileSync(join(dir, String(file)), 'utf8').matchAll(RUNTIME_REQUIRE)) {
      const specifier = match[2]
      if (specifier.startsWith('.') || specifier.startsWith('node:') || isBuiltin(specifier)) continue
      const parts = specifier.split('/')
      names.add(specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0])
    }
  }
  return [...names].sort()
}

/** The real directory of `name` as Node would resolve it from `fromDir`, walking up through `node_modules`. */
export function findPackageDir(name, fromDir) {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const manifest = join(dir, 'node_modules', name, 'package.json')
    if (existsSync(manifest)) return realpathSync(dirname(manifest))
    if (dirname(dir) === dir) throw new SeaBuildError(`cannot resolve ${name} from ${fromDir}; run pnpm install`)
  }
}

/**
 * Copies a runtime package and its dependencies, flat, into `nodeModulesDir`; for a manifest-only
 * package, its `package.json` alone. An addon's source and the prebuilt binaries of other platforms
 * are left out. Two versions of one name cannot share a flat directory, so that case fails the build.
 */
export function copyRuntimePackage(spec, nodeModulesDir, appDir = APP_DIR, platformArch = `${process.platform}-${process.arch}`) {
  const owner = spec.owner === '.' ? appDir : findPackageDir(spec.owner, appDir)
  if (spec.manifestOnly === true) {
    const dir = findPackageDir(spec.name, owner)
    mkdirSync(join(nodeModulesDir, spec.name), { recursive: true })
    copyFileSync(join(dir, 'package.json'), join(nodeModulesDir, spec.name, 'package.json'))
    const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return [`${spec.name}@${version} (package.json)`]
  }
  const versions = new Map()
  const copy = (name, fromDir, sourceOnly) => {
    const dir = findPackageDir(name, fromDir)
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    const known = versions.get(name)
    if (known !== undefined) {
      if (known !== manifest.version) {
        throw new SeaBuildError(`${name} is needed at ${known} and at ${manifest.version}; runtime/node_modules is flat`)
      }
      return
    }
    if (existsSync(join(nodeModulesDir, name))) {
      if (JSON.parse(readFileSync(join(nodeModulesDir, name, 'package.json'), 'utf8')).version !== manifest.version) {
        throw new SeaBuildError(`${name}@${manifest.version} collides with another version already in ${nodeModulesDir}`)
      }
      return
    }
    versions.set(name, manifest.version)
    cpSync(dir, join(nodeModulesDir, name), {
      recursive: true,
      dereference: true,
      filter: (path) => {
        const rest = relative(dir, path).split(/[\\/]/)
        if (rest[0] === 'node_modules') return false
        if (sourceOnly.includes(rest[0]) && rest.length === 1) return false
        if (rest[0] === 'prebuilds' && rest.length > 1 && rest[1] !== platformArch) return false
        return true
      },
    })
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      if (!BUILD_ONLY_DEPENDENCIES.includes(dependency)) copy(dependency, dir, [])
    }
  }
  copy(spec.name, owner, spec.sourceOnly ?? [])
  return [...versions].map(([name, version]) => `${name}@${version}`)
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { stdio: 'inherit' })
  if (result.status !== 0) throw new SeaBuildError(`build:sea: ${cmd} ${args.join(' ')} failed (exit ${result.status})`)
}

function requireBuilt(path, hint) {
  if (!existsSync(join(APP_DIR, path))) throw new SeaBuildError(`${join(APP_DIR, path)} does not exist; run ${hint} first`)
}

/** Builds `runtime/` beside `out`, replacing an earlier one whole so no stale chunk survives. */
export async function buildRuntime(runtimeDir, version) {
  for (const entry of Object.values(SERVICE_ENTRIES)) requireBuilt(entry, 'pnpm build')
  requireBuilt('dist/web/assets', 'pnpm build:web')
  rmSync(runtimeDir, { recursive: true, force: true })
  const serviceDir = join(runtimeDir, SERVICE_DIR)
  const references = []
  await build(serviceBundleOptions(version, serviceDir, references))
  const assets = copyReferencedAssets(references, serviceDir, runtimeDir)
  // The bundles are `.js` ES modules. The marker sits in their own directory, the nearest one Node
  // reads, because a copied asset may be some package's manifest one level up (Ink reads
  // `../package.json` for its version). Each copied native package carries its own.
  const typeMarker = join(serviceDir, 'package.json')
  if (existsSync(typeMarker)) throw new SeaBuildError(`${typeMarker} was written by a copied asset; the module type marker needs that place`)
  writeFileSync(typeMarker, `${JSON.stringify({ type: 'module', private: true }, null, 2)}\n`)
  writeFileSync(join(runtimeDir, ENTRY_LOADER_NAME), "'use strict'\nmodule.exports = (url) => import(url)\n")
  const unknown = runtimeRequiredNames(serviceDir).filter(
    (name) => !RUNTIME_PACKAGES.some((spec) => spec.name === name) && !(name in NOT_SHIPPED),
  )
  if (unknown.length > 0) {
    throw new SeaBuildError(`the service loads ${unknown.join(', ')} by name at run time; add each to RUNTIME_PACKAGES or NOT_SHIPPED in tools/build-sea.mjs`)
  }
  const packages = RUNTIME_PACKAGES.flatMap((spec) => copyRuntimePackage(spec, join(runtimeDir, 'node_modules')))
  return { assets, packages }
}

export async function main(argv) {
  const out = resolve(APP_DIR, argv[0] ?? 'dist/sea/loopclaw')
  const dir = dirname(out)
  mkdirSync(dir, { recursive: true })
  const { version } = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8'))
  const runtime = await buildRuntime(join(dir, RUNTIME_DIR_NAME), version)
  const bundle = join(dir, 'loopclaw.cjs')
  await build(bundleOptions(version, bundle))
  const blob = join(dir, 'sea-prep.blob')
  const config = join(dir, 'sea-config.json')
  writeFileSync(config, JSON.stringify({ main: bundle, output: blob, disableExperimentalSEAWarning: true }))
  run(process.execPath, ['--experimental-sea-config', config])
  rmSync(out, { force: true })
  copyFileSync(process.execPath, out)
  chmodSync(out, 0o755)
  run('npx', ['--yes', POSTJECT, out, 'NODE_SEA_BLOB', blob, '--sentinel-fuse', FUSE])
  const size = (path) => (statSync(path).isDirectory() ? readdirSync(path).reduce((sum, name) => sum + size(join(path, name)), 0) : statSync(path).size)
  process.stdout.write(`build:sea: ${out}\n`)
  process.stdout.write(`build:sea: ${join(dir, RUNTIME_DIR_NAME)} (${Math.round(size(join(dir, RUNTIME_DIR_NAME)) / 1_048_576)} MiB; packages: ${runtime.packages.join(', ')})\n`)
  for (const script of runtime.assets.notShipped) {
    process.stdout.write(`build:sea: not in the standalone runtime (a separate script a feature spawns): ${script}\n`)
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
