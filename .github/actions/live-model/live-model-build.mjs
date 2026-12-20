/**
 * The builds the live-model job needs, defined once so the pull-request check in ci.yml builds
 * exactly what the live job on develop builds (B-659). A selector that omitted LoopClaw
 * (`loopclaw^...`, B-651) merged green because these builds ran only after the merge.
 *
 *   node .github/actions/live-model/live-model-build.mjs                    both builds, agents first
 *   node .github/actions/live-model/live-model-build.mjs agents|loopclaw    one build
 *   node .github/actions/live-model/live-model-build.mjs --print-selector agents|loopclaw
 *
 * The loopclaw target also builds the WebChat page (`build:web`), which LoopClaw's live tests serve.
 *
 * Packages build one at a time, with a heap sized to the machine's memory, and a machine with less
 * memory than the build was measured to need is refused before anything runs (build-memory.mjs).
 *
 * Exit 1 names the build that failed, could not start or was killed, the LoopClaw entry or WebChat
 * bundle the build did not produce, or the memory this machine lacks; exit 2 names an argument it does not take.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildMemoryMib, buildNodeOptions } from './build-memory.mjs'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))

/** `name...` is the package and its workspace dependencies; `name^...` leaves the package out. */
const SELECTORS = { agents: 'loopzero-agents...', loopclaw: 'loopclaw...' }

/** Spawned by LoopClaw's control-plane and instance-profiles live tests. */
const LOOPCLAW_ENTRY = 'apps/loopclaw/dist/main.js'

/**
 * The WebChat page bundle `build:web` writes, which LoopClaw serves at GET /webchat: without it the
 * page answers 503 and tests/live/webchat.live.test.ts fails (gateway-webchat review F-wire-1).
 */
const WEBCHAT_BUNDLE = 'apps/loopclaw/dist/web/assets/app.js'
const WEBCHAT_BUILD = 'the WebChat page (build:web)'

const USAGE = 'expected agents, loopclaw or --print-selector agents|loopclaw'

/** @param {string} message @returns {never} */
function fail(message, code = 1) {
  process.stderr.write(`live-model-build: ${message}\n`)
  process.exit(code)
}

/** @param {string | undefined} target @returns {target is keyof typeof SELECTORS} */
function isTarget(target) {
  return target !== undefined && Object.hasOwn(SELECTORS, target)
}

/**
 * One target, or none for both. Exit 2 names the first argument it does not take.
 * @param {string[]} args @returns {(keyof typeof SELECTORS)[]}
 */
function oneTarget(args, missing = '') {
  const [target, extra] = args
  if (args.length === 0 && missing === '') return ['agents', 'loopclaw']
  if (isTarget(target) && extra === undefined) return [target]
  return fail(`unknown argument ${isTarget(target) ? extra : (target ?? missing)}; ${USAGE}`, 2)
}

/** @param {string[]} argv @returns {(keyof typeof SELECTORS)[]} */
function parseTargets(argv) {
  if (argv[0] !== '--print-selector') return oneTarget(argv)
  const [target] = oneTarget(argv.slice(1), '--print-selector')
  process.stdout.write(`${SELECTORS[target]}\n`)
  return process.exit(0)
}

/** @returns {string} */
function nodeOptions() {
  const memoryMib = buildMemoryMib({
    totalBytes: totalmem(),
    constrainedBytes: process.constrainedMemory(),
  })
  const plan = buildNodeOptions({ memoryMib, nodeOptions: process.env.NODE_OPTIONS ?? '' })
  return plan.ok ? plan.nodeOptions : fail(plan.message)
}

/**
 * Run `pnpm <args>`; `label` names it in the failure.
 * @param {string[]} args @param {string} label @param {string} options NODE_OPTIONS
 */
function pnpm(args, label, options) {
  // eslint-disable-next-line sonarjs/no-os-command-from-path -- toolchain binary, fixed argv
  const result = spawnSync('pnpm', args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, TURBO_CONCURRENCY: '1', NODE_OPTIONS: options },
    // On Windows `pnpm` is a .cmd shim, which spawnSync starts only through a shell (ENOENT otherwise).
    // The arguments are this script's own selectors, never input.
    shell: process.platform === 'win32',
  })
  // A build that could not start or was killed has status null: never read it as a pass.
  if (result.error !== undefined) fail(`building ${label} could not run: ${result.error.message}`)
  if (result.status !== 0) {
    const how = result.status === null ? `signal ${result.signal}` : `status ${result.status}`
    fail(`building ${label} failed with ${how}`)
  }
}

/** @param {string} entry @param {string} built */
function requireOutput(entry, built) {
  if (!existsSync(join(ROOT, entry))) fail(`${entry} is missing after building ${built}`)
}

/** @param {keyof typeof SELECTORS} target @param {string} options NODE_OPTIONS */
function build(target, options) {
  pnpm(
    ['--workspace-concurrency=1', '--filter', SELECTORS[target], 'build'],
    SELECTORS[target],
    options,
  )
  if (target !== 'loopclaw') return
  requireOutput(LOOPCLAW_ENTRY, SELECTORS.loopclaw)
  // A bundle left by an earlier build must not stand in for the one build:web fails to write.
  rmSync(join(ROOT, WEBCHAT_BUNDLE), { force: true })
  pnpm(['--filter', 'loopclaw', 'run', 'build:web'], WEBCHAT_BUILD, options)
  requireOutput(WEBCHAT_BUNDLE, WEBCHAT_BUILD)
}

const targets = parseTargets(process.argv.slice(2))
const options = nodeOptions()
for (const target of targets) build(target, options)
