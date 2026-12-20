/**
 * `build:npm`: the code the npm package ships, bundled into `dist/service/` (getloopscale/loopzero#62).
 * Run `pnpm build && pnpm build:web` first.
 *
 * On 2026-12-10, `npm install -g loopclaw@0.6.0` fetched 642 packages and took 176 to 227 s in a
 * clean container. The time goes to npm fetching packages one by one, so the package carries its
 * JavaScript dependencies inside the bundle and declares only what cannot be bundled: native
 * addons, packages a dependency loads by a name held in a variable, and files a feature runs as
 * their own process. Those are the `dependencies` and `optionalDependencies` of `package.json`,
 * and every other package is a `devDependency` the bundle absorbs.
 *
 * The bundles sit two levels down, as `dist/webchat/page.js` does, so
 * `new URL('../../dist/web/assets/', import.meta.url)` still lands on the WebChat bundle, and
 * `cli.js` finds `main.js`, `main-acp.js`, `import-main.js` and `tui/main.js` beside it.
 */
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Plugin, PluginBuild } from 'esbuild'
import { defineConfig } from 'tsup'

const APP_DIR = dirname(fileURLToPath(import.meta.url))
const SERVICE_DIR = join(APP_DIR, 'dist', 'service')
const manifest = JSON.parse(readFileSync(join(APP_DIR, 'package.json'), 'utf8')) as {
  version: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

/** The directory of the module a package specifier resolves to, as an import. */
const resolvedDir = (specifier: string): string =>
  dirname(fileURLToPath(import.meta.resolve(specifier)))

/** Every file the package runs, by its path under `dist/service/` without `.js`. */
const ENTRIES = {
  main: 'dist/main.js',
  'main-acp': 'dist/main-acp.js',
  'import-main': 'dist/import-main.js',
  'tui/main': 'dist/tui/main.js',
  cli: 'dist/cli.js',
  'skills-registry-main': 'dist/skills-registry-main.js',
  // The browser tools start this file as their own process, from beside the code that resolves it.
  'proxy-entry': join(resolvedDir('loopzero-host/browser'), 'proxy-entry.js'),
  // The QuickJS worker of code mode, which loopzero-agents starts from beside its own chunk.
  'code-mode-quickjs-worker': join(resolvedDir('loopzero-agents'), 'code-mode-quickjs-worker.js'),
}

/** Relative files the bundled code reads that the package does not need; each read is guarded. */
const UNSHIPPED_REFERENCES = new Set([
  // Where loopzero-agents looks for its code mode worker when it runs from its sources.
  '../../dist/code-mode-quickjs-worker.js',
  // The version lookups of cli.js and Ink: the version is inlined, and Ink reads it only with DEV=true.
  '../package.json',
])

/** Packages the bundle imports that no install provides; a missing one fails only its feature. */
const ABSENT_PACKAGES = [
  '@vonage/server-sdk', // an optional peer of the SMS gateway
  'plivo', // an optional peer of the SMS gateway
  'pg-native', // pg loads it only when asked for the native client
  'zlib-sync', // an optional speedup of discord.js
  'react-devtools-core', // Ink imports it only with DEV=true
  'encoding', // node-fetch 2 loads it inside a try
]

/** Files a bundled package finds from its own location, copied to where that lands from `dist/service/`. */
const LOCATED_FILES = [
  // creativeSkillsDir() looks for skills/<name>/SKILL.md from its module upward.
  { pkg: 'loopzero-agents', from: 'skills', to: 'skills' },
  // defaultBridgeScriptPath() looks for bridge/whatsapp-web-bridge.mjs beside its module.
  {
    pkg: 'loopzero-gateway-whatsapp',
    from: 'dist/bridge/whatsapp-web-bridge.mjs',
    to: 'bridge/whatsapp-web-bridge.mjs',
  },
]

const installed = [
  ...Object.keys(manifest.dependencies ?? {}),
  ...Object.keys(manifest.optionalDependencies ?? {}),
]

interface AssetReference {
  importer: string
  relativePath: string
}
const references: AssetReference[] = []

/** `new URL('<relative>', import.meta.url)`: a file a module reads from beside its own location. */
const ASSET_REFERENCE = /new URL\(\s*(['"])([^'"]+)\1\s*,\s*import\.meta\.url\s*\)/g
/** `createRequire(import.meta.url)('<package>/package.json')`: a version lookup by name. */
const MANIFEST_LOOKUP =
  /createRequire\w*\(\s*import\.meta\.url\s*\)\(\s*(['"])((?:@[^/'"]+\/)?[^/'"]+)\/package\.json\1\s*\)/g
/** `import(NAME)`: a dynamic import of a value held in a variable. */
const VARIABLE_IMPORT = /\bimport\(\s*(?:\/\*[\s\S]*?\*\/\s*)*([A-Za-z_$][\w$]*)\s*\)/g

function packageNameOf(specifier: string): string | undefined {
  if (/^[./]/.test(specifier) || specifier.startsWith('node:') || isBuiltin(specifier)) return undefined
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/** The string a module binds to `name` once (`const|let|var name = '<string>'`), or `undefined`. */
function constantString(source: string, name: string): string | undefined {
  const declaration = new RegExp(
    `\\b(?:const|let|var)\\s+${name.replaceAll('$', '\\$')}\\s*=\\s*(['"])([^'"\\n]+)\\1`,
    'g',
  )
  const found = [...source.matchAll(declaration)]
  return found.length === 1 ? found[0]?.[2] : undefined
}

/**
 * Records every `new URL('<relative>', import.meta.url)` (the bundle moves the code, not those
 * files), then rewrites two things a bundled package can no longer do from its own directory:
 * a version lookup of a package by name becomes that package's `name` and `version`, and an
 * `import(NAME)` whose `NAME` is a constant package specifier that resolves becomes a literal
 * import, so the package it names is bundled instead of asked from the install.
 */
const loopclawSources: Plugin = {
  name: 'loopclaw-sources',
  setup(pluginBuild: PluginBuild) {
    pluginBuild.onLoad({ filter: /\.[cm]?js$/ }, async (args) => {
      const source = readFileSync(args.path, 'utf8')
      for (const match of source.matchAll(ASSET_REFERENCE)) {
        const relativePath = match[2] ?? ''
        if (!/^[a-z]+:/i.test(relativePath)) references.push({ importer: args.path, relativePath })
      }
      let transformed = source.replace(MANIFEST_LOOKUP, (call, _quote, name: string) => {
        try {
          const manifestPath = createRequire(args.path).resolve(`${name}/package.json`)
          const { version } = JSON.parse(readFileSync(manifestPath, 'utf8')) as { version: string }
          return `(${JSON.stringify({ name, version })})`
        } catch {
          return call
        }
      })
      const resolveDir = dirname(args.path)
      for (const match of transformed.matchAll(VARIABLE_IMPORT)) {
        const specifier = constantString(transformed, match[1] ?? '')
        if (specifier === undefined || packageNameOf(specifier) === undefined) continue
        const resolved = await pluginBuild.resolve(specifier, { resolveDir, kind: 'dynamic-import' })
        if (resolved.errors.length > 0) continue
        transformed = transformed.replace(match[0], `import(${JSON.stringify(specifier)})`)
      }
      return transformed === source ? undefined : { contents: transformed, loader: 'js', resolveDir }
    })
  },
}

/** The nearest directory above `file` whose `package.json` is named `pkg`. */
function packageRoot(pkg: string): string {
  for (let dir = resolvedDir(pkg); ; dir = dirname(dir)) {
    const candidate = join(dir, 'package.json')
    if (existsSync(candidate) && (JSON.parse(readFileSync(candidate, 'utf8')) as { name?: string }).name === pkg) {
      return dir
    }
    if (dirname(dir) === dir) throw new Error(`build:npm: cannot find the root of ${pkg}`)
  }
}

/** Copies what the bundled code reads beside itself, and the located files, into `dist/service/`. */
function placeFiles(): void {
  const placed = new Set<string>()
  for (const { importer, relativePath } of references) {
    if (UNSHIPPED_REFERENCES.has(relativePath) || /\.[cm]?js$/.test(relativePath)) continue
    const source = resolve(dirname(importer), relativePath)
    const target = resolve(SERVICE_DIR, relativePath)
    if (source === target || placed.has(target)) continue
    if (!existsSync(source)) {
      throw new Error(`build:npm: ${importer} reads ${relativePath}, but ${source} does not exist`)
    }
    mkdirSync(dirname(target), { recursive: true })
    cpSync(source, target, { recursive: true, dereference: true })
    placed.add(target)
  }
  for (const { pkg, from, to } of LOCATED_FILES) {
    const target = join(SERVICE_DIR, to)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(join(packageRoot(pkg), from), target, { recursive: true, dereference: true })
  }
}

export default defineConfig({
  tsconfig: 'tsconfig.bundle.json',
  entry: ENTRIES,
  outDir: 'dist/service',
  clean: true,
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  splitting: true,
  // node-fetch 2, grammY's fetch, takes a signal only when its constructor is named `AbortSignal`,
  // and esbuild renames abort-controller's class to `AbortSignal2` to avoid the global, so every
  // Telegram call failed (loopclaw 0.6.1 to 0.6.3).
  keepNames: true,
  removeNodeProtocol: false,
  external: [...installed, ...ABSENT_PACKAGES],
  // Each chunk gets `require`, `__filename` and `__dirname` of its own location, so a bundled
  // CommonJS module that computes a path from `__dirname` finds the chunk. `define` replaces only
  // free identifiers, so a module that declares its own `__dirname` keeps it.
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
  define: {
    __dirname: '__loopclawDirname',
    __filename: '__loopclawFilename',
    __LOOPCLAW_VERSION__: JSON.stringify(manifest.version),
  },
  esbuildPlugins: [loopclawSources],
  esbuildOptions(options) {
    options.absWorkingDir = APP_DIR
    // esbuild's own order for the node platform; tsup would prefer `module`.
    options.mainFields = ['main', 'module']
  },
  onSuccess: async () => {
    placeFiles()
  },
})
