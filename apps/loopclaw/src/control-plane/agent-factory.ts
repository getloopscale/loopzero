import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadInstructionTree } from 'loopzero-agents/config'
import type { ExtensionSwitches } from 'loopzero-host/operator-console'

import { readCatalogSearch } from '../agent/catalog-search.js'
import { customProviderPlugins, parseCustomProviders } from '../agent/custom-providers.js'
import { createLoopClawAgent, loopClawAgentOptions } from '../agent/create-agent.js'
import type {
  AgentImport,
  LoopClawAgentOptions,
  LoopClawLocalOptions,
  ThinkingLevel,
} from '../agent/create-agent.js'
import { parseFallbackModels, parseThinkingLevel } from '../agent/create-agent.js'
import { parseApprovedHooks } from '../agent/hook-approval.js'
import { readAgentGuidance, withAgentGuidance } from '../agent/agent-guidance.js'
import { extensionSwitchesOf } from '../agent/extension-switches.js'
import { runAdvisorFor } from '../agent/run-advisor.js'
import { MAIN_AGENT, type AgentProfile } from '../routing/routing-env.js'
import { creativeSkillDirs } from '../skills/creative.js'
import { agentTelemetry, readTelemetrySettings } from '../telemetry/otel.js'
import type { AgentToolOptions } from '../tools/tool-registry.js'
import type { BindEnvironment } from './bind.js'
import { LoopClawConfigError } from './errors.js'
import { requireModel } from './settings.js'
import type { TurnAgent } from './turn.js'

/**
 * OC-55 (B-379): the persona files of a workspace, injected into a chat agent's system prompt, in this order.
 * HEARTBEAT.md is left out: it steers the heartbeat run, not a conversation.
 */
export const PERSONA_FILES = [
  'SOUL.md',
  'IDENTITY.md',
  'USER.md',
  'AGENTS.md',
  'STANDING-ORDERS.md',
] as const

/** One file is cut at this many characters, so a runaway file cannot fill the context. */
export const PERSONA_FILE_LIMIT = 20_000

/** The persona section for `workspace`: each present, non-empty file under its own heading; '' when none. */
export function readPersonaPrompt(workspace: string): string {
  const { blocks } = loadInstructionTree({
    cwd: workspace,
    roots: ['.'],
    fileNames: PERSONA_FILES,
    order: 'as-listed',
    budget: {
      maxDepth: 0,
      maxFiles: PERSONA_FILES.length,
      maxChars: Number.MAX_SAFE_INTEGER,
      maxCharsPerFile: PERSONA_FILE_LIMIT,
    },
  })
  return blocks
    .filter((block) => block.content.trim() !== '')
    .map((block) => `## ${block.path}\n\n${block.content.trim()}`)
    .join('\n\n')
}

/** The slice of `Agent.create` the factory calls; tests pass a fake. */
export type CreateAgent = (options: LoopClawAgentOptions) => Promise<TurnAgent>

/** A chat session's options: the protected set, plus where its transcripts live. */
export interface SessionAgentOptions extends LoopClawAgentOptions {
  readonly local: LoopClawLocalOptions & { readonly cwd: string; readonly sessionDir: string }
}

/** Whether `LOOPCLAW_INCOGNITO=on`: chat turns keep no transcript under the workspace and reach no telemetry (OC-92). */
export function isIncognito(env: BindEnvironment): boolean {
  const value = env.LOOPCLAW_INCOGNITO?.trim()
  if (value === undefined || value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError('LOOPCLAW_INCOGNITO must be on or off', {
    variable: 'LOOPCLAW_INCOGNITO',
  })
}

/**
 * Whether `LOOPCLAW_TRANSCRIPTS=on`: chat sessions keep their transcripts under `<workspace>/.loopclaw`, so a
 * conversation survives a restart. Off (the default), a session's transcript goes to a temp directory removed
 * when the agent is disposed, so a message from a channel is stored in no file of the operator's.
 */
export function keepsTranscripts(env: BindEnvironment): boolean {
  const value = env.LOOPCLAW_TRANSCRIPTS?.trim()
  if (value === undefined || value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError('LOOPCLAW_TRANSCRIPTS must be on or off', {
    variable: 'LOOPCLAW_TRANSCRIPTS',
  })
}

/** `<workspace>/skills` and the user's `~/.loopclaw/skills` for every agent (OC-70). */
function skillsDirOf(
  env: BindEnvironment,
  personal: readonly string[] = [],
  workspace: string | undefined = env.LOOPCLAW_WORKSPACE?.trim(),
): { skillsDir?: string; userSkillsDir: string; extraSkillDirs: string[] } {
  const userSkillsDir = join(env.HOME?.trim() || homedir(), '.loopclaw', 'skills')
  // A person's own library (OC-140), then the creative skills (OC-143), after workspace and user.
  const extraSkillDirs = [...personal, ...creativeSkillDirs(env)]
  return workspace === undefined || workspace === ''
    ? { userSkillsDir, extraSkillDirs }
    : { skillsDir: join(workspace, 'skills'), userSkillsDir, extraSkillDirs }
}

/**
 * The options every LoopClaw agent is built with, the model key passed explicitly (plan D4): the
 * SDK refuses `OPENROUTER_API_KEY` from the environment, so the key is resolved here by the same
 * `requireModel` the start checks.
 *
 * Whoever holds the control token, and every sender who reaches a chat agent (everyone under
 * `LOOPCLAW_DM_POLICY=open`, B-371), writes the prompt, and a prompt can be steered, so the agent
 * is built without the SDK's `shell` builtin (no unsandboxed command runs on the host from a chat)
 * and with memory off (no memory transcript of the conversation lands under the cwd). These options
 * carry no tool: only a `/control` turn's agent gets the start's `agentToolOptions` (B-382),
 * through `createAgentFactory`. The SDK still records each agent in
 * `<stateRoot(cwd)>/agents/registry.json` (`loopzero-sdk/persistence`), outside the workspace, which
 * is why `loopclaw backup` copies that root too (#155); no option turns the record off.
 */
export function agentOptionsFor(
  env: BindEnvironment,
  /** The skill library folder of the person a chat session serves (OC-140); none for every other agent. */
  personalSkillDirs: readonly string[] = [],
  /** The workspace whose `skills` folder the agent reads: a routed agent's own. Default: `LOOPCLAW_WORKSPACE`. */
  skillsWorkspace?: string,
): LoopClawAgentOptions {
  const { model, modelKey, keyPool } = requireModel(env)
  return loopClawAgentOptions({
    model,
    apiKey: modelKey,
    ...(keyPool === undefined ? {} : { keyPool }),
    ...skillsDirOf(env, personalSkillDirs, skillsWorkspace ?? env.LOOPCLAW_WORKSPACE?.trim()),
    approvedHooks: parseApprovedHooks(env),
    providers: customProviderPlugins(parseCustomProviders(env)),
    ...thinkingOf(env),
    ...agentTelemetry(readTelemetrySettings(env)),
    ...switchesOf(env),
    ...readCatalogSearch(env),
  })
}

/** The instance's runtime switch for skills, plugins and MCP servers (OC-153), when it keeps one. */
function switchesOf(env: BindEnvironment): { extensionSwitches?: ExtensionSwitches } {
  const extensionSwitches = extensionSwitchesOf(env)
  return extensionSwitches === undefined ? {} : { extensionSwitches }
}

/**
 * `options` with the transcript directory the SDK would otherwise default to `<home>/.loopzero`: a
 * one-shot channel agent (a trigger run, a digest draft, a chat-completions turn) writes its
 * transcript under `<workspace>/.loopclaw` like a chat session, not into the operator's home, outside
 * the state the operator configured. Incognito sends it to a temp path instead. Absent a workspace
 * (a test), the options are returned as they were.
 */
export function withSessionHome(
  env: BindEnvironment,
  options: LoopClawAgentOptions,
): LoopClawAgentOptions {
  const workspace = env.LOOPCLAW_WORKSPACE?.trim()
  if (workspace === undefined || workspace === '' || options.local.sessionDir !== undefined)
    return options
  const sessionDir = isIncognito(env)
    ? join(tmpdir(), `loopclaw-incognito-${randomUUID()}`)
    : join(workspace, '.loopclaw')
  return { ...options, local: { ...options.local, sessionDir } }
}

function thinkingOf(env: BindEnvironment): { thinking?: ThinkingLevel } {
  const thinking = parseThinkingLevel(env.LOOPCLAW_THINKING)
  return thinking === undefined ? {} : { thinking }
}

/**
 * `options` with the SDK's `modelFallback` when `LOOPCLAW_MODEL_FALLBACK` names models other than the
 * primary (OC-47): the SDK reruns a turn that failed before any output on each of them in turn, on
 * the same agent and key; a secondary on another provider's key is not supported.
 */
function withModelFallback(
  env: BindEnvironment,
  options: LoopClawAgentOptions,
): LoopClawAgentOptions {
  const models = parseFallbackModels(env.LOOPCLAW_MODEL_FALLBACK).filter((model) => model !== options.model)
  return models.length === 0 ? options : { ...options, modelFallback: { models } }
}

/**
 * A chat session's agent: the same protected options as a `/control` turn's, so the reply path
 * keeps the key, the withheld `shell` and memory off, plus its transcripts under
 * `<workspace>/.loopclaw` (plan D6), which is what lets a conversation survive a restart. Under a
 * profile, `workspace` is the profile's own, the directory its `/control` agents work in too.
 */
export function sessionAgentOptions(
  env: BindEnvironment,
  workspace: string,
  personalSkillDirs: readonly string[] = [],
): SessionAgentOptions {
  const incognito = isIncognito(env)
  const transient = incognito || !keepsTranscripts(env)
  // The fallback model rides on a chat session as it does on a `/control` turn (OC-47).
  const { telemetry, ...withoutTelemetry } = withModelFallback(env, agentOptionsFor(env, personalSkillDirs, workspace))
  const options: LoopClawAgentOptions =
    incognito || telemetry === undefined ? withoutTelemetry : { ...withoutTelemetry, telemetry }
  const persona = readPersonaPrompt(workspace)
  return {
    ...options,
    systemPrompt: [options.systemPrompt, persona].filter((part) => part !== '').join('\n\n'),
    // Incognito: the transcript goes to a fresh path under the temp root, never the workspace, created by
    // the SDK only when it writes; the chat sessions remove it when the agent is disposed.
    local: {
      ...options.local,
      cwd: workspace,
      sessionDir: transient
        ? join(tmpdir(), `loopclaw-incognito-${randomUUID()}`)
        : join(workspace, '.loopclaw'),
    },
  }
}

/**
 * One agent per call, for the `/control` socket's turns (one request boundary each), with the
 * start's `agentToolOptions` (B-382): the published loopzero tools bound to the tool root and the
 * sandbox, and the state-directory veto, plus a migration import when the start read one (FR-008).
 * The process entry and the live test both build their agents through this function, so the live
 * check proves the entry's own.
 */
export function createAgentFactory(
  env: BindEnvironment,
  create: CreateAgent = createLoopClawAgent,
  imported?: AgentImport,
  /** `custodian`: the owner's `/control` agent also gets the custodian skills; workers and other agents never do. */
  { custodian = false }: { readonly custodian?: boolean } = {},
): (toolOptions?: AgentToolOptions, identity?: AgentProfile) => Promise<TurnAgent> {
  // Read once, when the factory is made at start (OC-124): every turn gets the same snapshot.
  const guidance = readAgentGuidance(env)
  // Read once at start too: LOOPCLAW_ADVISOR=on gives every agent built here its own advisor (OC-123).
  const withRunAdvisor = runAdvisorFor(env)
  // `identity`: the agent a scheduled automation of a template agent runs as (OC-130): its workspace's
  // persona, skills and accepted plugins in place of the instance's. Never a chat agent's.
  return async (toolOptions, identity) => {
    const { model, modelKey, keyPool } = requireModel(env)
    // A `/control` turn's transcript goes to a temp directory removed on dispose, unless LOOPCLAW_TRANSCRIPTS=on.
    const transient = isIncognito(env) || !keepsTranscripts(env)
    const dir = transient ? join(tmpdir(), `loopclaw-incognito-${randomUUID()}`) : undefined
    const options = withRunAdvisor(loopClawAgentOptions({
      model,
      apiKey: modelKey,
      ...(keyPool === undefined ? {} : { keyPool }),
      approvedHooks: parseApprovedHooks(env),
      providers: customProviderPlugins(parseCustomProviders(env)),
      ...skillsDirOf(env, [], identity?.workspace ?? env.LOOPCLAW_WORKSPACE?.trim()),
      ...(custodian && identity === undefined ? { custodian: true } : {}),
      ...thinkingOf(env),
      ...agentTelemetry(readTelemetrySettings(env)),
      ...(toolOptions === undefined ? {} : { toolOptions }),
      // Installed plugins reach only the owner's `/control` agent, never a chat agent (OC-75).
      ...(identity !== undefined
        ? { pluginWorkspace: identity.workspace }
        : env.LOOPCLAW_PLUGIN_WORKSPACE === undefined || env.LOOPCLAW_PLUGIN_WORKSPACE === ''
          ? {}
          : { pluginWorkspace: env.LOOPCLAW_PLUGIN_WORKSPACE }),
      ...(imported === undefined ? {} : { imported }),
      ...switchesOf(env),
      ...readCatalogSearch(env),
    }))
    // The owner's `/control` agent is the same assistant as the chat one, so it opens with the same persona files (OC-55).
    const workspace = identity?.workspace ?? env.LOOPCLAW_WORKSPACE?.trim() ?? ''
    const persona = workspace === '' ? '' : readPersonaPrompt(workspace)
    const withOwnPersona =
      persona === ''
        ? options
        : {
            ...options,
            systemPrompt: [options.systemPrompt, persona]
              .filter((part) => part !== undefined && part !== '')
              .join('\n\n'),
          }
    // The `/control` agent is the instance's own agent, `main`, for the shared guidance (OC-124).
    const withPersona =
      guidance === undefined
        ? withOwnPersona
        : { ...withOwnPersona, systemPrompt: withAgentGuidance(guidance, withOwnPersona.systemPrompt, identity?.id ?? MAIN_AGENT) }
    const agent = await create(
      withModelFallback(
        env,
        dir === undefined
          ? withPersona
          : { ...withPersona, local: { ...withPersona.local, sessionDir: dir } },
      ),
    )
    return dir === undefined ? agent : removingOnDispose(agent, dir)
  }
}

/**
 * The agent of a chat reply. Whoever reaches the agent writes their prompt (everyone under
 * `LOOPCLAW_DM_POLICY=open`, B-371), so a channel agent holds no tool and writes no memory: it is built from
 * `agentOptionsFor`, with no `shell` (`effectiveToolNames` reads an empty catalog) and memory off.
 * It is its own export, and every session agent is opened through it (`composition.ts`), so the
 * reply path keeps the withheld `shell` and memory off, pinned by its own test, even if the
 * `/control` turn's options change (sprint decision B-377 option A).
 */
export function createChannelAgentFactory<A>(
  env: BindEnvironment,
  create: (options: LoopClawAgentOptions) => Promise<A>,
): () => Promise<A> {
  return async () => create(agentOptionsFor(env))
}

/** The chat path's factory over the SDK, for a caller given no `create` of its own: a trigger run's default (B-397). */
export function createSdkChannelAgentFactory(env: BindEnvironment): () => Promise<TurnAgent> {
  return async () =>
    createLoopClawAgent(withModelFallback(env, withSessionHome(env, agentOptionsFor(env))))
}

/**
 * A WebChat turn's agent: one per turn, through `createChannelAgentFactory`, so WebChat holds no
 * tool, no `shell` and memory off by the same export every chat agent is opened through, not by a
 * second "no tool" mechanism of its own. `create` defaults to the SDK's, as `createAgentFactory`'s.
 */
export function webchatAgentFactory(
  env: BindEnvironment,
  create: CreateAgent = createLoopClawAgent,
): () => Promise<TurnAgent> {
  return async () => create(withModelFallback(env, withSessionHome(env, agentOptionsFor(env))))
}

/** `agent` with its private transcript directory removed once it is disposed (the agent itself, not a wrapper). */
function removingOnDispose(agent: TurnAgent, dir: string): TurnAgent {
  const target = agent as unknown as { dispose?: () => Promise<void> }
  const original = target.dispose
  if (typeof original !== 'function') return agent
  target.dispose = async () => {
    try {
      await original.call(agent)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  return agent
}
