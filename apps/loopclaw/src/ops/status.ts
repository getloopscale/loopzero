import { includedConfigurationFiles, loadConfiguration, configurationPath } from '../config-file.js'
import { resolvePlatforms } from '../channels/platforms.js'
import { parseListenerPort } from '../control-plane/bind.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { daemonStatus } from '../daemon.js'
import { resolveInstance } from '../instance.js'
import type { DaemonIo as CliIo } from '../daemon-common.js'
import type { Runner } from '../run-command.js'
import { probeHealth } from './health.js'

/**
 * `loopclaw status` (B-399, OC-95): the instance, the configuration file, the model name and the
 * configured channels, whether an instance answers `/health` on the configured port, then the
 * service state. Names only: no value of a credential. Exit 0 when the service runs or an instance
 * answers on the port (one started in the foreground with `loopclaw start`, OC-93), 3 otherwise
 * (as `daemon status`).
 */
export async function statusCommand(io: CliIo, runner: Runner): Promise<number> {
  const env: NodeJS.ProcessEnv = { ...io.env }
  const path = configurationPath(env, io.homeDir)
  const loaded = loadConfiguration(env, io.homeDir)
  const channels = resolvePlatforms(env).configured.map((entry) => entry.platform)
  io.stdout.write(`instance: ${resolveInstance(env, { homeDir: io.homeDir }).label}\n`)
  io.stdout.write(`config: ${path}${loaded === undefined ? ' (absent)' : ''}\n`)
  // OC-93: the files the configuration reads through include lines, nested ones too.
  const included = loaded === undefined ? [] : includedConfigurationFiles(loaded)
  if (included.length > 0) io.stdout.write(`includes: ${included.join(', ')}\n`)
  io.stdout.write(`model: ${env.LOOPCLAW_MODEL?.trim() || 'not set'}\n`)
  io.stdout.write(`channels: ${channels.length === 0 ? 'none' : channels.join(', ')}\n`)
  const answering = await reportRunning(io, env)
  const service = await daemonStatus(io, runner)
  return answering ? 0 : service
}

/** Writes the `running:` line; true when an instance answered `/health` on the configured port. */
async function reportRunning(io: CliIo, env: NodeJS.ProcessEnv): Promise<boolean> {
  let port: number
  try {
    port = parseListenerPort(env.LOOPCLAW_PORT)
  } catch (error) {
    if (!(error instanceof LoopClawConfigError)) throw error
    io.stdout.write(`running: unknown (${error.message})\n`)
    return false
  }
  if (port === 0) {
    io.stdout.write('running: unknown (LOOPCLAW_PORT is 0, so the instance listens on any free port)\n')
    return false
  }
  const probe = await probeHealth(env, port)
  if (probe.kind === 'answered') io.stdout.write(`running: ${probe.url} answers\n`)
  else if (probe.kind === 'unhealthy')
    io.stdout.write(`running: ${probe.url} answered HTTP ${probe.httpStatus}\n`)
  else io.stdout.write(`running: nothing answers ${probe.url} (${probe.reason})\n`)
  return probe.kind === 'answered'
}
