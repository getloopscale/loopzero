/**
 * `build:npm`: the code the npm package ships, bundled with esbuild into `dist/service/`
 * (getloopscale/loopzero#62, step 01). Run `pnpm build && pnpm build:web` first.
 *
 * On 2026-12-10, `npm install -g loopclaw@0.6.0` fetched 642 packages and took 176 to 227 s in a
 * clean container, against 80 to 135 s and 334 packages for OpenClaw 2026.12.7 measured in the same
 * minutes. The time goes to npm fetching packages one by one, so the package now carries its
 * JavaScript dependencies inside the bundle and declares only what cannot be bundled: native
 * addons, packages a dependency loads by a name held in a variable, and files a feature runs as
 * their own process. Those are the `dependencies` and `optionalDependencies` of `package.json`,
 * and every other package is a `devDependency` the bundle absorbs.
 *
 * The layout keeps every path the code computes from its own location: the bundles sit two levels
 * down, as `dist/webchat/page.js` does, so `new URL('../../dist/web/assets/', import.meta.url)`
 * still lands on the WebChat bundle, and `cli.js` finds `main.js`, `main-acp.js`, `import-main.js`
 * and `tui/main.js` beside it.
 */
import { existsSync, mkdirSync, cpSync, readFileSync, rmSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { build } from 'esbuild'

import { assetReferencePlugin, runtimeRequiredNames, SERVICE_DIR, SERVICE_ENTRIES } from './build-sea.mjs'

const APP_DIR = fileURLToPath(new URL('..', import.meta.url))

/** A bundle that cannot be produced as asked; the message names what is missing or unexpected. */
export class NpmBuildError extends Error {
  name = 'NpmBuildError'
}

/**
 * The browser tools start this file as their own process, from beside the code that resolves it.
 * `loopzero-host` exports only the `import` condition, so it is resolved as an import.
 */
function browserProxyEntry() {
  return join(dirname(fileURLToPath(import.meta.resolve('loopzero-host/browser'))), 'proxy-entry.js')
}

/** The QuickJS worker of code mode, which loopzero-agents starts from beside its own chunk. */
function codeModeWorkerEntry() {
  return join(dirname(fileURLToPath(import.meta.resolve('loopzero-agents'))), 'code-mode-quickjs-worker.js')
}

/** Every file the package runs, by its path under `dist/service/` without `.js`. */
export function npmEntries() {
  return {
    ...SERVICE_ENTRIES,
    cli: 'dist/cli.js',
    'skills-registry-main': 'dist/skills-registry-main.js',
    'proxy-entry': browserProxyEntry(),
    'code-mode-quickjs-worker': codeModeWorkerEntry(),
  }
}

/**
 * Relative files the bundled code reads that the package does not need, and why. Each is read
 * only after a check that keeps a missing file harmless.
 */
export const UNSHIPPED_REFERENCES = {
  '../../dist/code-mode-quickjs-worker.js':
    "where loopzero-agents looks for its code mode worker when it runs from its sources; it checks beside its chunk first, and the bundle places the worker there",
  '../package.json':
    'the version lookups of cli.js and Ink: LoopClaw inlines its version (__LOOPCLAW_VERSION__), and Ink reads its own only with DEV=true, inside a try',
}

/**
 * Packages the bundle imports that no install provides, and why that is the behaviour LoopClaw had
 * before it was bundled. A missing one fails only the feature that asks for it.
 */
export const ABSENT_PACKAGES = {
  '@vonage/server-sdk': 'an optional peer of the SMS gateway, for the Vonage provider',
  plivo: 'an optional peer of the SMS gateway, for the Plivo provider',
  'pg-native': 'pg loads it only when asked for the native client',
  'zlib-sync': 'an optional speedup of discord.js',
  'react-devtools-core': 'Ink imports it only with DEV=true',
  encoding: 'node-fetch 2 loads it inside a try, to convert a body that is not UTF-8',
}

/**
 * Directories and files a bundled package finds by a path computed from its own location, copied
 * to where that computation lands from `dist/service/`: `from` is relative to the package root,
 * `to` to `dist/service/`.
 */
export const LOCATED_FILES = [
  // creativeSkillsDir() looks for skills/<name>/SKILL.md from its module upward, four levels.
  { pkg: 'loopzero-agents', from: 'skills', to: 'skills' },
  // defaultBridgeScriptPath() looks for bridge/whatsapp-web-bridge.mjs beside its module.
  { pkg: 'loopzero-gateway-whatsapp', from: 'dist/bridge/whatsapp-web-bridge.mjs', to: 'bridge/whatsapp-web-bridge.mjs' },
]

/**
 * Every package whose bundled code computes something from its own location (`import.meta.url`,
 * `__dirname`, `__filename`), and why the bundle still works for it. A package not listed fails
 * the build: its code moved into a chunk, and a path it computes may now point at nothing.
 */
export const REVIEWED_LOCATION_USERS = {
  loopclaw: 'its version is inlined, cli.js finds its entries beside it, the WebChat assets stay at ../../dist/web/assets/',
  'loopzero-sdk': 'createRequire for optional peers by name: zod, jsonrepair and @opentelemetry/* are dependencies; the others were never installed',
  'loopzero-agents': 'createRequire("ws"), a dependency; the creative skills are in LOCATED_FILES',
  'loopzero-host': 'proxy-entry.js is an entry; the backup loads node:sqlite',
  'loopzero-remote': 'createRequire("@number0/iroh"), a dependency',
  'loopzero-sdk-pty': 'createRequire("node-pty"), which LoopClaw has never installed',
  'loopzero-gateway-whatsapp': 'the bridge script is in LOCATED_FILES',
  'loopzero-gateway-agent': 'looks up the version of loopzero-gateway, which the build inlines',
  '@jitl/quickjs-wasmfile-release-sync': 'its WebAssembly file is placed beside the chunks',
  '@matrix-org/matrix-sdk-crypto-wasm': 'its WebAssembly file is placed beside the chunks',
  'yoga-layout': 'the WebAssembly module is embedded as base64; the location is only a fallback name',
  unpdf: 'pdf.js runs its worker in-process and reads no file beside itself',
  ink: 'reads ../package.json only with DEV=true, inside a try',
  undici: 'keeps its own file name to trim stack traces',
  '@discordjs/ws': 'defaultWorker.js is used only by the worker sharding strategy; discord.js uses the simple one',
  pino: 'resolves pino/file and its worker only for a transport; imapflow logs without one',
  'thread-stream': 'the worker of a pino transport, unused for the same reason',
  '@larksuiteoapi/node-sdk': 'reads its own package.json for a version, inside a try with a fallback',
}

/**
 * Every package whose bundled code still imports a module named in a variable, what it loads, and
 * why the install does not have to provide it (or that it does, as a dependency).
 */
export const REVIEWED_VARIABLE_IMPORTERS = {
  loopclaw: 'the memory backends: loopzero-memory-loopmem is a dependency; the mem0, honcho and supermemory adapters are installed by whoever picks them',
  'loopzero-sdk': 'telemetry peers (@opentelemetry/*, dependencies); loopzero-sdk-memory, loopzero-sdk-handoff and @valibot/to-json-schema, never installed with LoopClaw',
  'loopzero-host': 'import(appUrl) runs in the browser, inside the Telegram Mini App page it serves',
  'loopzero-tui': 'figlet for banner text, an optional peer never installed with LoopClaw',
  'loopzero-gateway-whatsapp': 'baileys, an optional peer never installed with LoopClaw',
  'loopzero-gateway-zalo-personal': 'zca-js, an optional peer never installed with LoopClaw',
}

/** The names the package installs: `dependencies` and `optionalDependencies`. */
export function installedNames(manifest) {
  return [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.optionalDependencies ?? {})].sort()
}

/** The package name of an import specifier, or `undefined` for a relative path or a builtin. */
export function packageNameOf(specifier) {
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('node:') || isBuiltin(specifier)) return undefined
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/** `createRequire(import.meta.url)('<package>/package.json')`: a version lookup of a package by name. */
const MANIFEST_LOOKUP =
  /createRequire\w*\(\s*import\.meta\.url\s*\)\(\s*(['"])((?:@[^/'"]+\/)?[^/'"]+)\/package\.json\1\s*\)/g

/**
 * Replaces each version lookup of a bundled package with that package's `name` and `version`,
 * read from where Node would have resolved it at run time. Bundled, the package has no directory
 * of its own to read from, and the lookups that once found one fall back without saying so (the
 * SDK's MCP authentication and fence parsing check its version). A lookup Node could not resolve
 * either is left as it is.
 */
export function inlineManifestSource(source, importer) {
  return source.replace(MANIFEST_LOOKUP, (call, _quote, name) => {
    let manifestPath
    try {
      manifestPath = createRequire(importer).resolve(`${name}/package.json`)
    } catch {
      return call
    }
    const { version } = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return `(${JSON.stringify({ name, version })})`
  })
}

/** `import(NAME)`, comments allowed before the name: a dynamic import of a value held in a variable. */
const VARIABLE_IMPORT = /\bimport\(\s*(?:\/\*[\s\S]*?\*\/\s*)*([A-Za-z_$][\w$]*)\s*\)/g

/** The string a module binds to `name` once (`const|let|var name = '<string>'`), or `undefined`. */
export function constantString(source, name) {
  const declarations = [...source.matchAll(new RegExp(`\\b(?:const|let|var)\\s+${name.replaceAll('$', '\\$')}\\s*=\\s*(['"])([^'"\\n]+)\\1`, 'g'))]
  return declarations.length === 1 ? declarations[0][2] : undefined
}

/**
 * Rewrites each `import(NAME)` whose `NAME` is a constant package specifier into `import('<it>')`,
 * when `resolves` finds that specifier; esbuild then bundles it. A variable specifier is how some
 * packages keep a type build from following an import (the framework loads `loopzero-agents/bridge`
 * this way), and in a bundle it would ask the install for a package that is now inside the bundle.
 * A specifier that does not resolve stays a variable, the behaviour it had before.
 */
export async function literalizeConstantImports(source, resolves) {
  let result = source
  for (const match of source.matchAll(VARIABLE_IMPORT)) {
    const specifier = constantString(source, match[1])
    if (specifier === undefined || packageNameOf(specifier) === undefined) continue
    if (!(await resolves(specifier))) continue
    result = result.replace(match[0], `import(${JSON.stringify(specifier)})`)
  }
  return result
}

/**
 * The source transforms of the package build, in one `onLoad` (esbuild uses the first `onLoad` that
 * returns contents): `inlineManifestSource`, then `literalizeConstantImports`. The package of a
 * module that still imports a name held in a variable goes into `variableImporters`.
 */
export function sourceTransformPlugin(variableImporters = new Set()) {
  return {
    name: 'loopclaw-source-transforms',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.[cm]?js$/ }, async (args) => {
        const source = readFileSync(args.path, 'utf8')
        const resolveDir = dirname(args.path)
        const resolves = async (specifier) =>
          (await pluginBuild.resolve(specifier, { resolveDir, kind: 'dynamic-import' })).errors.length === 0
        const transformed = await literalizeConstantImports(inlineManifestSource(source, args.path), resolves)
        VARIABLE_IMPORT.lastIndex = 0
        if (VARIABLE_IMPORT.test(transformed)) variableImporters.add(owningPackage(args.path))
        VARIABLE_IMPORT.lastIndex = 0
        return transformed === source ? undefined : { contents: transformed, loader: 'js', resolveDir }
      })
    },
  }
}

/** `import.meta.url`, `__dirname` or `__filename`: code that computes something from its own location. */
const LOCATION_USE = /import\.meta\.url|\b__dirname\b|\b__filename\b/

/** The `name` of the nearest `package.json` above `file` that has one. */
export function owningPackage(file) {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const { name } = JSON.parse(readFileSync(manifest, 'utf8'))
      if (typeof name === 'string') return name
    }
    if (dirname(dir) === dir) throw new NpmBuildError(`${file} belongs to no named package`)
  }
}

/** An esbuild plugin that adds to `users` the package of every bundled module that uses its own location. */
export function locationUsersPlugin(users) {
  return {
    name: 'loopclaw-location-users',
    setup(pluginBuild) {
      pluginBuild.onLoad({ filter: /\.[cm]?js$/ }, (args) => {
        if (LOCATION_USE.test(readFileSync(args.path, 'utf8'))) users.add(owningPackage(args.path))
        return undefined
      })
    },
  }
}

/** Copies `LOCATED_FILES` into `serviceDir`; returns the copied targets. */
export function copyLocatedFiles(serviceDir, located = LOCATED_FILES) {
  return located.map(({ pkg, from, to }) => {
    let root = dirname(fileURLToPath(import.meta.resolve(pkg)))
    while (!existsSync(join(root, 'package.json')) || owningPackage(join(root, 'package.json')) !== pkg) {
      if (dirname(root) === root) throw new NpmBuildError(`cannot find the root of ${pkg}`)
      root = dirname(root)
    }
    const source = join(root, from)
    if (!existsSync(source)) throw new NpmBuildError(`${pkg} has no ${from}; LOCATED_FILES in tools/build-npm.mjs is out of date`)
    const target = join(serviceDir, to)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(source, target, { recursive: true, dereference: true })
    return target
  })
}

/**
 * The `define` and `banner` that give each ES module chunk `require`, `__filename` and `__dirname`
 * of its own location. `define` replaces only free identifiers, so a module that declares its own
 * `__dirname` keeps it.
 */
export function chunkLocation() {
  return {
    define: { __dirname: '__loopclawDirname', __filename: '__loopclawFilename' },
    banner: {
      js: [
        "import { createRequire as __loopclawCreateRequire } from 'node:module';",
        "import { fileURLToPath as __loopclawFileUrlToPath } from 'node:url';",
        "import { dirname as __loopclawDirnameOf } from 'node:path';",
        'const require = __loopclawCreateRequire(import.meta.url);',
        'const __loopclawFilename = __loopclawFileUrlToPath(import.meta.url);',
        'const __loopclawDirname = __loopclawDirnameOf(__loopclawFilename);',
      ].join(' '),
    },
  }
}

/**
 * esbuild options for the package: ES modules split into shared chunks, each with `chunkLocation`,
 * keeping function and class names,
 * so a bundled CommonJS module that computes a path from `__dirname` finds the chunk instead of
 * throwing a `ReferenceError`.
 */
export function npmBundleOptions({ version, outdir, external, references, locationUsers, variableImporters, appDir = APP_DIR }) {
  return {
    absWorkingDir: appDir,
    entryPoints: npmEntries(),
    bundle: true,
    splitting: true,
    // A bundled module may read a class's own name: node-fetch 2, grammY's fetch, takes a signal only
    // when its constructor is named `AbortSignal`, and esbuild renames abort-controller's class to
    // `AbortSignal2` to avoid the global, so every Telegram call failed (loopclaw 0.6.1 to 0.6.3).
    keepNames: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outdir,
    logLevel: 'error',
    metafile: true,
    external: [...external.flatMap((name) => [name, `${name}/*`]), ...Object.keys(ABSENT_PACKAGES)],
    ...chunkLocation(),
    define: { ...chunkLocation().define, __LOOPCLAW_VERSION__: JSON.stringify(version) },
    plugins: [assetReferencePlugin(references), locationUsersPlugin(locationUsers), sourceTransformPlugin(variableImporters)],
  }
}

/**
 * Copies each file the bundled code reads beside itself (WebAssembly modules) to the same relative
 * place from `serviceDir`. A reference to the WebChat bundle already points at `dist/web/assets/`,
 * and a reference to JavaScript must be one of the entries; anything else fails the build.
 */
export function placeReferencedFiles(references, serviceDir, appDir = APP_DIR, entries = npmEntries()) {
  const entryFiles = new Set(Object.keys(entries).map((name) => resolve(serviceDir, `${name}.js`)))
  const placed = new Map()
  for (const reference of references) {
    const move = referencedMove(reference, serviceDir, appDir, entryFiles)
    if (move === undefined) continue
    const previous = placed.get(move.target)
    if (previous !== undefined && previous !== move.source) {
      throw new NpmBuildError(`${move.target} is wanted both from ${previous} and from ${move.source}`)
    }
    if (previous !== undefined) continue
    mkdirSync(dirname(move.target), { recursive: true })
    cpSync(move.source, move.target, { recursive: true, dereference: true })
    placed.set(move.target, move.source)
  }
  return [...placed.keys()]
}

/** Where one reference must be copied from and to, or `undefined` when it needs no copy. */
function referencedMove({ importer, relativePath }, serviceDir, appDir, entryFiles) {
  if (relativePath in UNSHIPPED_REFERENCES) return undefined
  const source = resolve(dirname(importer), relativePath)
  const target = resolve(serviceDir, relativePath)
  if (/\.[cm]?js$/.test(relativePath)) {
    if (entryFiles.has(target)) return undefined
    throw new NpmBuildError(`${importer} runs ${relativePath}, which is not an entry of tools/build-npm.mjs`)
  }
  if (relative(join(appDir, 'dist'), target).startsWith('..')) {
    throw new NpmBuildError(`${importer} reads ${relativePath}, which lands at ${target}, outside dist/`)
  }
  if (source === target) return undefined
  if (!existsSync(source)) throw new NpmBuildError(`${importer} reads ${relativePath}, but ${source} does not exist`)
  return { source, target }
}

/**
 * The packages the bundle still loads that the package does not install: imports esbuild left out
 * and loads by name at run time, minus `installed` and `ABSENT_PACKAGES`.
 */
export function undeclaredLoads(metafile, serviceDir, installed) {
  const names = new Set(runtimeRequiredNames(serviceDir))
  for (const output of Object.values(metafile.outputs)) {
    for (const entry of output.imports) {
      if (entry.external !== true) continue
      const name = packageNameOf(entry.path)
      if (name !== undefined) names.add(name)
    }
  }
  return [...names].filter((name) => !installed.includes(name) && !(name in ABSENT_PACKAGES)).sort()
}

/** Builds `dist/service/` whole, so no chunk of an earlier build survives. */
export async function buildNpm(appDir = APP_DIR) {
  for (const entry of ['dist/cli.js', 'dist/main.js']) {
    if (!existsSync(join(appDir, entry))) throw new NpmBuildError(`${join(appDir, entry)} does not exist; run pnpm build first`)
  }
  if (!existsSync(join(appDir, 'dist/web/assets'))) throw new NpmBuildError('dist/web/assets does not exist; run pnpm build:web first')
  const manifest = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'))
  const serviceDir = join(appDir, SERVICE_DIR)
  rmSync(serviceDir, { recursive: true, force: true })
  const references = []
  const locationUsers = new Set()
  const variableImporters = new Set()
  const installed = installedNames(manifest)
  const result = await build(
    npmBundleOptions({ version: manifest.version, outdir: serviceDir, external: installed, references, locationUsers, variableImporters, appDir }),
  )
  const unreviewed = [...locationUsers].filter((name) => !(name in REVIEWED_LOCATION_USERS)).sort()
  if (unreviewed.length > 0) {
    throw new NpmBuildError(
      `${unreviewed.join(', ')} compute paths from their own location; check each in the bundle and add it to REVIEWED_LOCATION_USERS or LOCATED_FILES in tools/build-npm.mjs`,
    )
  }
  const unreviewedImports = [...variableImporters].filter((name) => !(name in REVIEWED_VARIABLE_IMPORTERS)).sort()
  if (unreviewedImports.length > 0) {
    throw new NpmBuildError(
      `${unreviewedImports.join(', ')} import a module named in a variable; check what each loads and add it to REVIEWED_VARIABLE_IMPORTERS in tools/build-npm.mjs, or to dependencies if the install must provide it`,
    )
  }
  const placed = [...placeReferencedFiles(references, serviceDir, appDir), ...copyLocatedFiles(serviceDir)]
  const undeclared = undeclaredLoads(result.metafile, serviceDir, installed)
  if (undeclared.length > 0) {
    throw new NpmBuildError(
      `the bundle loads ${undeclared.join(', ')} at run time; add each to dependencies in package.json or to ABSENT_PACKAGES in tools/build-npm.mjs`,
    )
  }
  return { serviceDir, placed, installed }
}

export async function main() {
  const { serviceDir, placed, installed } = await buildNpm()
  process.stdout.write(`build:npm: ${serviceDir}\n`)
  for (const file of placed) process.stdout.write(`build:npm: placed ${relative(APP_DIR, file)}\n`)
  process.stdout.write(`build:npm: installed beside the bundle: ${installed.join(', ')}\n`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}
