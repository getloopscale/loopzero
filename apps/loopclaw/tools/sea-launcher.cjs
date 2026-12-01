'use strict'
/**
 * The main script of the standalone executable (OC-132), bundled by `tools/build-sea.mjs`.
 *
 * The executable is a copy of the `node` binary with this script injected, and `runtime/` sits
 * beside it. Invoked with an absolute path inside that `runtime/` directory as its first argument,
 * it runs that file as Node would run a script: this is how `loopclaw start`, `acp`, `tui`,
 * `import`, the login service and a self-restart re-execute the executable in service mode instead
 * of spawning `node main.js`. Any other invocation is the `loopclaw` command line.
 *
 * Only files inside the executable's own `runtime/` directory run this way, checked after
 * resolving symbolic links, so the executable never becomes a general script runner.
 */
const { existsSync, realpathSync } = require('node:fs')
const { createRequire } = require('node:module')
const { dirname, isAbsolute, join, relative } = require('node:path')
const { pathToFileURL } = require('node:url')

/** The directory beside the executable that holds the service bundles, assets and native addons. */
const RUNTIME_DIR_NAME = 'runtime'
/**
 * A CommonJS file in `runtime/` that calls `import()`: an embedded script has no dynamic import of
 * files on disk, and the service entries are ES modules with top-level await.
 */
const ENTRY_LOADER_NAME = 'load-entry.cjs'

/** A standalone runtime that is missing, incomplete, or asked to run a file it does not own. */
class StandaloneRuntimeError extends Error {
  constructor(message, options) {
    super(message, options)
    this.name = 'StandaloneRuntimeError'
  }
}

function isInside(directory, path) {
  const rest = relative(directory, path)
  return rest !== '' && !rest.startsWith('..') && !isAbsolute(rest)
}

/**
 * What an invocation asks for: `{ kind: 'cli' }`, or `{ kind: 'script', path, runtimeDir }` for a
 * file of the executable's `runtime/` directory. Throws StandaloneRuntimeError when the argument
 * names a path inside `runtime/` that does not exist or resolves outside it.
 */
function classifyInvocation(execPath, argv) {
  const candidate = argv[2]
  const runtimeDir = join(dirname(execPath), RUNTIME_DIR_NAME)
  if (candidate === undefined || !isAbsolute(candidate) || !isInside(runtimeDir, candidate)) return { kind: 'cli' }
  if (!existsSync(candidate)) {
    throw new StandaloneRuntimeError(
      `${candidate} does not exist; the standalone executable needs the complete runtime/ directory it was built with beside it (${runtimeDir})`,
    )
  }
  const realRuntimeDir = realpathSync(runtimeDir)
  const path = realpathSync(candidate)
  if (!isInside(realRuntimeDir, path)) {
    throw new StandaloneRuntimeError(`${candidate} resolves to ${path}, outside ${realRuntimeDir}; refusing to run it`)
  }
  return { kind: 'script', path, runtimeDir: realRuntimeDir }
}

/**
 * Runs a runtime script the way `node <path> args...` would: `process.argv` becomes
 * `[execPath, path, ...args]`, so the entry reads its own arguments from `argv.slice(2)` and a
 * self-restart that re-runs `argv.slice(1)` re-enters service mode.
 */
function runRuntimeScript(invocation, process_) {
  const loader = join(invocation.runtimeDir, ENTRY_LOADER_NAME)
  if (!existsSync(loader)) {
    return Promise.reject(new StandaloneRuntimeError(`${loader} does not exist; rebuild the standalone runtime with pnpm build:sea`))
  }
  process_.argv = [process_.execPath, invocation.path, ...process_.argv.slice(3)]
  const load = createRequire(loader)(loader)
  return Promise.resolve(load(pathToFileURL(invocation.path).href)).catch((cause) => {
    throw new StandaloneRuntimeError(`cannot load ${invocation.path}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause })
  })
}

function fail(error) {
  process.stderr.write(`loopclaw: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
}

function start() {
  let invocation
  try {
    invocation = classifyInvocation(process.execPath, process.argv)
  } catch (error) {
    fail(error)
  }
  // The command line runs on load (its own `isMain` is true inside the executable).
  if (invocation.kind === 'cli') require('../dist/cli.js')
  else runRuntimeScript(invocation, process).catch(fail)
}

module.exports = { ENTRY_LOADER_NAME, RUNTIME_DIR_NAME, StandaloneRuntimeError, classifyInvocation, runRuntimeScript }

if (require('node:sea').isSea()) start()
