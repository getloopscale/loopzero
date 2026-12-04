import { execFile } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { discoverSkillsInOrder } from 'loopzero-agents/skills'
import { maskSecrets } from 'loopzero-gateway'
import { HostError } from 'loopzero-host'
import { RECOMMENDED_MODELS } from 'loopzero-host/models'
import type {
  OperatorConfig,
  OperatorConfigEntry,
  OperatorExtension,
  OperatorExtensions,
  OperatorMemory,
  OperatorModels,
  OperatorUpdate,
} from 'loopzero-host/operator-console'
import { listWorkspacePlugins } from 'loopzero-sdk'
import { withFileLock } from 'loopzero-sdk/persistence'

import { parseFallbackModels, parseThinkingLevel } from '../agent/create-agent.js'
import { parseCustomProviders } from '../agent/custom-providers.js'
import { subscriptionLoginStatus } from '../agent/subscription-login.js'
import { configurationPath, HOT_KEYS, loopclawConfig } from '../config-file.js'
import { memoryBackendName } from '../memory/backend.js'
import type { MemoryWiring } from '../memory/wiring.js'
import { creativeSkillDirs } from '../skills/creative.js'
import { bundledSkills } from '../skills/registry.js'
import { resolveExternalTools } from '../tools/external-tools.js'
import { channelBranch } from '../update.js'
import { requireModel } from './settings.js'

type Env = Record<string, string | undefined>

/**
 * The settings the console changes on a running instance: the hot keys that hold no secret. The
 * agent factories read them from the environment each time they build an agent (B-399), so a change
 * reaches the next turn; every other setting is read once at the start.
 */
const LIVE_KEYS: ReadonlySet<string> = new Set(
  HOT_KEYS.filter((key) => key === 'LOOPCLAW_MODEL' || key === 'LOOPCLAW_MODEL_FALLBACK' || key === 'LOOPCLAW_THINKING'),
)

/** A name that holds a credential, whatever its value: tokens, keys, secrets and passwords. */
const SECRET_NAME = /(TOKEN|KEYS?|SECRET|PASSWORD|PASS|CREDENTIALS?|DSN)(_|$)/

/** The prefixes of the variables LoopClaw reads, so the rest of the process environment stays out. */
const OWN_PREFIXES = ['LOOPCLAW_', 'LOOPZERO_', 'LOOPMEM_', 'OPENROUTER_']

/** What the settings sources read of the running instance. */
export interface OperatorSettingsDeps {
  /** The live environment the agent factories read; `config.set` changes it. */
  readonly env: Env
  readonly homeDir: string
  /** Every configured secret value, so a value that carries one is masked even under a plain name. */
  readonly secretValues: readonly string[]
  /** The configured chat platforms, to group each one's settings. */
  readonly platforms: readonly string[]
}

function isSecret(key: string, value: string | undefined, secretValues: readonly string[]): boolean {
  if (SECRET_NAME.test(key)) return true
  return value !== undefined && value !== '' && secretValues.includes(value)
}

function channelOf(key: string, platforms: readonly string[]): string | undefined {
  return platforms.find((platform) => key.startsWith(`LOOPCLAW_${platform.toUpperCase().replace(/-/g, '_')}_`))
}

/**
 * The effective settings: every LoopClaw variable the environment or the configuration file holds,
 * a secret's value never shown, and `config.set` for the hot model settings. A setting the
 * environment that started LoopClaw pinned is refused, since the file would not win over it.
 */
export function operatorConfig(deps: OperatorSettingsDeps): OperatorConfig {
  const { env } = deps
  const path = (): string => configurationPath(env as NodeJS.ProcessEnv, deps.homeDir)
  const fileValues = (): Readonly<Record<string, string>> => loopclawConfig.values(path())
  return {
    read() {
      const file = path()
      const inFile = fileValues()
      const names = new Set([
        ...Object.keys(inFile),
        ...Object.keys(env).filter((key) => OWN_PREFIXES.some((prefix) => key.startsWith(prefix))),
        ...LIVE_KEYS,
      ])
      const entries: OperatorConfigEntry[] = [...names].sort().map((key) => {
        const value = env[key] ?? inFile[key]
        const set = value !== undefined && value.trim() !== ''
        const secret = isSecret(key, value, deps.secretValues)
        const channel = channelOf(key, deps.platforms)
        return {
          key,
          secret,
          set,
          applies: LIVE_KEYS.has(key) ? 'live' : 'restart',
          ...(set && !secret ? { value: maskSecrets(value, [...deps.secretValues]) } : {}),
          ...(channel === undefined ? {} : { channel }),
        }
      })
      return { ...(existsSync(file) ? { file } : {}), entries }
    },
    async set(key, value) {
      const trimmed = value === null ? undefined : value.trim() === '' ? undefined : value.trim()
      const file = path()
      const inFile = fileValues()
      if (env[key] !== undefined && env[key] !== inFile[key])
        throw new HostError(
          'PINNED_BY_ENVIRONMENT',
          `${key} is set in the environment LoopClaw started with, which wins over the config file; change it there and restart`,
        )
      const candidate: Env = { ...env, [key]: trimmed }
      if (trimmed === undefined) delete candidate[key]
      try {
        if (key === 'LOOPCLAW_THINKING') parseThinkingLevel(trimmed)
        requireModel(candidate)
      } catch (error) {
        throw new HostError('INVALID_SETTING', error instanceof Error ? error.message : String(error), { cause: error })
      }
      // The file first, then the environment: a write that fails leaves the running value as it was.
      try {
        await withFileLock(resolve(file), () => loopclawConfig.setEntry(file, key, trimmed))
      } catch (error) {
        throw new HostError('CONFIG_WRITE_FAILED', `${key} was not saved to ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      }
      if (trimmed === undefined) delete env[key]
      else env[key] = trimmed
    },
  }
}

/** The active route, the fallback chain, the suggested models and each provider's credential state. */
export function operatorModels(deps: Pick<OperatorSettingsDeps, 'env' | 'homeDir'>): OperatorModels {
  const { env } = deps
  const present = (name: string): 'present' | 'missing' => ((env[name]?.trim() ?? '') === '' ? 'missing' : 'present')
  const login = subscriptionLoginStatus(deps.homeDir, env)
  let custom: ReturnType<typeof parseCustomProviders> = []
  try {
    custom = parseCustomProviders(env)
  } catch {
    // A malformed LOOPCLAW_PROVIDERS already refused the start; a later edit shows no custom provider.
  }
  return {
    active: env.LOOPCLAW_MODEL?.trim() || null,
    fallbacks: parseFallbackModels(env.LOOPCLAW_MODEL_FALLBACK),
    catalog: RECOMMENDED_MODELS.map((model) => ({
      id: model.id,
      label: model.label,
      note: `openrouter/${model.openrouter}; ${model.recommendedFor.join(', ')}`,
    })),
    providers: [
      { name: 'openrouter', credential: present('OPENROUTER_API_KEY') },
      { name: 'loopzero', credential: present('LOOPZERO_API_KEY') },
      {
        name: 'openai (subscription)',
        credential: login.state === 'none' ? 'missing' : 'present',
        login: {
          state: login.state,
          ...(login.state === 'oauth' ? { expiresAt: login.expiresAt.getTime() } : {}),
        },
      },
      ...custom.map((provider) => ({ name: provider.name, credential: present(provider.keyEnv) })),
    ],
  }
}

/** Whether `bin` is an executable name on `PATH`. */
function onPath(bin: string, env: Env): boolean {
  return (env.PATH ?? '').split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, bin)))
}

/** The `version description` a plugin folder's package.json gives, when it has a readable one. */
function packageDescription(folder: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version?: unknown; description?: unknown }
    return [manifest.version, manifest.description].filter((part) => typeof part === 'string').join(' ') || undefined
  } catch {
    // A plugin folder without a readable package.json is still listed by its manifest name.
    return undefined
  }
}

/**
 * The plugins in the plugin workspace, by the manifest name the SDK loads them under (the name the
 * runtime switch takes). A manifest the SDK refuses lists every folder as unavailable, with the
 * SDK's reason, since an agent given that workspace would refuse to start as well.
 */
async function pluginsIn(env: Env): Promise<OperatorExtension[]> {
  const workspace = env.LOOPCLAW_PLUGIN_WORKSPACE?.trim() ?? ''
  const root = join(workspace, '.loopzero', 'plugins')
  if (workspace === '' || !existsSync(root)) return []
  let installed: Awaited<ReturnType<typeof listWorkspacePlugins>>
  try {
    installed = await listWorkspacePlugins(workspace)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, source: root, state: 'unavailable' as const, missing: [reason] }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }
  return installed
    .map((plugin) => {
      const description = packageDescription(plugin.root)
      return { name: plugin.name, source: root, state: 'configured' as const, ...(description === undefined ? {} : { description }) }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The skills an owner's session is offered (the workspace's, the user's, the creative ones, then
 * the bundled ones, each name once), with the binaries a bundled skill needs and does not find; the
 * plugins in the plugin workspace; and the configured MCP servers.
 */
export async function operatorExtensions(env: Env, workspace: string): Promise<OperatorExtensions> {
  const home = env.HOME?.trim() || dirname(workspace)
  const dirs: readonly (readonly [string, string])[] = [
    [join(workspace, 'skills'), 'workspace'],
    [join(home, '.loopclaw', 'skills'), 'user'],
    ...creativeSkillDirs(env).map((dir) => [dir, 'creative'] as const),
  ]
  const skills: OperatorExtension[] = []
  for (const [dir, source] of dirs) {
    for (const skill of await discoverSkillsInOrder([dir])) {
      if (skills.some((held) => held.name === skill.name)) continue
      skills.push({ name: skill.name, source, state: 'ready', ...(skill.description === undefined ? {} : { description: skill.description }) })
    }
  }
  for (const skill of bundledSkills()) {
    if (skills.some((held) => held.name === skill.name)) continue
    const missing = (skill.requiresBins ?? []).filter((bin) => !onPath(bin, env))
    skills.push({
      name: skill.name,
      source: 'bundled',
      state: missing.length === 0 ? 'ready' : 'unavailable',
      ...(skill.description === undefined ? {} : { description: skill.description }),
      ...(missing.length === 0 ? {} : { missing }),
    })
  }
  let mcpServers: OperatorExtension[] = []
  try {
    mcpServers = Object.entries(resolveExternalTools(env).mcpServers)
      .map(([name, server]) => ({
        name,
        source: 'command' in (server as object) ? 'stdio' : 'http',
        state: 'configured' as const,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    // The MCP settings were read at the start; one edited since then lists no server here.
  }
  return { skills, plugins: await pluginsIn(env), mcpServers }
}

/** The standalone build inlines the version; a checkout reads package.json, as `loopclaw --version` does. */
declare const __LOOPCLAW_VERSION__: string | undefined
function installedVersion(): string {
  if (typeof __LOOPCLAW_VERSION__ === 'string') return __LOOPCLAW_VERSION__
  const here = dirname(fileURLToPath(import.meta.url))
  for (const candidate of [join(here, '..', 'package.json'), join(here, '..', '..', 'package.json')]) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown }
      if (pkg.name === 'loopclaw' && typeof pkg.version === 'string') return pkg.version
    } catch {
      // try the next candidate
    }
  }
  return 'unknown'
}

function git(args: readonly string[], timeoutMs: number): Promise<string> {
  return new Promise((done, fail) => {
    execFile('git', [...args], { timeout: timeoutMs, encoding: 'utf8' }, (error, stdout) => {
      if (error !== null) fail(error)
      else done(stdout.trim())
    })
  })
}

/**
 * The installed version and commit, and the commit the update channel's branch points at on the
 * remote (`git ls-remote`, which moves no ref). An npm install has no checkout: its command is npm's.
 */
export async function operatorUpdate(env: Env, timeoutMs = 5000): Promise<OperatorUpdate> {
  const version = installedVersion()
  const channel = env.LOOPCLAW_UPDATE_CHANNEL?.trim() || 'stable'
  const dist = dirname(fileURLToPath(import.meta.url))
  let root: string
  try {
    root = await git(['-C', dist, 'rev-parse', '--show-toplevel'], timeoutMs)
  } catch {
    return { version, command: 'npm i -g loopclaw@latest' }
  }
  const marker = join(dist, '.installed-commit')
  const commit = existsSync(marker)
    ? readFileSync(marker, 'utf8').trim()
    : await git(['-C', root, 'rev-parse', 'HEAD'], timeoutMs).catch(() => '')
  let branch: string
  try {
    branch = channelBranch(channel)
  } catch (error) {
    return { version, ...(commit === '' ? {} : { commit }), channel, command: 'loopclaw update', availableError: error instanceof Error ? error.message : String(error) }
  }
  const base = { version, ...(commit === '' ? {} : { commit }), channel, command: `loopclaw update --channel ${channel}` }
  try {
    const line = await git(['-C', root, 'ls-remote', 'origin', `refs/heads/${branch}`], timeoutMs)
    const available = line.split(/\s+/)[0] ?? ''
    return available === '' ? { ...base, availableError: `origin has no ${branch} branch` } : { ...base, availableCommit: available }
  } catch (error) {
    return { ...base, availableError: `git ls-remote origin ${branch} failed: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}` }
  }
}

/** Whether memory is on, the backend, and what the running wiring holds. */
export function operatorMemory(env: Env, memory: MemoryWiring | undefined): OperatorMemory {
  let backend: string
  try {
    backend = memoryBackendName(env)
  } catch {
    backend = 'unknown'
  }
  if (memory === undefined) return { enabled: false, backend }
  return { enabled: true, backend, detail: { tools: memory.tools.map((tool) => tool.name).join(', '), sessionSearch: true } }
}
