/**
 * Says at startup when SIGTERM cannot reach `loopzero start` (getloopscale/loopzero#43).
 *
 * In a container, `docker stop` and Kubernetes signal process 1 only. npm, npx, pnpm, yarn and a
 * shell running a shell-form `CMD` do not pass SIGTERM on to their child, so the graceful shutdown
 * in `graceful-shutdown.ts` never runs: the job in progress is killed when the grace period ends.
 * Measured on 2026-12-09 in `node:22.12-bookworm-slim`: with `sh -c` as process 1, `docker stop -t 10`
 * waited the full 10 s and the child never saw the signal.
 *
 * Only Linux exposes `/proc/1/cmdline`. Elsewhere, or when it cannot be read, nothing is printed.
 */

import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

/** Package managers that start the app as a child and keep SIGTERM to themselves. */
const PACKAGE_MANAGERS = new Set(['npm', 'npx', 'pnpm', 'pnpx', 'yarn'])

/** Shells that, as process 1, ignore SIGTERM and do not forward it to the command they run. */
const SHELLS = new Set(['sh', 'dash', 'bash', 'ash', 'zsh'])

/** `npm-cli.js` → `npm`, `yarn.js` → `yarn`, `pnpm.cjs` → `pnpm`, `pnpm` → `pnpm`. */
const scriptName = (path: string): string => basename(path).replace(/(-cli)?\.c?js$/, '')

/**
 * The launcher that keeps SIGTERM from this process, or `null` when the signal reaches it.
 *
 * @param pid1Argv - `/proc/1/cmdline` split on NUL; `null` when it could not be read.
 * @param ownPid - this process's pid. When it is 1, the signal comes straight here.
 */
export function signalBlockingLauncher(
  pid1Argv: readonly string[] | null,
  ownPid: number,
): string | null {
  if (ownPid === 1 || pid1Argv === null || pid1Argv.length === 0) return null
  const [first = '', second = ''] = pid1Argv
  // npm rewrites its process title, so `npm start` and `npx x` show as one argument: `npm start`
  // and `npm exec x`.
  const titleWords = first.split(' ')
  if (titleWords.length > 1 && titleWords[0] === 'npm')
    return titleWords[1] === 'exec' ? 'npx' : 'npm'
  const command = basename(first)
  if (PACKAGE_MANAGERS.has(command)) return command
  if (SHELLS.has(command)) return command
  if (command === 'node' && second !== '') {
    const script = scriptName(second)
    if (PACKAGE_MANAGERS.has(script)) return script
  }
  return null
}

const readPid1ArgvFromProc = (): string[] =>
  readFileSync('/proc/1/cmdline', 'utf8')
    .split('\0')
    .filter((part) => part !== '')

export interface SigtermReachOptions {
  readonly pid?: number
  readonly readPid1Argv?: () => readonly string[]
  readonly warn?: (line: string) => void
}

/** Prints one warning when SIGTERM will not reach this process. Never throws. */
export function warnWhenSigtermCannotReachThisProcess({
  pid = process.pid,
  readPid1Argv = readPid1ArgvFromProc,
  warn = (line) => {
    console.warn(line)
  },
}: SigtermReachOptions = {}): void {
  let argv: readonly string[] | null
  try {
    argv = readPid1Argv()
  } catch {
    // Not Linux, or /proc is not mounted: there is no process 1 to inspect.
    argv = null
  }
  const launcher = signalBlockingLauncher(argv, pid)
  if (launcher === null) return
  warn(
    `  [loopzero] SIGTERM will not reach this server: process 1 is ${launcher}, which does not ` +
      'forward it, so a deploy kills the job in progress instead of letting it finish. Start the ' +
      'binary as process 1 (CMD ["./node_modules/.bin/loopzero", "start"], as `loopzero docker` ' +
      'writes it) or run the container with an init (`docker run --init`, `init: true` in compose).\n',
  )
}
