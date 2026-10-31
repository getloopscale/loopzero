import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import type { Readable, Writable } from 'node:stream'

import { parseAuthorizationPolicy } from './authorization/policy.js'
import { assertWritable, configurationPath, writeConfiguration } from './config-file.js'
import { LoopBotConfigError } from './control-plane/errors.js'
import { readControlPlaneSettings, requireModel } from './control-plane/settings.js'
import { resolveInstance } from './instance.js'
import { readSessionSettings } from './sessions/session-settings.js'

/**
 * `loopbot onboard` (B-374, OC-31): asks for, or takes from flags, the settings a start needs,
 * checks them with the start's own parsers, and writes the configuration file. A file onboarding
 * accepts is a file the start accepts, and a refusal writes nothing. No value is ever printed.
 */

export interface OnboardOptions {
  readonly yes: boolean
  readonly force: boolean
  readonly model?: string
  /** The NAME of the variable holding the model key; the key itself never comes from argv. */
  readonly apiKeyEnv?: string
  readonly port?: string
  readonly owners?: string
  readonly workspace?: string
}

/** A terminal's input: readline needs a stream, the key prompt needs raw mode. */
export type OnboardInput = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown }

export interface OnboardIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdin: OnboardInput
  readonly stdout: Writable
  readonly isTTY: boolean
}

const DEFAULT_MODEL = 'openrouter/google/gemini-2.5-flash-lite'
const DEFAULT_PORT = '8787'

interface Answers {
  readonly model: string
  readonly key: string
  readonly port: string
  readonly owners: string
  readonly workspace: string
}

function defaultWorkspace(io: OnboardIo): string {
  const profile = resolveInstance(io.env, { homeDir: io.homeDir })
  if (profile.workspace !== undefined) return profile.workspace
  const data = io.env.XDG_DATA_HOME?.trim() || join(io.homeDir, '.local', 'share')
  return join(data, 'loopbot', 'workspace')
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '') throw new LoopBotConfigError(`loopbot onboard --yes needs ${flag}`)
  return value
}

function fromFlags(opts: OnboardOptions, io: OnboardIo): Answers {
  const variable = required(opts.apiKeyEnv, '--api-key-env <NAME>')
  const key = io.env[variable]
  if (key === undefined || key === '') {
    throw new LoopBotConfigError(`--api-key-env names ${variable}, which is not set`, { variable })
  }
  return {
    model: required(opts.model, '--model'),
    key,
    port: required(opts.port, '--port'),
    owners: required(opts.owners, '--owners'),
    workspace: opts.workspace ?? defaultWorkspace(io),
  }
}

async function question(io: OnboardIo, prompt: string, fallback?: string): Promise<string> {
  // One interface per question: an interface left open in terminal mode echoes every keypress,
  // the key's included, so it is closed before the key is read.
  const rl = createInterface({ input: io.stdin, output: io.stdout, terminal: true })
  try {
    const answer = (await rl.question(fallback === undefined ? `${prompt}: ` : `${prompt} [${fallback}]: `)).trim()
    return answer === '' && fallback !== undefined ? fallback : answer
  } finally {
    rl.close()
  }
}

/** The key, read in raw mode with nothing written back; Enter is `\r` or `\n`, Ctrl-C aborts. */
async function secret(io: OnboardIo, prompt: string): Promise<string> {
  const input = io.stdin
  const setRawMode = input.setRawMode?.bind(input)
  if (setRawMode === undefined) throw new LoopBotConfigError('loopbot onboard needs a terminal; pass --yes and flags instead')
  io.stdout.write(`${prompt}: `)
  setRawMode(true)
  input.resume()
  try {
    return await new Promise<string>((resolve, reject) => {
      let value = ''
      const onData = (chunk: Buffer | string): void => {
        for (const character of chunk.toString()) {
          if (character === '\r' || character === '\n') return finish(() => resolve(value))
          if (character === '\u0003') return finish(() => reject(new LoopBotConfigError('loopbot onboard: interrupted')))
          value = character === '\u007f' || character === '\b' ? value.slice(0, -1) : value + character
        }
      }
      const finish = (settle: () => void): void => {
        input.removeListener('data', onData)
        settle()
      }
      input.on('data', onData)
    })
  } finally {
    setRawMode(false)
    input.pause()
    io.stdout.write('\n')
  }
}

async function ask(io: OnboardIo): Promise<Answers> {
  const model = await question(io, 'Model', DEFAULT_MODEL)
  const key = await secret(io, 'OpenRouter API key (not shown)')
  const port = await question(io, 'Port', DEFAULT_PORT)
  const owners = await question(io, 'Owners, as platform:senderId separated by commas')
  const workspace = await question(io, 'Workspace directory', defaultWorkspace(io))
  return { model, key, port, owners, workspace }
}

function entriesFor(answers: Answers, io: OnboardIo): Record<string, string> {
  const profiled = resolveInstance(io.env, { homeDir: io.homeDir }).profile !== undefined
  const state = io.env.XDG_STATE_HOME?.trim() || join(io.homeDir, '.local', 'state')
  return {
    LOOPBOT_MODEL: answers.model,
    OPENROUTER_API_KEY: answers.key,
    LOOPBOT_PORT: answers.port,
    LOOPBOT_OWNERS: answers.owners,
    LOOPBOT_WORKSPACE: answers.workspace,
    // A profile sets its own state directory, and refuses an explicit one beside it.
    ...(profiled ? {} : { LOOPBOT_STATE_DIR: join(state, 'loopbot') }),
    LOOPBOT_CONTROL_TOKEN: randomBytes(24).toString('hex'),
  }
}

/** The start's parsers over what the start will see; the first refusal is rethrown unchanged. */
function validate(entries: Readonly<Record<string, string>>, io: OnboardIo): void {
  const env = { ...entries, ...resolveInstance(io.env, { homeDir: io.homeDir }).overrides }
  requireModel(env)
  readControlPlaneSettings(env)
  parseAuthorizationPolicy(env)
  const planned = entries.LOOPBOT_WORKSPACE
  // The workspace is created only once everything passed, so its absence is not a refusal here.
  readSessionSettings(env, (path) => (path === planned && !existsSync(path) ? { isDirectory: () => true } : statSync(path)))
}

export async function onboard(opts: OnboardOptions, io: OnboardIo): Promise<string> {
  const path = configurationPath(io.env, io.homeDir)
  if (existsSync(path) && !opts.force) {
    throw new LoopBotConfigError(`${path} exists; pass --force to replace it`, { variable: 'LOOPBOT_CONFIG' })
  }
  if (!opts.yes && !io.isTTY) throw new LoopBotConfigError('loopbot onboard needs a terminal; pass --yes and flags instead')
  const entries = entriesFor(opts.yes ? fromFlags(opts, io) : await ask(io), io)
  assertWritable(entries)
  validate(entries, io)
  mkdirSync(entries.LOOPBOT_WORKSPACE!, { recursive: true, mode: 0o700 })
  writeConfiguration(path, entries, { force: opts.force, ownsDirectory: !io.env.LOOPBOT_CONFIG?.trim() })
  io.stdout.write(`loopbot: configuration written to ${path}\n`)
  return path
}
