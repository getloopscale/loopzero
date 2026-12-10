import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Readable, Writable } from 'node:stream'

import { resolveSandboxPosture } from 'loopzero-agents/sandbox'
import type { BwrapDetection } from 'loopzero-agents/sandbox'
import { describeRecommendedModels, RECOMMENDED_MODELS_CURATED_ON } from 'loopzero-host/models'

import { parseAuthorizationPolicy } from './authorization/policy.js'
import { asConfigError, assertWritable, configurationPath, loopclawConfig } from './config-file.js'
import { LoopClawConfigError } from './control-plane/errors.js'
import { readAdminRpcSetting } from './control-plane/admin-rpc-route.js'
import { readControlPlaneSettings, requireModel } from './control-plane/settings.js'
import { resolveInstance, type LoopClawInstance } from './instance.js'
import { readSessionSettings } from './sessions/session-settings.js'
import { readHostTools } from './tools/tool-settings.js'

/**
 * `loopclaw onboard` (B-374, OC-31): asks for, or takes from flags, the settings a start needs,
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
  /** `--install-daemon` (OC-133): once the file is written, install and start the login service. */
  readonly installDaemon?: boolean
  /** `--operator-pages` (#55): turn on the admin RPC the WebChat's operator pages read. With `--yes` they stay off without it. */
  readonly operatorPages?: boolean
  /** `--host-tools` (#52): give the owners' chats a shell and file tools, confined by bubblewrap. With `--yes` they stay off without it. */
  readonly hostTools?: boolean
}

/** A terminal's input: readline needs a stream, the key prompt needs raw mode. */
export type OnboardInput = Readable & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown }

export interface OnboardIo {
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly stdin: OnboardInput
  readonly stdout: Writable
  readonly isTTY: boolean
  /** Whether bubblewrap can confine the shell here; the SDK's own probe when absent. */
  readonly detectSandbox?: () => BwrapDetection
}

const DEFAULT_MODEL = 'openrouter/google/gemini-2.5-flash-lite'
const DEFAULT_PORT = '8787'

function defaultWorkspace(io: OnboardIo, instance: LoopClawInstance): string {
  if (instance.workspace !== undefined) return instance.workspace
  const data = io.env.XDG_DATA_HOME?.trim() || join(io.homeDir, '.local', 'share')
  return join(data, 'loopclaw', 'workspace')
}

function required(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '')
    throw new LoopClawConfigError(`loopclaw onboard --yes needs ${flag}`)
  return value
}

/** The keys onboarding collects, in the order it asks; the generated tokens are never asked for. */
const ONBOARD_KEYS = [
  'LOOPCLAW_MODEL',
  'OPENROUTER_API_KEY',
  'LOOPCLAW_PORT',
  'LOOPCLAW_OWNERS',
  'LOOPCLAW_WORKSPACE',
  'LOOPCLAW_ADMIN_RPC',
  'LOOPCLAW_HOST_TOOLS',
  'LOOPCLAW_STATE_DIR',
  'LOOPCLAW_CONTROL_TOKEN',
  'LOOPCLAW_WEBCHAT_TOKEN',
] as const
type OnboardKey = (typeof ONBOARD_KEYS)[number]

/** The model key's variable and the values the flags give (`--yes`), checked before anything is asked. */
function fromFlags(
  opts: OnboardOptions,
  io: OnboardIo,
  instance: LoopClawInstance,
): { variable: string; answers: Partial<Record<OnboardKey, string>> } {
  const variable = required(opts.apiKeyEnv, '--api-key-env <NAME>')
  const key = io.env[variable]
  if (key === undefined || key === '') {
    throw new LoopClawConfigError(`--api-key-env names ${variable}, which is not set`, { variable })
  }
  return {
    variable,
    answers: {
      LOOPCLAW_MODEL: required(opts.model, '--model'),
      LOOPCLAW_PORT: required(opts.port, '--port'),
      LOOPCLAW_OWNERS: required(opts.owners, '--owners'),
      LOOPCLAW_WORKSPACE: opts.workspace ?? defaultWorkspace(io, instance),
      LOOPCLAW_ADMIN_RPC: opts.operatorPages === true ? 'on' : 'off',
      LOOPCLAW_HOST_TOOLS: opts.hostTools === true ? 'on' : 'off',
    },
  }
}

/**
 * What the start does with the file (src/main.ts): load it under the caller's profile, resolve the
 * instance, which refuses a setting the profile owns, then run the start's parsers. The first
 * refusal is rethrown unchanged.
 */
function validate(
  entries: Readonly<Record<string, string>>,
  io: OnboardIo,
  workspace: string,
  confined: boolean,
): void {
  const env: Record<string, string> = { ...entries }
  if (io.env.LOOPCLAW_PROFILE !== undefined) env.LOOPCLAW_PROFILE = io.env.LOOPCLAW_PROFILE
  Object.assign(env, resolveInstance(env, { homeDir: io.homeDir }).overrides)
  requireModel(env)
  readControlPlaneSettings(env)
  readAdminRpcSetting(env)
  // The start refuses host tools when bubblewrap cannot confine the shell; say so before writing.
  if (readHostTools(env) && (env.LOOPCLAW_SANDBOX ?? 'workspace-write') !== 'danger-full-access' && !confined) {
    throw new LoopClawConfigError(
      "LOOPCLAW_HOST_TOOLS=on needs bubblewrap (bwrap) to confine the owners' shell, and it was not found: install bubblewrap, or answer off",
      { variable: 'LOOPCLAW_HOST_TOOLS' },
    )
  }
  parseAuthorizationPolicy(env)
  // The workspace is created only once everything passed, so its absence is not a refusal here.
  readSessionSettings(env, (path) =>
    path === workspace && !existsSync(path) ? { isDirectory: () => true } : statSync(path),
  )
}

export async function onboard(opts: OnboardOptions, io: OnboardIo): Promise<string> {
  const path = configurationPath(io.env, io.homeDir)
  if (existsSync(path) && !opts.force) {
    throw new LoopClawConfigError(`${path} exists; pass --force to replace it`, {
      variable: 'LOOPCLAW_CONFIG',
    })
  }
  if (!opts.yes && !io.isTTY)
    throw new LoopClawConfigError('loopclaw onboard needs a terminal; pass --yes and flags instead')
  const instance = resolveInstance(io.env, { homeDir: io.homeDir })
  const flags = opts.yes ? fromFlags(opts, io, instance) : undefined
  const workspace =
    flags?.answers.LOOPCLAW_WORKSPACE ?? instance.workspace ?? defaultWorkspace(io, instance)
  if (instance.workspace !== undefined && workspace !== instance.workspace) {
    throw new LoopClawConfigError(
      `LOOPCLAW_PROFILE sets the workspace to ${instance.workspace}; unset the profile to choose another`,
      {
        variable: 'LOOPCLAW_WORKSPACE',
      },
    )
  }
  const state = io.env.XDG_STATE_HOME?.trim() || join(io.homeDir, '.local', 'state')
  // A profile sets what it owns itself and refuses an explicit value beside it (src/instance.ts).
  const only = ONBOARD_KEYS.filter((key) => !Object.hasOwn(instance.overrides, key))
  // A profile owns its workspace, so there is nothing to ask.
  // The recommended models (OC-142) are shown before the model is asked for, on the OpenRouter route onboarding sets up.
  if (!opts.yes && only.includes('LOOPCLAW_MODEL'))
    io.stdout.write(
      `Recommended models (curated ${RECOMMENDED_MODELS_CURATED_ON}), best first:\n${describeRecommendedModels(
        'openrouter',
      )
        .map((line) => `  ${line}\n`)
        .join('')}`,
    )
  // The shell's default answer follows what the start would accept here (#52).
  const confined = resolveSandboxPosture({
    mode: 'workspace-write',
    ...(io.detectSandbox === undefined ? {} : { detect: io.detectSandbox }),
  }).enforced
  let refusal: unknown
  try {
    await loopclawConfig.onboard(
      { stdin: io.stdin, stdout: io.stdout, env: io.env, homeDir: io.homeDir },
      {
        interactive: !opts.yes,
        force: opts.force,
        only,
        answers: { ...flags?.answers, LOOPCLAW_STATE_DIR: join(state, 'loopclaw') },
        ...(flags === undefined ? {} : { secretFromEnv: { OPENROUTER_API_KEY: flags.variable } }),
        prompts: {
          LOOPCLAW_MODEL: { question: 'Model', default: DEFAULT_MODEL },
          OPENROUTER_API_KEY: { question: 'OpenRouter API key (not shown)' },
          LOOPCLAW_PORT: { question: 'Port', default: DEFAULT_PORT },
          LOOPCLAW_OWNERS: { question: 'Owners, as platform:senderId separated by commas' },
          LOOPCLAW_WORKSPACE: { question: 'Workspace directory', default: workspace },
          LOOPCLAW_ADMIN_RPC: {
            question: 'Operator pages in the WebChat (usage, sessions, schedules, logs), on or off',
            default: 'on',
          },
          LOOPCLAW_HOST_TOOLS: {
            question: confined
              ? "Shell and file tools for the owners' chats, confined by bubblewrap, on or off"
              : "Shell and file tools for the owners' chats (bubblewrap not found, so off until it is installed), on or off",
            default: confined ? 'on' : 'off',
          },
        },
        validate: (entries) => {
          // The package hides what validation threw; the refusal the start would make is kept and rethrown below.
          try {
            assertWritable(entries)
            validate(entries, io, entries.LOOPCLAW_WORKSPACE ?? workspace, confined)
            mkdirSync(entries.LOOPCLAW_WORKSPACE ?? workspace, { recursive: true, mode: 0o700 })
            const stateDir = entries.LOOPCLAW_STATE_DIR ?? instance.overrides.LOOPCLAW_STATE_DIR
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
  io.stdout.write(`loopclaw: configuration written to ${path}\n`)
  io.stdout.write(
    'loopclaw: start it with loopclaw start, then sign a browser in to the WebChat with loopclaw open\n',
  )
  return path
}
