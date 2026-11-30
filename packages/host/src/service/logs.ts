import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'

export interface LogsOptions {
  /** How many trailing lines to return; a positive integer, default 200. */
  readonly lines?: number
}

const DEFAULT_LOG_LINES = 200

export function logLines(options: LogsOptions | undefined): number {
  const lines = options?.lines ?? DEFAULT_LOG_LINES
  if (!Number.isInteger(lines) || lines < 1)
    throw new RangeError('lines must be a positive integer')
  return lines
}

/** The last `lines` lines of a file; '' when the file does not exist. */
export async function tailFile(path: string, lines: number): Promise<string> {
  let text: string
  try {
    // The path is the log file the caller configured.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
  const all = text.split('\n')
  if (all.at(-1) === '') all.pop()
  return all.slice(-lines).join('\n')
}

export interface FollowOptions {
  /** Aborting it ends the follow; the promise then resolves. */
  readonly signal: AbortSignal
  /** How often a file is looked at, in milliseconds; default 500. */
  readonly pollMs?: number
}

/** Runs a command that prints until it is stopped, handing over its stdout as it comes; resolves with the exit code. */
export type Follower = (
  command: string,
  args: readonly string[],
  onText: (text: string) => void,
  signal: AbortSignal,
) => Promise<number>

/** The follower of the real process: `spawn`, ended with SIGTERM when the signal aborts. */
export const followCommand: Follower = (command, args, onText, signal) =>
  new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'ignore'] })
    const stop = (): void => {
      child.kill('SIGTERM')
    }
    signal.addEventListener('abort', stop, { once: true })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      onText(text)
    })
    child.once('error', () => {
      resolve(127)
    })
    child.once('exit', (code) => {
      signal.removeEventListener('abort', stop)
      resolve(code ?? 0)
    })
    if (signal.aborted) stop()
  })

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
}

/** The size of a file; undefined while it does not exist. */
async function sizeOf(path: string): Promise<number | undefined> {
  try {
    // The path is the log file the caller configured.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return (await stat(path)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function sizeNow(path: string): number {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    return statSync(path).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

/**
 * Hands `onText` what is appended to a file from the moment of the call, until the signal aborts.
 * A file that does not exist yet is waited for and read from its start, and so is one that got
 * shorter, which is what a rotation looks like. It polls, so it behaves the same on every platform.
 */
export async function followFile(
  path: string,
  onText: (text: string) => void,
  options: FollowOptions,
): Promise<void> {
  const pollMs = options.pollMs ?? 500
  // Read at once, not after an await: what is written right after the call is then never skipped.
  let offset = sizeNow(path)
  while (!options.signal.aborted) {
    const size = await sizeOf(path)
    if (size !== undefined && size < offset) offset = 0
    if (size !== undefined && size > offset) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const file = await open(path, 'r')
      try {
        const { bytesRead, buffer } = await file.read(
          Buffer.alloc(size - offset),
          0,
          size - offset,
          offset,
        )
        offset += bytesRead
        onText(buffer.subarray(0, bytesRead).toString('utf8'))
      } finally {
        await file.close()
      }
    }
    await pause(pollMs, options.signal)
  }
}
