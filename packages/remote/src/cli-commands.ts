import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { RemoteAccessError } from './errors.js'
import { fetchRelayBinary, RELAY_VERSION, relayBinaryIn, relayRunArgs } from './relay/index.js'

const REMOTE_CLI_USAGE = `usage:
  loopzero-remote relay fetch [--dir <dir>]            download iroh-relay ${RELAY_VERSION} (SHA-256 pinned)
  loopzero-remote relay run [--dir <dir>] --dev        run it on http://localhost:3340 for a local test
  loopzero-remote relay run [--dir <dir>] --config <path>
                                                       run it with TLS from an iroh-relay config file
The default <dir> is ~/.loopzero/relay.`

/** The command line was not one `loopzero-remote` understands. */
export class RemoteCliUsageError extends RemoteAccessError {
  constructor(message: string) {
    super('REMOTE_CLI_USAGE', `${message}\n${REMOTE_CLI_USAGE}`)
    this.name = 'RemoteCliUsageError'
  }
}

export type RemoteCliCommand =
  | { readonly kind: 'relay-fetch'; readonly dir: string }
  | {
      readonly kind: 'relay-run'
      readonly dir: string
      readonly mode: { readonly dev: true } | { readonly configPath: string }
    }

/** Parse the arguments after the program name. */
export function parseRemoteCli(
  argv: readonly string[],
  home: string = homedir(),
): RemoteCliCommand {
  const [group, action, ...rest] = argv
  if (group !== 'relay' || (action !== 'fetch' && action !== 'run'))
    throw new RemoteCliUsageError(`unknown command: ${argv.join(' ')}`)
  let dir = join(home, '.loopzero', 'relay')
  let dev = false
  let configPath: string | undefined
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index]
    const value = (): string => {
      const next = rest.at(index + 1)
      if (next === undefined || next.startsWith('--'))
        throw new RemoteCliUsageError(`${flag} needs a value`)
      index += 1
      return next
    }
    if (flag === '--dir') dir = value()
    else if (flag === '--dev' && action === 'run') dev = true
    else if (flag === '--config' && action === 'run') configPath = value()
    else throw new RemoteCliUsageError(`unknown option ${flag}`)
  }
  if (action === 'fetch') return { kind: 'relay-fetch', dir }
  if (dev === (configPath !== undefined))
    throw new RemoteCliUsageError('relay run takes exactly one of --dev and --config')
  return { kind: 'relay-run', dir, mode: configPath === undefined ? { dev: true } : { configPath } }
}

/** Run a parsed command; resolves with the exit code. */
export async function runRemoteCli(
  command: RemoteCliCommand,
  out: (line: string) => void,
): Promise<number> {
  if (command.kind === 'relay-fetch') {
    const binary = await fetchRelayBinary({ dir: command.dir })
    out(`iroh-relay ${RELAY_VERSION} verified and saved to ${binary}`)
    return 0
  }
  const binary = relayBinaryIn(command.dir)
  if (binary === undefined)
    throw new RemoteCliUsageError(
      `no relay in ${command.dir}: run \`loopzero-remote relay fetch\` first`,
    )
  const child = spawn(binary, relayRunArgs(command.mode), { stdio: 'inherit' })
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      resolve(code ?? (signal === null ? 1 : 128))
    })
  })
}
