import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

import { parseAuthorizationPolicy } from './authorization/policy.js'
import { asConfigError, assertWritable, configurationPath, loopbotConfig } from './config-file.js'
import { LoopBotConfigError } from './control-plane/errors.js'
import { readControlPlaneSettings, requireModel } from './control-plane/settings.js'
import { resolveInstance, type LoopBotInstance } from './instance.js'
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

function defaultWorkspace(io: OnboardIo, instance: LoopBotInstance): string {
  if (instance.workspace !== undefined) return instance.workspace
  const data = io.env.XDG_DATA_HOME?.trim() || join(io.homeDir, '.local', 'share')
  return join(data, 'loopbot', 'workspace')
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '') throw new LoopBotConfigError(`loopbot onboard --yes needs ${flag}`)
  return value
}

/** The keys onboarding collects, in the order it asks; the generated token is never asked for. */
const ONBOARD_KEYS = ['LOOPBOT_MODEL', 'OPENROUTER_API_KEY', 'LOOPBOT_PORT', 'LOOPBOT_OWNERS', 'LOOPBOT_WORKSPACE', 'LOOPBOT_STATE_DIR', 'LOOPBOT_CONTROL_TOKEN'] as const
type OnboardKey = (typeof ONBOARD_KEYS)[number]

/** The model key's variable and the values the flags give (`--yes`), checked before anything is asked. */
function fromFlags(opts: OnboardOptions, io: OnboardIo, instance: LoopBotInstance): { variable: string; answers: Partial<Record<OnboardKey, string>> } {
  const variable = required(opts.apiKeyEnv, '--api-key-env <NAME>')
  const key = io.env[variable]
  if (key === undefined || key === '') {
    throw new LoopBotConfigError(`--api-key-env names ${variable}, which is not set`, { variable })
  }
  return {
    variable,
    answers: {
      LOOPBOT_MODEL: required(opts.model, '--model'),
      LOOPBOT_PORT: required(opts.port, '--port'),
      LOOPBOT_OWNERS: required(opts.owners, '--owners'),
      LOOPBOT_WORKSPACE: opts.workspace ?? defaultWorkspace(io, instance),
    },
  }
}

/**
 * What the start does with the file (src/main.ts): load it under the caller's profile, resolve the
 * instance, which refuses a setting the profile owns, then run the start's parsers. The first
 * refusal is rethrown unchanged.
 */
function validate(entries: Readonly<Record<string, string>>, io: OnboardIo, workspace: string): void {
  const env: Record<string, string> = { ...entries }
  if (io.env.LOOPBOT_PROFILE !== undefined) env.LOOPBOT_PROFILE = io.env.LOOPBOT_PROFILE
  Object.assign(env, resolveInstance(env, { homeDir: io.homeDir }).overrides)
  requireModel(env)
  readControlPlaneSettings(env)
  parseAuthorizationPolicy(env)
  // The workspace is created only once everything passed, so its absence is not a refusal here.
  readSessionSettings(env, (path) => (path === workspace && !existsSync(path) ? { isDirectory: () => true } : statSync(path)))
}

export async function onboard(opts: OnboardOptions, io: OnboardIo): Promise<string> {
  const path = configurationPath(io.env, io.homeDir)
  if (existsSync(path) && !opts.force) {
    throw new LoopBotConfigError(`${path} exists; pass --force to replace it`, { variable: 'LOOPBOT_CONFIG' })
  }
  if (!opts.yes && !io.isTTY) throw new LoopBotConfigError('loopbot onboard needs a terminal; pass --yes and flags instead')
  const instance = resolveInstance(io.env, { homeDir: io.homeDir })
  const flags = opts.yes ? fromFlags(opts, io, instance) : undefined
  const workspace = flags?.answers.LOOPBOT_WORKSPACE ?? instance.workspace ?? defaultWorkspace(io, instance)
  if (instance.workspace !== undefined && workspace !== instance.workspace) {
    throw new LoopBotConfigError(`LOOPBOT_PROFILE sets the workspace to ${instance.workspace}; unset the profile to choose another`, {
      variable: 'LOOPBOT_WORKSPACE',
    })
  }
  const state = io.env.XDG_STATE_HOME?.trim() || join(io.homeDir, '.local', 'state')
  // A profile sets what it owns itself and refuses an explicit value beside it (src/instance.ts).
  const only = ONBOARD_KEYS.filter((key) => !Object.hasOwn(instance.overrides, key))
  // A profile owns its workspace, so there is nothing to ask.
  let refusal: unknown
  try {
    await loopbotConfig.onboard(
      { stdin: io.stdin, stdout: io.stdout, env: io.env, homeDir: io.homeDir },
      {
        interactive: !opts.yes,
        force: opts.force,
        only,
        answers: { ...flags?.answers, LOOPBOT_STATE_DIR: join(state, 'loopbot') },
        ...(flags === undefined ? {} : { secretFromEnv: { OPENROUTER_API_KEY: flags.variable } }),
        prompts: {
          LOOPBOT_MODEL: { question: 'Model', default: DEFAULT_MODEL },
          OPENROUTER_API_KEY: { question: 'OpenRouter API key (not shown)' },
          LOOPBOT_PORT: { question: 'Port', default: DEFAULT_PORT },
          LOOPBOT_OWNERS: { question: 'Owners, as platform:senderId separated by commas' },
          LOOPBOT_WORKSPACE: { question: 'Workspace directory', default: workspace },
        },
        validate: (entries) => {
          // The package hides what validation threw; the refusal the start would make is kept and rethrown below.
          try {
            assertWritable(entries)
            validate(entries, io, entries.LOOPBOT_WORKSPACE ?? workspace)
            mkdirSync(entries.LOOPBOT_WORKSPACE ?? workspace, { recursive: true, mode: 0o700 })
            const stateDir = entries.LOOPBOT_STATE_DIR ?? instance.overrides.LOOPBOT_STATE_DIR
            if (stateDir !== undefined) mkdirSync(stateDir, { recursive: true, mode: 0o700 })
          } catch (error) {
            refusal = error
            throw error
          }
        },
      },
    )
  } catch (error) {
    throw refusal ?? asConfigError(error, path)
  }
  io.stdout.write(`loopbot: configuration written to ${path}\n`)
  return path
}
