import { parseArgs } from 'node:util'

import { describeError } from './control-plane/errors.js'
import type { OnboardOptions } from './onboard.js'

/** The flags of `loopclaw onboard` and `loopclaw update` (B-374), read strictly. */

/** Bad usage: the command line itself is wrong, which is exit 2 rather than a refusal. */
export class UsageError extends Error {}

export function parseOnboard(args: readonly string[]): OnboardOptions {
  let values
  try {
    ;({ values } = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: false,
      options: {
        yes: { type: 'boolean' },
        force: { type: 'boolean' },
        model: { type: 'string' },
        'api-key-env': { type: 'string' },
        port: { type: 'string' },
        owners: { type: 'string' },
        workspace: { type: 'string' },
        'install-daemon': { type: 'boolean' },
        'operator-pages': { type: 'boolean' },
        'host-tools': { type: 'boolean' },
      },
    }))
  } catch (error) {
    throw new UsageError(`loopclaw onboard: ${describeError(error)}`)
  }
  return {
    yes: values.yes === true,
    force: values.force === true,
    installDaemon: values['install-daemon'] === true,
    operatorPages: values['operator-pages'] === true,
    hostTools: values['host-tools'] === true,
    model: values.model,
    apiKeyEnv: values['api-key-env'],
    port: values.port,
    owners: values.owners,
    workspace: values.workspace,
  }
}

export function parseUpdate(args: readonly string[]): { channel?: string } {
  try {
    const { values } = parseArgs({ args: [...args], strict: true, allowPositionals: false, options: { channel: { type: 'string' } } })
    return { channel: values.channel }
  } catch (error) {
    throw new UsageError(`loopclaw update: ${describeError(error)}`)
  }
}

/** `loopclaw call <number> --message <text>`. */
export function parseCall(args: readonly string[]): { to: string; message: string } {
  const usage = 'loopclaw call: expected <number> --message <text>'
  let parsed
  try {
    parsed = parseArgs({
      args: [...args],
      strict: true,
      allowPositionals: true,
      options: { message: { type: 'string' } },
    })
  } catch (error) {
    throw new UsageError(`loopclaw call: ${describeError(error)}`)
  }
  const [to, ...extra] = parsed.positionals
  const message = parsed.values.message
  if (to === undefined || extra.length > 0 || message === undefined) throw new UsageError(usage)
  return { to, message }
}
