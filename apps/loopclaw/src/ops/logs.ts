import { existsSync, readFileSync } from 'node:fs'
import type { Writable } from 'node:stream'

import { redactSecrets } from 'loopzero-gateway'
import { followFile, serviceBackend, UnsupportedPlatformError } from 'loopzero-host/service'

import { maskSecrets } from 'loopzero-gateway'
import { loadConfiguration } from '../config-file.js'
import { describeError } from '../control-plane/errors.js'
import { UsageError } from '../cli-args.js'
import { logPath } from '../daemon-common.js'
import { resolveInstance } from '../instance.js'
import type { Runner } from '../run-command.js'

/**
 * `loopclaw logs [--lines <n>] [--file <path>] [--follow]` (B-399, OC-96): the last lines of the service's
 * log, from `--file` or `LOOPCLAW_LOG_FILE`, else the service backend's log (the user journal of
 * the systemd unit, the launchd log, the Task Scheduler tee file). Every line passes the secret mask first: the configured credential values,
 * then the gateway's pattern redaction. `--follow` then prints each new line as it is written, whole
 * lines only, so a credential split over two writes is still masked.
 */

export interface LogsIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly platform: NodeJS.Platform
  readonly stdout: Writable
  readonly stderr: Writable
  /** Ends `--follow`; without it the command follows until SIGINT or SIGTERM. */
  readonly followSignal?: AbortSignal
}

const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD)/

export function configuredSecrets(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && (value ?? '').trim().length >= 4)
    .map(([, value]) => value!.trim())
}

export function redactLog(text: string, secrets: readonly string[]): string {
  return redactSecrets(maskSecrets(text, secrets))
}

function parseLogs(args: readonly string[]): {
  lines: number
  file: string | undefined
  follow: boolean
} {
  let lines = 100
  let file: string | undefined
  const rest = args.filter((arg) => arg !== '--follow')
  for (let i = 0; i < rest.length; i += 2) {
    const value = rest[i + 1]
    if (rest[i] === '--lines' && value !== undefined && /^[1-9]\d{0,5}$/.test(value))
      lines = Number(value)
    else if (rest[i] === '--file' && value !== undefined && !value.startsWith('-')) file = value
    else throw new UsageError('loopclaw logs: expected [--lines <n>] [--file <path>] [--follow]')
  }
  return { lines, file, follow: rest.length < args.length }
}

/** The signal that ends a follow: the caller's, or one aborted by SIGINT or SIGTERM. */
function untilInterrupted(given: AbortSignal | undefined): AbortSignal {
  if (given !== undefined) return given
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort())
  return stop.signal
}

/** Prints what `follow` hands over one whole line at a time, masked; a line still being written waits for its end. */
function printingWholeLines(io: LogsIo, secrets: readonly string[]): (text: string) => void {
  let pending = ''
  return (text) => {
    pending += text
    const end = pending.lastIndexOf('\n')
    if (end === -1) return
    io.stdout.write(redactLog(pending.slice(0, end + 1), secrets))
    pending = pending.slice(end + 1)
  }
}

export async function logsCommand(
  args: readonly string[],
  io: LogsIo,
  runner: Runner,
): Promise<number> {
  const { lines, file, follow } = parseLogs(args)
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const secrets = configuredSecrets(env)
  const label = resolveInstance(env, { homeDir: io.homeDir }).label
  const explicit = file ?? env.LOOPCLAW_LOG_FILE
  let text: string
  let followed: ((onText: (text: string) => void, signal: AbortSignal) => Promise<void>) | undefined
  if (explicit !== undefined) {
    if (!existsSync(explicit)) {
      io.stderr.write(`loopclaw logs: ${explicit} does not exist\n`)
      return 1
    }
    text = readFileSync(explicit, 'utf8')
      .split('\n')
      .slice(-lines - 1)
      .join('\n')
    followed = (onText, signal) => followFile(explicit, onText, { signal })
  } else {
    try {
      const backend = serviceBackend(io.platform, {
        runner,
        homeDir: io.homeDir,
        env,
        logFile: logPath(label, io.homeDir),
      })
      text = await backend.logs(label, { lines })
      followed = (onText, signal) => backend.follow(label, onText, { signal })
    } catch (error) {
      const why =
        error instanceof UnsupportedPlatformError
          ? `${io.platform} has no service log`
          : `the service log cannot be read (${describeError(error)})`
      io.stderr.write(`loopclaw logs: ${why}; pass --file or set LOOPCLAW_LOG_FILE\n`)
      return 1
    }
  }
  io.stdout.write(redactLog(text.endsWith('\n') || text === '' ? text : `${text}\n`, secrets))
  if (follow) await followed(printingWholeLines(io, secrets), untilInterrupted(io.followSignal))
  return 0
}
