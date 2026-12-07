import type { DaemonDefinition, DaemonOptions } from './daemon-types.js'

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

/** What {@link isValidDaemonName} requires, in words, for an error message. */
const DAEMON_NAME_RULE =
  'Must be 1-64 chars, lowercase alphanumeric + hyphen, starting with [a-z0-9].'

/** Whether `defineDaemon` accepts `name`. Same rule as cron and job names. */
function isValidDaemonName(name: string): boolean {
  return typeof name === 'string' && NAME_RE.test(name)
}

/**
 * Declare a long-lived task that `loopzero start` (and `loopzero dev`) runs in the server process,
 * such as a bot holding a WebSocket to its platform. Pure identity helper with no registration side
 * effect: `loopzero build` finds definitions by walking `server/daemons/` and writes
 * `daemons.json`, which `loopzero start` reads.
 *
 * @example
 * ```ts
 * // server/daemons/discord-bot.ts
 * import { defineDaemon } from 'loopzero/server/daemon'
 *
 * export default defineDaemon('discord-bot', {
 *   async start({ signal, log }) {
 *     const client = new Client({ intents: [GatewayIntentBits.Guilds] })
 *     await client.login(process.env.DISCORD_TOKEN)
 *     log.info('connected')
 *     return () => client.destroy()
 *   },
 * })
 * ```
 */
export function defineDaemon(name: string, options: DaemonOptions): DaemonDefinition {
  if (!isValidDaemonName(name)) {
    throw new Error(`defineDaemon: invalid name "${name}". ${DAEMON_NAME_RULE}`)
  }
  // Checked at run time too: a JavaScript caller, or one casting, can pass anything.
  const start: unknown = Reflect.get(Object(options), 'start')
  if (typeof start !== 'function') {
    throw new TypeError(`defineDaemon: "${name}" needs a start function.`)
  }
  return { name, start: options.start }
}

/** Whether `value` is what `defineDaemon` returns. Used by the build scan and by the boot loader. */
export function isDaemonDefinition(value: unknown): value is DaemonDefinition {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'start' in value &&
    typeof value.start === 'function'
  )
}
