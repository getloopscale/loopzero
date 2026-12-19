import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'

import type { MessageEvent, OutboundAttachment } from 'loopzero-gateway'
import { WEBCHAT_OWNER_SENDER } from '../webchat/chat-id.js'
import { Agent, withCwdMutex } from 'loopzero-sdk'
import type {
  AgentOptions,
  CustomTool,
  MemorySettings,
  Plugin,
  SDKAgent,
  SessionMessage,
  SessionPool,
} from 'loopzero-sdk'
import {
  type ConversationContext,
  conversationContextOf,
  ConversationError,
  forkConversation,
  readConversation,
  type ForkedConversation,
  type TranscriptLocation,
} from 'loopzero-host/chat-commands'
import { forkBeforeUserTurn, listUserTurns } from 'loopzero-agents/session'

import { platformAuthenticatesSender, senderKey } from '../authorization/policy.js'
import { OWNER_SCOPE } from '../memory/memory-store.js'
import { memoryBackend } from '../memory/backend.js'
import { importLegacyFacts, legacyFactsFile } from '../memory/legacy-facts.js'
import {
  createMemory,
  forgetReviewerTranscripts,
  type MemoryWiring,
  memoryEnabled,
} from '../memory/wiring.js'
import { readDatabaseSetting } from '../database-setting.js'
import { type ChatStorage, chatStorageOf } from './chat-storage.js'
import {
  readTemplateOwnerChat,
  templateRuntimes,
  withTemplateExtensions,
} from './template-owner-chat.js'
import { toSdkAgentOptions } from '../agent/create-agent.js'
import { readAgentGuidance, withAgentGuidance } from '../agent/agent-guidance.js'
import { readPersonalLibraries } from '../skills/personal-library.js'
import { creativeSkillDirs } from '../skills/creative.js'
import {
  createSkillLibraryTool,
  modelExampleRunner,
  skillShelf,
  SkillWorkshop,
  skillWriteTool,
} from 'loopzero-agents/tools'
import { Container } from 'loopzero-di'
import { createAgentBoundary } from 'loopzero-di-agent'
import { describeError, LoopClawConfigError } from '../control-plane/errors.js'
import {
  agentOptionsFor,
  createChannelAgentFactory,
  createSdkChannelAgentFactory,
  isIncognito,
  keepsTranscripts,
  sessionAgentOptions,
} from '../control-plane/agent-factory.js'
import { hubTools, readHubSettings } from '../tools/hub-tools.js'
import { ImageOutbox, imageGenerateTool, readImageSettings } from '../tools/image-generation.js'
import { mediaTools, readMediaSettings } from '../tools/media-generation.js'
import { readXaiCodeExecutionSettings, xaiCodeExecutionTools } from '../tools/xai-code-execution.js'
import type { AgentToolOptions } from '../tools/tool-registry.js'
import { discoverSkillsInOrder } from 'loopzero-agents/skills'
import { bundledSkills } from '../skills/registry.js'
import { SessionRouter } from 'loopzero-gateway'
import { envForAgent, readAgentSettings } from '../routing/agent-settings.js'
import { MAIN_AGENT, readAgentRouter, routeInputOf } from '../routing/routing-env.js'
import { workerPlacements, workerSessionAgent, type WorkerDispatch } from './worker-sessions.js'
import { Generations } from './generations.js'
import { THINKING_LEVELS, type ThinkingLevel } from '../agent/create-agent.js'
import { createTurnControl, type TurnControl } from 'loopzero-agents/commands'
import {
  agentIdFor,
  type SessionAgent,
  type SessionLease,
  transcriptGenerationOf,
} from './session-agents.js'
import { withThinkingOnSend } from './thinking-on-send.js'
import { createSessionRouter } from './session-key.js'
import { readSessionSettings, type SessionSettings } from './session-settings.js'

/** What the chat sessions are built from: the slice of `LoopClawOptions` they read. */
export interface ChatSessionsOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly getOrCreate?: (id: string, options: AgentOptions) => Promise<SessionAgent>
  readonly generations?: Generations
  readonly sessionSettings?: SessionSettings
  /** Plugins every session agent is opened with (B-572: the exec approval gate), read when an agent opens. */
  readonly plugins?: () => readonly Plugin[]
  /** The tools and plugins a session opened for `event` holds (a tool profile); absent or undefined: none. */
  readonly toolsFor?: (event: MessageEvent, agent: string) => AgentToolOptions | undefined
  /** The session tools of an owner's direct-chat session (`LOOPCLAW_SESSION_TOOLS`), read when its agent opens. */
  readonly sessionTools?: (key: string, event: MessageEvent) => readonly CustomTool[]
  /** More tools an owner's direct-chat session holds (the research jobs that report back to that chat), read when its agent opens. */
  readonly ownerChatTools?: (event: MessageEvent) => readonly CustomTool[]
  /** Plugins only an owner's direct-chat session holds (recall from the knowledge store), read when its agent opens. */
  readonly ownerChatPlugins?: () => readonly Plugin[]
  /** Wraps the agent of an owner's direct-chat session after memory (the knowledge extractor), with the session key. */
  readonly ownerChatAgent?: <A extends SessionAgent>(agent: A, key: string) => A
  /** What a session's prompt adds about it (the project it works on), read when its agent opens. */
  readonly contextFor?: (key: string) => string | undefined
  /** The paired workers an agent's turns go to (`LOOPCLAW_AGENT_WORKERS`, OC-134); required when that is set. */
  readonly workerHub?: WorkerDispatch
  /** Where sessions, usage and the memory index are kept (OC-131); default: from `LOOPCLAW_DATABASE`, none for files. */
  readonly storage?: ChatStorage
  readonly write: (line: string) => void
}

/** Where the session generations are kept. */
export function sessionsFile(workspace: string): string {
  return join(workspace, '.loopclaw', 'sessions.json')
}

/** The chat sessions as the events see them: `Agent.sessionPool` keyed by session, fed the event. */
export interface ChatSessionPool {
  /** The agent of the event's session, held for one turn until `release()`. */
  lease(event: MessageEvent): Promise<SessionLease>
  /** Start the event's session afresh (`/new`, `/reset`): the next message opens the next generation. */
  reset(event: MessageEvent): Promise<void>
  /** Close the event's current agent once no turn holds it; its next message reopens the same id. */
  rebuild(event: MessageEvent): void
  /**
   * The model, its key or the thinking level changed in the environment (hot reload,
   * getloopscale/loopzero#49): every open agent is rebuilt, so each chat's next turn runs on the new
   * values. Turns in flight finish on the agent they started with.
   */
  modelSettingsChanged(): void
  heldIds(): string[]
  /** Refuse new turns, wait up to 30 s for the ones in flight, then dispose every agent. */
  disposeAll(): Promise<void>
}

/** The WebChat asked to go back before an owner's message the conversation does not have (#61). */
export class RewindTurnError extends Error {
  override readonly name = 'RewindTurnError'
}

/** The owner's messages in a transcript, counted the way `forkBeforeUserTurn` counts them. */
function userTurnsOf(location: TranscriptLocation) {
  return listUserTurns(location.agentId, { cwd: location.cwd, root: location.sessionDir })
}

/** How long stopping waits for turns in flight before disposing their agents anyway. */
const STOP_WAIT_MS = 30_000

/**
 * The turn control of the chat sessions, one for every chat surface (channels and WebChat), keyed
 * by session: `/stop`, `/steer`, `/think` and `/new` reach the turns of a session whichever surface
 * runs them, and the session's thinking level is the control's effort.
 */
export interface ChatTurns {
  readonly control: TurnControl<ThinkingLevel>
  readonly keyOf: (event: MessageEvent) => string
}

/** The chat path's request boundary: it holds the request's event and leases that session's agent. */
export type ChatBoundary = <R>(
  event: MessageEvent,
  work: (lease: SessionLease) => R | Promise<R>,
) => Promise<R>

/**
 * The chat path's sessions and the request boundary over them. The event is the request's seed
 * (`createAgentBoundary`), per request, which a shared variable would not be once two sessions are
 * dispatched at once. The lease the boundary resolves carries no dispose, so
 * the end of the request leaves the agent open (D2).
 */
export function chatSessions(options: ChatSessionsOptions): {
  readonly sessions: ChatSessionPool
  readonly withAgent: ChatBoundary
  readonly keyOf: (event: MessageEvent) => string
  /** The sessions' running turns and thinking levels; a level set there rides on the session's next send. */
  readonly turns: ChatTurns
  /** Whether the session of this message has the skill workshop: an owner's direct message, unless it is turned off. */
  readonly teaches: (event: MessageEvent) => boolean
  /** Whether the message comes from an owner in a direct message: who the owner-only chat commands answer. */
  readonly isOwner: (event: MessageEvent) => boolean
  /** The skills offered to the session of this message: its workspace's, the user's own, then the bundled ones. */
  readonly skills: (
    event: MessageEvent,
  ) => Promise<readonly { readonly name: string; readonly description: string }[]>
  /** The images `image_generate` made in this message's session since they were last taken (OC-64). */
  readonly images: (event: MessageEvent) => OutboundAttachment[]
  readonly memory: MemoryWiring | undefined
  /**
   * The messages of this message's conversation so far, oldest first (`/export`, `/btw`). With
   * `waitForWrites`, after the session's finished turns have written their records; never pass it
   * while a turn runs, since it would wait for that turn.
   */
  readonly conversation: (
    event: MessageEvent,
    options: { readonly waitForWrites: boolean },
  ) => Promise<readonly SessionMessage[]>
  /**
   * `/fork`: the session moves to its next generation, which opens with a copy of the conversation
   * so far; the conversation it leaves is only read. `ConversationError` (`no_history`) when there
   * is nothing to fork yet.
   */
  readonly fork: (event: MessageEvent) => Promise<ForkedConversation>
  /**
   * The WebChat's retry and edit (getloopscale/loopzero#61): the session moves to its next
   * generation, which opens with the conversation up to just before the owner's `beforeUserTurn`-th
   * message (counted from 1); the conversation it leaves is only read. `RewindTurnError` when the
   * conversation has no such message.
   */
  readonly rewind: (event: MessageEvent, beforeUserTurn: number) => Promise<void>
  /**
   * `/btw`: answer `prompt` on a fresh agent with the session's persona and model, no tool and a
   * private transcript removed afterwards, so nothing joins the session and a running turn goes on.
   */
  readonly askAside: (event: MessageEvent, prompt: string) => Promise<string>
  /** The directory the sessions, transcripts and session state live in (`LOOPCLAW_WORKSPACE`). */
  readonly workspace: string
  /** The agent id of this message's session at its current generation. */
  readonly sessionIdOf: (event: MessageEvent) => string
  /**
   * The system prompt and tools this message's session agent was opened with (`/export`,
   * `/export-trajectory`); `undefined` until it opens, and for a session whose turns run on a worker.
   */
  readonly contextOf: (event: MessageEvent) => ConversationContext | undefined
  /** Close session `key`'s agent once no turn holds it; its next message reopens it with fresh options. */
  readonly rebuildKey: (key: string) => void
} {
  const settings = options.sessionSettings ?? readSessionSettings(options.env, statSync)
  const agentRouter = readAgentRouter(options.env, settings.workspace)
  // OC-81: each agent's own model and tool profile; a bad setting refuses the start.
  const agentSettings = readAgentSettings(options.env)
  // OC-134: the agents whose turns run whole on a paired worker; a bad setting refuses the start.
  const placements = workerPlacements(options.env, options.workerHub)
  // Read once at start (OC-124); a refused file refuses the start.
  const guidance = readAgentGuidance(options.env)
  // OC-140: a person's own skill library, for a direct-message session that serves only them.
  const personalLibraryOf = readPersonalLibraries(options.env, settings.workspace, settings.dmScope)
  const baseRouter = createSessionRouter(settings)
  // A routed agent keeps its own sessions even where the DM scope would share one with the main agent.
  const router =
    agentRouter === undefined
      ? baseRouter
      : new SessionRouter((event) => {
          const agent = agentRouter.route(routeInputOf(event)).id
          return `${baseRouter.resolveAgentId(event)}${agent === MAIN_AGENT ? '' : `-as-${agent}`}`
        })
  const incognito = isIncognito(options.env)
  const transient = incognito || !keepsTranscripts(options.env)
  // OC-131: a session that keeps no transcript keeps nothing in the database either.
  const storage = transient
    ? undefined
    : (options.storage ?? chatStorageOf(readDatabaseSetting(options.env)))
  // OC-130: read at start, so a bad value refuses it; the templates themselves are read on first use.
  const templateOf = readTemplateOwnerChat(options.env) ? templateRuntimes(options.env) : undefined
  const open =
    options.getOrCreate ??
    // The skills folder is re-read on every turn of the session, not only when it opens (OC-72).
    ((id: string, agentOptions: AgentOptions) =>
      Agent.getOrCreate(id, toSdkAgentOptions(agentOptions)))
  if (!incognito && transient && options.env.LOOPCLAW_MEMORY?.trim().toLowerCase() === 'on') {
    throw new LoopClawConfigError(
      'LOOPCLAW_MEMORY=on needs LOOPCLAW_TRANSCRIPTS=on: memory recalls from the chat transcripts, and with transcripts off none is kept',
      {
        variable: 'LOOPCLAW_MEMORY',
      },
    )
  }
  const memory = memoryEnabled(options.env, transient)
    ? createMemory(memoryDirectory(options.env), options.write, memoryBackend(options.env))
    : undefined
  const owners = ownerKeys(options.env)
  const workshopOn = options.env.LOOPCLAW_SKILL_WORKSHOP?.trim().toLowerCase() !== 'off'
  // OC-73: only the owner's own direct messages write skills, since a skill is offered to every later session.
  const teaches = (event: MessageEvent): boolean =>
    workshopOn && event.channel.type === 'dm' && scopeOf(event, owners) === OWNER_SCOPE
  // The example of a draft is answered by a fresh agent with no history and no tool.
  const askFresh = async (prompt: string): Promise<string> => {
    const trial = await createSdkChannelAgentFactory(options.env)()
    try {
      const outcome = await (await trial.send(prompt)).wait()
      if (outcome.status !== 'finished') throw new Error(`the example run ended ${outcome.status}`)
      return String(outcome.result ?? '')
    } finally {
      // The port names no dispose; the SDK's agent has one, and a trial left open would leak its session.
      await (trial as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
    }
  }
  const workshopTool = (workspace: string) => {
    // A refused draft is logged with its reason: the operator sees what the agent tried to teach itself.
    const run = modelExampleRunner(askFresh)
    const logged: typeof run = async (draft) => {
      const result = await run(draft)
      if (!result.passed)
        options.write(
          `loopclaw: the agent's skill ${draft.name} was not saved: ${result.output ?? 'its example failed'}`,
        )
      return result
    }
    return skillWriteTool(
      new SkillWorkshop(logged, skillShelf(join(workspace, 'skills'))),
      (name) =>
        options.write(
          `loopclaw: the agent saved the skill ${name} in ${join(workspace, 'skills')} (its example passed)`,
        ),
    )
  }
  // OC-64: with LOOPCLAW_IMAGE_MODEL set, an owner's direct message can draw. Each image costs
  // money on the owner's key, so no other sender's session has the tool.
  const imageSettings = readImageSettings(options.env)
  const outbox = new ImageOutbox()
  const draws = (event: MessageEvent): boolean =>
    imageSettings !== undefined &&
    event.channel.type === 'dm' &&
    scopeOf(event, owners) === OWNER_SCOPE
  // OC-64, OC-141, OC-156, OC-157: video, music and xAI code execution cost money on the owner's key,
  // and a GitHub token may read private repositories, so these too are only an owner's direct
  // message's. A clip goes out with the reply.
  const mediaSettings = readMediaSettings(options.env)
  const hubSettings = readHubSettings(options.env)
  const xaiSettings = readXaiCodeExecutionSettings(options.env)
  const ownerDirect = (event: MessageEvent): boolean =>
    event.channel.type === 'dm' && scopeOf(event, owners) === OWNER_SCOPE
  /** The tools only an owner's direct message holds, bound to the session's workspace. */
  const ownerTools = (event: MessageEvent, workspace: string): CustomTool[] => [
    ...(teaches(event) ? [workshopTool(workspace)] : []),
    ...(imageSettings !== undefined && draws(event)
      ? [
          imageGenerateTool(imageSettings, workspace, (image) =>
            outbox.add(router.resolveAgentId(event), image),
          ),
        ]
      : []),
    ...(mediaSettings !== undefined && ownerDirect(event)
      ? mediaTools(mediaSettings, workspace, (clip) =>
          outbox.add(router.resolveAgentId(event), clip),
        )
      : []),
    ...(ownerDirect(event) ? hubTools(hubSettings) : []),
    ...(ownerDirect(event) ? xaiCodeExecutionTools(xaiSettings) : []),
  ]
  /** The session tools only an owner's direct message holds, bound to that session. */
  const sessionToolsOf = (event: MessageEvent): readonly CustomTool[] =>
    options.sessionTools === undefined ||
    event.channel.type !== 'dm' ||
    scopeOf(event, owners) !== OWNER_SCOPE
      ? []
      : options.sessionTools(router.resolveAgentId(event), event)
  const ownsDirectChat = (event: MessageEvent): boolean =>
    event.channel.type === 'dm' && scopeOf(event, owners) === OWNER_SCOPE
  /**
   * `skill_read` over the sender's skill roots, their library included (OC-140). It goes before the
   * channel's, whose roots leave the library out and whose tool would otherwise win by name.
   */
  const personalSkillRead = (event: MessageEvent): CustomTool[] => {
    const personal = personalLibraryOf?.(event)
    return personal === undefined
      ? []
      : ([...(agentOptionsFor(options.env, [personal.skillsDir]).tools ?? [])] as CustomTool[])
  }
  /** `skill_library` over the sender's own library, in a session that serves only them (OC-140). */
  const libraryTools = (event: MessageEvent): CustomTool[] => {
    const personal = personalLibraryOf?.(event)
    return personal === undefined ? [] : [createSkillLibraryTool(personal)]
  }
  const imported = new Map<string, Promise<void>>()
  // Facts earlier versions kept under the workspace move into the sender's SDK partition, once per scope.
  // A session of the same scope that opens meanwhile waits for the copy rather than starting without it.
  const importLegacy = (scope: string): Promise<void> => {
    if (memory === undefined) return Promise.resolve()
    let done = imported.get(scope)
    if (done === undefined) {
      done = importLegacyFacts(
        legacyFactsFile(settings.workspace),
        memoryDirectory(options.env),
        scope,
        options.write,
      )
      imported.set(scope, done)
    }
    return done
  }
  const container = new Container()
  /** The environment the answering agent's sessions read: its own model when `LOOPCLAW_AGENT_MODELS` names one. */
  const envOf = (event: MessageEvent) =>
    envForAgent(
      options.env,
      agentSettings.get(agentRouter?.route(routeInputOf(event)).id ?? MAIN_AGENT),
    )
  // A bound peer or platform is answered by its own agent: that agent's workspace and persona.
  const workspaceOf = (event: MessageEvent): string =>
    agentRouter?.route(routeInputOf(event)).workspace ?? settings.workspace
  const optionsFor = (event: MessageEvent): AgentOptions => {
    const routed = agentRouter?.route(routeInputOf(event))
    const workspace = workspaceOf(event)
    const personal = personalLibraryOf?.(event)
    const agent = routed?.id ?? MAIN_AGENT
    const own = sessionAgentOptions(
      envForAgent(options.env, agentSettings.get(agent)),
      workspace,
      personal === undefined ? [] : [personal.skillsDir],
    )
    // The shared guidance of the agent that answers (OC-124), around its own persona.
    const persona = { ...own, systemPrompt: withAgentGuidance(guidance, own.systemPrompt, agent) }
    const context = options.contextFor?.(router.resolveAgentId(event))
    const base =
      context === undefined
        ? persona
        : {
            ...persona,
            systemPrompt: [persona.systemPrompt, context]
              .filter((part) => part !== undefined && part !== '')
              .join('\n\n'),
          }
    const profiled = options.toolsFor?.(event, agent)
    const plugins = [
      ...(options.plugins?.() ?? []),
      ...(profiled?.plugins ?? []),
      ...(ownsDirectChat(event) ? (options.ownerChatPlugins?.() ?? []) : []),
    ]
    const withPlugins =
      plugins.length === 0 ? base : { ...base, plugins: [...(base.plugins ?? []), ...plugins] }
    return profiled === undefined ? withPlugins : { ...withPlugins, tools: [...profiled.tools] }
  }
  // Where each opened agent keeps its transcript. A transient session's directory is a fresh temp one
  // per opening, so it is known only once the agent opened; a disposed one reads as no message.
  const locations = new Map<string, TranscriptLocation>()
  // What each opened agent was given (OC-105 `/export`): read from the options it was opened with.
  const contexts = new Map<string, ConversationContext>()
  // Forks of transient sessions, held in a temp directory until the fork's agent opens.
  const staged = new Map<string, TranscriptLocation>()
  const locationOf = (event: MessageEvent, agentId: string): TranscriptLocation | undefined => {
    const known = locations.get(agentId)
    if (known !== undefined || transient) return known
    const local = optionsFor(event).local
    return local?.sessionDir === undefined || typeof local.cwd !== 'string'
      ? undefined
      : { sessionDir: local.sessionDir, cwd: local.cwd, agentId }
  }
  const currentId = (event: MessageEvent): string => {
    const key = router.resolveAgentId(event)
    return agentIdFor(key, generations.current(key))
  }
  // A level set by `/think` or the composer rides on the session's next send (`withThinkingOnSend`),
  // so the agent is kept: a rebuilt one would start a new transcript where transcripts are off (#56, #61).
  const control = createTurnControl<ThinkingLevel>({ effortLevels: THINKING_LEVELS })
  // Spread after the channel's options, which carry the instance-wide LOOPCLAW_THINKING, so the session's level wins.
  const thinkingExtra = (key: string): AgentOptions & { thinking?: ThinkingLevel } => {
    const level = control.effort(key)
    return level === undefined ? {} : { thinking: level }
  }
  // Opened by the chat path's own factory, whose protected options are applied last, so the
  // `shell` withholding and memory off hold whatever `optionsFor` returns (B-377 option A). Only
  // those keys are re-pinned, `local` merged so the session's cwd and the hook gate both hold (B-397).
  const openSession = async (id: string, event: MessageEvent): Promise<SessionAgent> => {
    const placed = placements.get(agentRouter?.route(routeInputOf(event)).id ?? MAIN_AGENT)
    // The worker keeps this session's conversation and persona; nothing of the local agent opens here.
    if (placed !== undefined && options.workerHub !== undefined)
      return workerSessionAgent(options.workerHub, placed, id)
    const sessionOptions = optionsFor(event)
    const dir = sessionOptions.local?.sessionDir
    const cwd = sessionOptions.local?.cwd
    const scope = scopeOf(event, owners)
    await importLegacy(scope)
    if (dir !== undefined && typeof cwd === 'string') {
      const here = { sessionDir: dir, cwd, agentId: id }
      // A fork of a transient session was staged until this agent had a directory of its own.
      const seed = staged.get(id)
      if (seed !== undefined) {
        await forkConversation(seed, here, { sendLock: withCwdMutex })
        staged.delete(id)
        rmSync(seed.sessionDir, { recursive: true, force: true })
      }
      locations.set(id, here)
    }
    const added = [
      ...((teaches(event) || draws(event)) && typeof cwd === 'string'
        ? ownerTools(event, cwd)
        : []),
      ...sessionToolsOf(event),
      ...(ownsDirectChat(event) ? (options.ownerChatTools?.(event) ?? []) : []),
      ...libraryTools(event),
    ]
    const backendOptions = (await memory?.agentOptions()) ?? {}
    // OC-130: only the owner's own direct chat, and only with LOOPCLAW_TEMPLATE_OWNER_CHAT=on.
    const template =
      templateOf !== undefined && ownsDirectChat(event)
        ? await templateOf(agentRouter?.route(routeInputOf(event)).id ?? MAIN_AGENT)
        : undefined
    const build = (agentId: string, extra: AgentOptions): Promise<SessionAgent> =>
      // The channel's protected options carry the model, so they are read with the agent's own (OC-81).
      createChannelAgentFactory<SessionAgent>(envOf(event), (channel) => {
        const opened: AgentOptions = {
          ...sessionOptions,
          ...backendOptions,
          ...channel,
          ...extra,
          // The channel's skill roots are the main workspace's: a routed agent's own workspace and the
          // sender's library (OC-140) are only in the session's, so the session's win.
          ...skillSettingsOf(sessionOptions),
          // The SDK's memory: this sender's own partition, outside the cwd, reviewed after each turn.
          ...(memory === undefined
            ? {}
            : { memory: withIndexStore(memory.settings(scope), storage) }),
          ...(backendOptions.plugins === undefined
            ? {}
            : {
                plugins: [
                  ...pluginList(extra.plugins ?? channel.plugins ?? sessionOptions.plugins),
                  ...pluginList(backendOptions.plugins),
                ],
              }),
          // The session's prompt carries the persona; `...channel` would replace it with the bare notice.
          systemPrompt: extra.systemPrompt ?? sessionOptions.systemPrompt ?? channel.systemPrompt,
          // Every source's tools together: the channel's carry `skill_read` and would otherwise replace
          // the profile's. A name already taken keeps its first tool.
          tools: uniqueByName([
            ...(extra.tools ?? []),
            ...personalSkillRead(event),
            ...(channel.tools ?? []),
            ...(sessionOptions.tools ?? []),
            ...added,
          ]),
          local: {
            ...sessionOptions.local,
            ...channel.local,
            ...(storage === undefined
              ? {}
              : { sessionStore: storage.sessionStore, usageStore: storage.usageStore }),
          },
        }
        const extended = template === undefined ? opened : withTemplateExtensions(opened, template)
        contexts.set(agentId, conversationContextOf(extended))
        // The instance's level (LOOPCLAW_THINKING) under the session's own, read again on every send.
        const instanceLevel = (
          { ...sessionOptions, ...backendOptions, ...channel } as { thinking?: ThinkingLevel }
        ).thinking
        const sessionKey = keyOf(agentId)
        return open(agentId, extended).then((agent) =>
          withThinkingOnSend(
            agent,
            agentId,
            extended.model,
            () => control.effort(sessionKey) ?? instanceLevel,
          ),
        )
      })()
    try {
      const opened = await build(id, thinkingExtra(keyOf(id)))
      const recorded =
        memory === undefined ? opened : memory.record(opened, surfaceOf(id), keyOf(id), scope)
      const agent =
        options.ownerChatAgent !== undefined && ownsDirectChat(event)
          ? options.ownerChatAgent(recorded, keyOf(id))
          : recorded
      return reportDisposeFailure(
        transient ? withIncognitoCleanup(agent, dir) : agent,
        keyOf(id),
        options.write,
      )
    } catch (error) {
      if (transient) removeIncognitoDir(dir)
      throw error
    }
  }
  const generations = options.generations ?? Generations.load(sessionsFile(settings.workspace))
  // Disposing an agent waits for the transcript of its last turn, which the SDK writes after the run
  // has ended. Each open agent's disposal settles a promise here, so a reset can hand the retired
  // agents' disposals to the next turn of its key (#151).
  const disposals = new Map<string, { readonly done: Promise<void>; readonly settle: () => void }>()
  const pool: SessionPool<MessageEvent> = Agent.sessionPool<MessageEvent>({
    // The pool hands the first lease's event to the factory: the options and scope come from it.
    // The pool types its agents as `SDKAgent`; these are `SessionAgent`s (the app's own port).
    agent: async ({ agentId, context }) => {
      const opened = await openSession(agentId, context)
      let settle: () => void = () => undefined
      const done = new Promise<void>((resolve) => (settle = resolve))
      disposals.set(agentId, { done, settle })
      return afterDispose(opened, () => {
        disposals.delete(agentId)
        settle()
        // A turn still running at the reset wrote its transcript before this disposal ended.
        forgetResetAfterDisposal(context)
      }) as unknown as SDKAgent
    },
    agentId: agentIdFor,
    generations,
    idleMs: settings.idleMinutes * 60_000,
    maxOpen: settings.maxOpenSessions,
  })
  // Every session key leased so far: a rebuild of one whose agent is no longer open does nothing.
  const leasedKeys = new Set<string>()
  let stopping = false
  const refuseIfStopping = (): void => {
    if (stopping) throw new Error('loopclaw is stopping: no new chat turn starts')
  }
  // The SDK writes each finished turn to the scope's memory partition, where memory_search finds it,
  // and it writes after the run has ended: a reset right after a turn comes before that turn's file.
  // So a reset key forgets its earlier generations again on every lease, before the turn can search.
  const forgottenBelow = new Map<string, number>()
  const forgetReset = (event: MessageEvent, key: string): void => {
    const below = forgottenBelow.get(key)
    if (memory === undefined || below === undefined) return
    const isForgotten = (agentId: string): boolean =>
      (transcriptGenerationOf(agentId, key) ?? below) < below
    memory.forgetTranscripts(scopeOf(event, owners), isForgotten)
    forgetReviewerTranscripts(workspaceOf(event), isForgotten)
  }
  function forgetResetAfterDisposal(event: MessageEvent): void {
    try {
      forgetReset(event, router.resolveAgentId(event))
    } catch (error) {
      options.write(`loopclaw: forgetting a reset conversation failed: ${describeError(error)}`)
    }
  }
  // The turns each key holds a lease for, and the disposals of the agents a reset retired while it
  // held none: the next turn of that key waits for them before it forgets the conversation again.
  const turnsInFlight = new Map<string, number>()
  const retiredDisposals = new Map<string, Promise<void>>()
  const sessions: ChatSessionPool = {
    async lease(event) {
      refuseIfStopping()
      try {
        const key = router.resolveAgentId(event)
        const retired = retiredDisposals.get(key)
        if (retired !== undefined) {
          await retired
          if (retiredDisposals.get(key) === retired) retiredDisposals.delete(key)
        }
        forgetReset(event, key)
        leasedKeys.add(key)
        const lease = await pool.lease(key, event)
        turnsInFlight.set(key, (turnsInFlight.get(key) ?? 0) + 1)
        let released = false
        return {
          agent: lease.agent as unknown as SessionAgent,
          agentId: lease.agentId,
          release: () => {
            if (!released) {
              released = true
              turnsInFlight.set(key, (turnsInFlight.get(key) ?? 1) - 1)
            }
            lease.release()
          },
          reopen: () => pool.rebuild(key),
        }
      } catch (error) {
        // A stop that began while the lease waited (a reset, a dispose, an opening) refuses it.
        refuseIfStopping()
        throw error
      }
    },
    // `/new` and `/reset`: the conversation leaves the search with its history (forgetReset).
    reset: async (event) => {
      const key = router.resolveAgentId(event)
      const below = generations.current(key) + 1
      forgottenBelow.set(key, below)
      forgetReset(event, key)
      // With no turn of this key running, the retired agent is disposed at once, and the next turn
      // waits for that disposal, so the last turn's transcript is on disk when it forgets again.
      // A turn still running is not waited for, since it may wait for an approval nobody gives;
      // its transcript is forgotten once its agent is disposed (afterDispose in the pool factory).
      const retired =
        (turnsInFlight.get(key) ?? 0) > 0
          ? []
          : pool
              .heldIds()
              .filter((agentId) => (transcriptGenerationOf(agentId, key) ?? below) < below)
              .flatMap((agentId) => disposals.get(agentId)?.done ?? [])
      await pool.reset(key)
      if (retired.length > 0) {
        retiredDisposals.set(
          key,
          Promise.all(retired).then(() => undefined),
        )
      }
    },
    rebuild: (event) => pool.rebuild(router.resolveAgentId(event)),
    modelSettingsChanged: () => {
      for (const key of leasedKeys) pool.rebuild(key)
    },
    heldIds: () => pool.heldIds(),
    async disposeAll() {
      stopping = true
      for (const seed of staged.values()) rmSync(seed.sessionDir, { recursive: true, force: true })
      staged.clear()
      const { stillRunning } = await pool.disposeAll({ drainMs: STOP_WAIT_MS })
      for (const key of stillRunning)
        options.write(`loopclaw: stopping with a turn still running in session ${key}`)
      // The agents are gone; the stores they wrote through close last.
      await storage?.dispose()
    },
  }
  const boundary = createAgentBoundary<MessageEvent, SessionLease>({
    container,
    factory: (event) => sessions.lease(event),
  })
  return {
    sessions,
    memory,
    workspace: settings.workspace,
    sessionIdOf: currentId,
    contextOf: (event) => contexts.get(currentId(event)),
    rebuildKey: (key) => pool.rebuild(key),
    keyOf: (event) => router.resolveAgentId(event),
    turns: { control, keyOf: (event) => router.resolveAgentId(event) },
    teaches,
    images: (event) => outbox.take(router.resolveAgentId(event)),
    isOwner: (event) => event.channel.type === 'dm' && scopeOf(event, owners) === OWNER_SCOPE,
    skills: async (event) => {
      const workspace = optionsFor(event).local?.cwd
      const dirs = [
        ...(typeof workspace === 'string' ? [join(workspace, 'skills')] : []),
        join(options.env.HOME?.trim() || homedir(), '.loopclaw', 'skills'),
        // The sender's own library (OC-140) and the creative skills (OC-143), as the session offers them.
        ...[personalLibraryOf?.(event)?.skillsDir].filter(
          (dir): dir is string => dir !== undefined,
        ),
        ...creativeSkillDirs(options.env),
      ]
      const found = await discoverSkillsInOrder(dirs)
      const names = new Set(found.map((skill) => skill.name))
      return [...found, ...bundledSkills().filter((skill) => !names.has(skill.name))].map(
        (skill) => ({
          name: skill.name,
          description: skill.description ?? '',
        }),
      )
    },
    withAgent: (event, work) => boundary.withAgent(event, work),
    conversation: async (event, { waitForWrites }) => {
      const at = locationOf(event, currentId(event))
      // The app's own `withCwdMutex`: the session agents run on this copy of the SDK.
      return at === undefined ? [] : readConversation(at, { waitForWrites, sendLock: withCwdMutex })
    },
    fork: async (event) => {
      const key = router.resolveAgentId(event)
      const generation = generations.current(key)
      const from = locationOf(event, agentIdFor(key, generation))
      if (from === undefined)
        throw new ConversationError('no_history', `session ${key} has no message to fork yet`)
      const next = agentIdFor(key, generation + 1)
      const local = optionsFor(event).local
      // A transient session's next agent gets its directory when it opens, so the copy waits in a temp one.
      const sessionDir = transient
        ? mkdtempSync(join(tmpdir(), 'loopclaw-fork-'))
        : local?.sessionDir
      if (sessionDir === undefined || typeof local?.cwd !== 'string') {
        throw new ConversationError('no_history', `session ${key} keeps no transcript to fork`)
      }
      const target = { sessionDir, cwd: local.cwd, agentId: next }
      let forked: ForkedConversation
      try {
        forked = await forkConversation(from, target, { sendLock: withCwdMutex })
      } catch (error) {
        if (transient) rmSync(sessionDir, { recursive: true, force: true })
        throw error
      }
      if (transient) staged.set(next, target)
      // The history moves to the next agent, so its turns stay searchable.
      await pool.reset(key)
      return forked
    },
    rewind: async (event, beforeUserTurn) => {
      const key = router.resolveAgentId(event)
      const generation = generations.current(key)
      const from = locationOf(event, agentIdFor(key, generation))
      // Every record of the last turn is written before the turns are counted and the cut is taken.
      if (from !== undefined)
        await readConversation(from, { waitForWrites: true, sendLock: withCwdMutex })
      const turns = from === undefined ? 0 : (await userTurnsOf(from)).length
      if (from === undefined || beforeUserTurn > turns) {
        throw new RewindTurnError(
          `session ${key} has ${String(turns)} message(s) of the owner, so there is no message ${String(beforeUserTurn)} to go back before`,
        )
      }
      // Before the first message nothing is kept: the session starts over, as `/new` does. A cut with
      // no message would be staged as a fork the next agent cannot open ("has no message to fork yet").
      if (beforeUserTurn === 1) {
        await sessions.reset(event)
        return
      }
      const next = agentIdFor(key, generation + 1)
      const local = optionsFor(event).local
      if (typeof local?.cwd !== 'string')
        throw new ConversationError('no_history', `session ${key} keeps no transcript to rewind`)
      if (transient) {
        // The next agent gets its directory when it opens: the cut copy waits in a temp one, beside a
        // full copy that is the cut's source, since the session's own directory goes with its agent.
        const sessionDir = mkdtempSync(join(tmpdir(), 'loopclaw-rewind-'))
        try {
          const copy = { sessionDir, cwd: local.cwd, agentId: `${next}-source` }
          await forkConversation(from, copy, { sendLock: withCwdMutex })
          await forkBeforeUserTurn(copy.agentId, next, beforeUserTurn, {
            cwd: local.cwd,
            root: sessionDir,
          })
        } catch (error) {
          rmSync(sessionDir, { recursive: true, force: true })
          throw error
        }
        staged.set(next, { sessionDir, cwd: local.cwd, agentId: next })
      } else {
        await forkBeforeUserTurn(from.agentId, next, beforeUserTurn, {
          cwd: local.cwd,
          root: from.sessionDir,
        })
      }
      // The kept turns move to the next agent, so they stay searchable.
      await pool.reset(key)
    },
    askAside: async (event, prompt) => {
      const base = optionsFor(event)
      const dir = mkdtempSync(join(tmpdir(), 'loopclaw-aside-'))
      try {
        const agent = await createChannelAgentFactory<SessionAgent>(options.env, (channel) =>
          open(`loopclaw-aside-${randomUUID()}`, {
            ...base,
            ...channel,
            ...thinkingExtra(router.resolveAgentId(event)),
            systemPrompt: base.systemPrompt ?? channel.systemPrompt,
            tools: [],
            local: { ...base.local, ...channel.local, sessionDir: dir },
          }),
        )()
        try {
          const outcome = await (await agent.send(prompt)).wait()
          if (outcome.status !== 'finished')
            throw new Error(`the side question's run ended ${outcome.status}`)
          return String(outcome.result ?? '')
        } finally {
          await agent.dispose()
        }
      } finally {
        if (transient) removeIncognitoDir(base.local?.sessionDir)
        rmSync(dir, { recursive: true, force: true })
      }
    },
  }
}

/** The session key inside an agent id (`agentIdFor`), and the surface (platform) its first segment names. */
const keyOf = (id: string): string => id.replace(/^loopclaw-/, '').replace(/-g\d+$/, '')
// A labelled account's key names its platform `telegram@alerts` (OC-81); the surface is the platform.
const surfaceOf = (id: string): string => (keyOf(id).split('-')[0] ?? 'chat').split('@')[0]!

/** `tools` with each name once, the first tool of a name kept: the SDK refuses a name given twice. */
function uniqueByName(tools: readonly CustomTool[]): CustomTool[] {
  const seen = new Set<string>()
  return tools.filter((tool) => !seen.has(tool.name) && Boolean(seen.add(tool.name)))
}

/** The plugins of an options object that lists them (the SDK also takes a settings object). */
function pluginList(plugins: AgentOptions['plugins']): readonly Plugin[] {
  return Array.isArray(plugins) ? (plugins as readonly Plugin[]) : []
}

/** Where the SDK keeps facts and the turn log: the instance's state directory, never an agent's cwd. */
function memoryDirectory(env: Readonly<Record<string, string | undefined>>): string {
  const state = env.LOOPCLAW_STATE_DIR?.trim()
  return join(
    state === undefined || state === ''
      ? join(env.LOOPZERO_HOME?.trim() || join(homedir(), '.loopzero'), 'loopclaw')
      : state,
    'memory',
  )
}

/** The `platform:senderId` keys `LOOPCLAW_OWNERS` names, compared the way the owner policy does. */
function ownerKeys(env: Readonly<Record<string, string | undefined>>): ReadonlySet<string> {
  const keys = (env.LOOPCLAW_OWNERS ?? '').split(',').flatMap((entry) => {
    const at = entry.indexOf(':')
    return at < 1 ? [] : [senderKey(entry.slice(0, at).trim(), entry.slice(at + 1).trim())]
  })
  // The WebChat names its owner only for a browser holding an owner's session (#52).
  return new Set([...keys, senderKey('webchat', WEBCHAT_OWNER_SENDER)])
}

/**
 * Whose facts a session reads and writes: an owner's sessions share the owner scope; any other DM
 * sender has a scope of their own, and a group, thread or topic one per channel. Facts never cross scopes.
 */
function scopeOf(event: MessageEvent | undefined, owners: ReadonlySet<string>): string {
  if (event === undefined) return OWNER_SCOPE
  const sender = senderKey(event.platform, event.sender.id)
  if (event.channel.type === 'dm')
    return platformAuthenticatesSender(event.platform) && owners.has(sender) ? OWNER_SCOPE : sender
  return `${event.platform}:channel:${event.channel.id}`
}

/** The skill roots and their per-turn refresh an agent's options carry, as they are. */
function skillSettingsOf(agentOptions: AgentOptions): AgentOptions {
  const { skills, skillsRefresh } = agentOptions as AgentOptions & { skillsRefresh?: unknown }
  return {
    ...(skills === undefined ? {} : { skills }),
    ...(skillsRefresh === undefined ? {} : { skillsRefresh }),
  } as AgentOptions
}

/** `agent`, calling `disposed` once its disposal has ended, whether or not it failed. */
function afterDispose(agent: SessionAgent, disposed: () => void): SessionAgent {
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'dispose') {
        return async (): Promise<void> => {
          try {
            await target.dispose()
          } finally {
            disposed()
          }
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  })
}

/** An incognito agent whose private transcript directory is removed once it is disposed. */
export function withIncognitoCleanup(agent: SessionAgent, dir: string | undefined): SessionAgent {
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'dispose') {
        return async (): Promise<void> => {
          try {
            await target.dispose()
          } finally {
            removeIncognitoDir(dir)
          }
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  })
}

/** Only a directory under the temp root is ever removed, whatever `dir` holds. */
function removeIncognitoDir(dir: string | undefined): void {
  if (dir !== undefined && resolve(dir).startsWith(resolve(tmpdir()) + sep))
    rmSync(dir, { recursive: true, force: true })
}

/** A disposal that fails is named in one line and swallowed: the pool's drain must reach every agent. */
function reportDisposeFailure(
  agent: SessionAgent,
  key: string,
  write: (line: string) => void,
): SessionAgent {
  return new Proxy(agent, {
    get(target, property) {
      if (property === 'dispose') {
        return async (): Promise<void> => {
          try {
            await target.dispose()
          } catch (error) {
            write(`loopclaw: disposing the agent of session ${key} failed: ${describeError(error)}`)
          }
        }
      }
      const value: unknown = Reflect.get(target, property, target)
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value
    },
  })
}

/** `settings` with the memory index kept in `storage` (OC-131); as they are without one. */
function withIndexStore(
  settings: MemorySettings,
  storage: ChatStorage | undefined,
): MemorySettings {
  return storage === undefined
    ? settings
    : { ...settings, index: { ...settings.index, store: storage.memoryIndex } }
}
