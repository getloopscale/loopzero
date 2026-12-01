import type { Writable } from 'node:stream'

import type { DeviceAuthProvider, DeviceDeps } from 'loopzero-agents/auth'

import { UsageError } from '../cli-args.js'
import { loadConfiguration } from '../config-file.js'
import { resolveInstance } from '../instance.js'
import {
  DEFAULT_SUBSCRIPTION_PROVIDER,
  subscriptionLogin,
  subscriptionLoginStatus,
  subscriptionLogout,
} from './subscription-login.js'

export interface LoginIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdout: Writable
  readonly stderr: Writable
  /** Test seam: the HTTP and clock effects of the device flow. */
  readonly deviceDeps?: Partial<DeviceDeps>
  /** Test seam: the providers `login` knows, by name. */
  readonly loginProviders?: Readonly<Record<string, DeviceAuthProvider>>
}

const LOGIN_USAGE = 'loopclaw login: expected [openai] [--force] or status'

/** The environment the instance runs with: the configuration file, then the profile's homes (`LOOPZERO_AUTH_HOME`). */
function instanceEnv(io: LoginIo): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  Object.assign(env, resolveInstance(env, { homeDir: io.homeDir }).overrides)
  return env
}

function printStatus(io: LoginIo, env: NodeJS.ProcessEnv): number {
  const status = subscriptionLoginStatus(io.homeDir, env)
  if (status.state === 'none') {
    io.stdout.write(`not logged in (no credential at ${status.path})\n`)
    return 3
  }
  if (status.state === 'api-key') {
    io.stdout.write(`${status.path} holds an API key, not a subscription login\n`)
    return 3
  }
  const account = status.accountId === undefined ? '' : `, account ${status.accountId}`
  io.stdout.write(
    `logged in to ${status.provider}${account}; the access token expires ${status.expiresAt.toISOString()} and is refreshed on use (${status.path})\n`,
  )
  return 0
}

/**
 * `loopclaw login [openai] [--force]`: the device login a ChatGPT Plus or Pro plan uses, kept where
 * `LOOPCLAW_MODEL=openai-chatgpt/<model>` reads it. `loopclaw login status`: what is stored, never a
 * token; exit 3 when there is no login.
 */
export async function loginCommand(args: readonly string[], io: LoginIo): Promise<number> {
  const force = args.includes('--force')
  const rest = args.filter((arg) => arg !== '--force')
  if (rest.length > 1 || rest.some((arg) => arg.startsWith('-'))) throw new UsageError(LOGIN_USAGE)
  const env = instanceEnv(io)
  if (rest[0] === 'status') {
    if (force) throw new UsageError(LOGIN_USAGE)
    return printStatus(io, env)
  }
  const result = await subscriptionLogin({
    provider: rest[0] ?? DEFAULT_SUBSCRIPTION_PROVIDER,
    homeDir: io.homeDir,
    env,
    overwrite: force,
    hooks: {
      onPrompt: ({ userCode, verificationUri }) => {
        io.stdout.write(`open ${verificationUri} and enter the code ${userCode}\n`)
      },
    },
    ...(io.deviceDeps === undefined ? {} : { deps: io.deviceDeps }),
    ...(io.loginProviders === undefined ? {} : { providers: io.loginProviders }),
  })
  const account = result.accountId === undefined ? '' : ` (account ${result.accountId})`
  io.stdout.write(
    `logged in to ${result.provider}${account}; saved to ${result.path}. Set LOOPCLAW_MODEL=openai-chatgpt/<model> to use it\n`,
  )
  return 0
}

/** `loopclaw logout`: remove the stored login; exit 0 either way, saying which. */
export function logoutCommand(args: readonly string[], io: LoginIo): number {
  if (args.length > 0) throw new UsageError('loopclaw logout: expected no arguments')
  const { removed, path } = subscriptionLogout(io.homeDir, instanceEnv(io))
  io.stdout.write(removed ? `logged out; removed ${path}\n` : `not logged in (no credential at ${path})\n`)
  return 0
}
