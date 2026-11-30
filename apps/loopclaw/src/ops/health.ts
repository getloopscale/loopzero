import type { Writable } from 'node:stream'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { parseListenerPort } from '../control-plane/bind.js'
import { describeError, LoopClawConfigError } from '../control-plane/errors.js'

interface HealthIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
}

/** How long the instance has to answer. */
const ANSWER_TIMEOUT_MS = 5_000

/**
 * `loopclaw health` (OC-95): asks the running instance's own `GET /health` on the port the
 * configuration names, at `LOOPCLAW_CONNECT_HOST` (default 127.0.0.1). Exit 0 on a 200, 1
 * otherwise, with the address and what went wrong. It needs no token: `/health` has none.
 */
export async function healthCommand(args: readonly string[], io: HealthIo): Promise<number> {
  if (args.length > 0) throw new UsageError('loopclaw health: takes no argument')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const port = parseListenerPort(env.LOOPCLAW_PORT)
  if (port === 0) {
    throw new LoopClawConfigError(
      'LOOPCLAW_PORT must name the port the instance listens on, 1 to 65535',
      { variable: 'LOOPCLAW_PORT' },
    )
  }
  const host = env.LOOPCLAW_CONNECT_HOST ?? '127.0.0.1'
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}/health`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) })
    if (response.status === 200) {
      io.stdout.write(`ok: ${url}\n`)
      return 0
    }
    io.stdout.write(`not healthy: ${url} answered HTTP ${response.status}\n`)
  } catch (error) {
    const cause = error instanceof Error && error.cause !== undefined ? error.cause : error
    io.stdout.write(`not reachable: ${url} (${describeError(cause)})\n`)
  }
  return 1
}
