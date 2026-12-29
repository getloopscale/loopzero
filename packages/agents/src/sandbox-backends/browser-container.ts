/**
 * The docker side of a sandboxed browser: the labels its container and network carry, the profile
 * directory it may keep, and how its end is noticed.
 *
 * @internal
 */

import { createHash } from 'node:crypto'
import { chownSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'

import type { DockerRunner } from 'loopzero-sdk/sandbox'

import { BrowserObserverError } from './observer-tickets.js'
import { SANDBOX_BROWSER_LABEL } from './sandbox-browser-image.js'
// Docker's default profile (moby, Apache-2.0) with one rule more, which names itself.
import seccompProfile from './sandbox-browser-seccomp.json'

export const OUTPUT_LIMIT = 1_000_000
export const DOCKER_TIMEOUT_MS = 120_000
const EXIT_POLL_MS = 5_000
/** How long Chromium has to write its profile and exit before docker kills it. */
export const STOP_SECONDS = 10
/** The label that finds the container holding a profile, by a digest of the profile's path. */
const PROFILE_LABEL = 'loopzero.browser-profile'
/** The user of the image, for a host process that runs as root or has no uid. */
export const IMAGE_UID = 1000

/** Runs one docker command and gives its output; anything but success throws, naming `what`. */
export async function docker(
  runner: DockerRunner,
  args: readonly string[],
  what: string,
  options: { readonly input?: string; readonly timeoutMs?: number } = {},
): Promise<string> {
  const result = await runner(args, {
    timeoutMs: options.timeoutMs ?? DOCKER_TIMEOUT_MS,
    maxOutputBytes: OUTPUT_LIMIT,
    ...(options.input === undefined ? {} : { input: options.input }),
  })
  if (result.timedOut) throw new BrowserObserverError(`docker ${what} timed out`)
  if (result.code !== 0)
    throw new BrowserObserverError(
      `docker ${what} exited ${String(result.code)}: ${result.stderr.trim().slice(-2000)}`,
    )
  return result.stdout
}

const profileKey = (profileDir: string): string =>
  createHash('sha256').update(resolvePath(profileDir)).digest('hex').slice(0, 32)

/** The `--label` flags of a browser's container and network. */
export function labelsOf(options: {
  readonly labels?: Readonly<Record<string, string>>
  readonly profileDir?: string
}): string[] {
  const labels = {
    ...options.labels,
    [SANDBOX_BROWSER_LABEL]: '1',
    ...(options.profileDir === undefined
      ? {}
      : { [PROFILE_LABEL]: profileKey(options.profileDir) }),
  }
  return Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`])
}

/** Creates the profile directory and says which user the container runs as to own its files. */
export function prepareProfile(profileDir: string): { readonly uid: number; readonly gid: number } {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the caller names its own directory
  mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  const uid = process.getuid?.() ?? IMAGE_UID
  if (uid !== 0) return { uid, gid: process.getgid?.() ?? uid }
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the directory made above
  chownSync(profileDir, IMAGE_UID, IMAGE_UID)
  return { uid: IMAGE_UID, gid: IMAGE_UID }
}

/** Removes a browser's network. One that is gone, taken by a later start on the profile, is no error. */
export async function removeNetwork(runner: DockerRunner, network: string): Promise<void> {
  try {
    await docker(runner, ['network', 'rm', network], `network rm ${network}`)
  } catch (error) {
    if (!(error instanceof BrowserObserverError) || !/not found|no such/i.test(error.message))
      throw error
  }
}

/** Stops and removes what an earlier process left running on this profile. */
export async function releaseProfile(runner: DockerRunner, profileDir: string): Promise<void> {
  const filter = ['--quiet', '--filter', `label=${PROFILE_LABEL}=${profileKey(profileDir)}`]
  const ids = async (args: readonly string[], what: string): Promise<string[]> =>
    (await docker(runner, [...args, ...filter], what)).split('\n').filter((id) => id !== '')
  for (const id of await ids(['ps', '--all'], 'ps')) {
    await docker(runner, ['stop', '-t', String(STOP_SECONDS), id], `stop ${id}`)
    await docker(runner, ['rm', '--force', id], `rm ${id}`)
  }
  for (const id of await ids(['network', 'ls'], 'network ls')) await removeNetwork(runner, id)
}

/** Calls `run` with the seccomp profile in a file, which docker reads when it creates the container. */
export async function withSeccompFile<T>(run: (path: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'loopzero-seccomp-'))
  try {
    const path = join(dir, 'chromium.json')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a file in the directory made above
    writeFileSync(path, JSON.stringify(seccompProfile), { mode: 0o600 })
    return await run(path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Refuses to go on waiting for a container that ended, with the last lines it wrote. A docker that
 * cannot be asked says nothing about the container.
 */
export async function assertRunning(runner: DockerRunner, name: string): Promise<void> {
  const ask = (args: readonly string[]) =>
    runner(args, { timeoutMs: DOCKER_TIMEOUT_MS, maxOutputBytes: OUTPUT_LIMIT })
  const seen = await ask(['inspect', '--format', '{{.State.Running}}', name])
  if (seen.stdout.trim() !== 'false') return
  const { stdout, stderr } = await ask(['logs', '--tail', '10', name])
  const wrote = (stdout + stderr).trim().slice(-2000)
  throw new BrowserObserverError(`the observer container ended while starting: ${wrote}`)
}

/** Resolves once docker says the container is not running; `stop` ends the looking. */
export function watchExit(
  runner: DockerRunner,
  name: string,
): { readonly exited: Promise<void>; readonly stop: () => void } {
  let settle: () => void = () => undefined
  const exited = new Promise<void>((resolve) => {
    settle = resolve
  })
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void runner(['inspect', '--format', '{{.State.Running}}', name], {
      timeoutMs: DOCKER_TIMEOUT_MS,
      maxOutputBytes: OUTPUT_LIMIT,
    })
      .then(
        (seen) => {
          const gone = seen.code !== 0 && /no such/i.test(seen.stderr)
          if (gone || seen.stdout.trim() === 'false') stop()
        },
        // A docker that cannot be asked says nothing about the container; the next look asks again.
        () => undefined,
      )
      .finally(() => {
        busy = false
      })
  }, EXIT_POLL_MS)
  timer.unref()
  const stop = (): void => {
    clearInterval(timer)
    settle()
  }
  return { exited, stop }
}
