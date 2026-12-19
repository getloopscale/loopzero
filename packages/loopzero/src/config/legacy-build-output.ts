/**
 * Reading a build an earlier version wrote into `<project>/.loopzero/`, for one minor version.
 *
 * A reader that finds no build in the build output directory and a build in the old place reads the
 * old one and warns once per process, naming `loopzero migrate layout`, which deletes the stale
 * build and moves runtime state out of the project. Nothing here writes.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
 * Every path is the project root joined with a configured relative `distDir` or the fixed
 * `.loopzero`, and is only checked for existence.
 */
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

import {
  BUILD_OUTPUT_DIR,
  LEGACY_BUILD_OUTPUT_DIR,
  MIGRATE_LAYOUT_COMMAND,
} from './build-output.js'

let legacyWarned = false

/** Whether `dir` holds a build: the manifest every build writes, or the client bundle. */
function holdsBuild(dir: string): boolean {
  return existsSync(resolve(dir, 'manifest.json')) || existsSync(resolve(dir, 'client'))
}

function defaultWarn(message: string): void {
  console.warn(message)
}

/**
 * The absolute directory a reader of the build output (`loopzero start`, `loopzero preview`) should
 * read.
 *
 * - `distDir` holds a build, or the project configured a `distDir` of its own: `distDir`.
 * - Otherwise, when `<project>/.loopzero/` holds a build an earlier version wrote: that directory,
 *   with one warning per process naming `loopzero migrate layout`.
 * - Otherwise `distDir`, so the reader reports "no build" against the place a build now goes.
 */
export function resolveBuildOutputForRead(
  projectRoot: string,
  distDir: string,
  warn: (message: string) => void = defaultWarn,
): string {
  const current = resolve(projectRoot, distDir)
  if (distDir !== BUILD_OUTPUT_DIR || holdsBuild(current)) return current
  const legacy = resolve(projectRoot, LEGACY_BUILD_OUTPUT_DIR)
  if (!holdsBuild(legacy)) return current
  if (!legacyWarned) {
    legacyWarned = true
    warn(
      `[loopzero] Read the build from its old location ${legacy}. Builds now go to ${current}; ` +
        `run \`loopzero build\` to write one there, and \`${MIGRATE_LAYOUT_COMMAND}\` to remove the ` +
        `old build and move runtime state out of the project. The old location stops being read in ` +
        `a later minor version.`,
    )
  }
  return legacy
}

/** Test-only: let the next legacy read warn again. */
export function _resetLegacyBuildOutputWarningForTests(): void {
  legacyWarned = false
}
