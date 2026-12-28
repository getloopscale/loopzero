import 'reflect-metadata'

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createReasoningSwitch } from './channels/owner-commands.js'
import { resolveExternalTools } from './tools/external-tools.js'

import { redactSecrets } from 'loopzero-gateway'
import type {
  BasePlatformAdapter,
  ChannelDescriptor,
  GatewayHandler,
  GatewayHook,
  PlatformName,
} from 'loopzero-gateway'
import { Agent } from 'loopzero-sdk'
import type { AgentOptions, CustomTool, Plugin, SDKAgent } from 'loopzero-sdk'

import { type AgentComposition, createContainer } from './agent-container.js'
import { LoopClawConfigError } from './control-plane/errors.js'
import {
  allowlistEntryOf,
  allowlistPlatforms,
  type AuthorizationPolicy,
  isPolicyOwner,
  loopClawSenderTrust,
  parseAuthorizationPolicy,
} from './authorization/policy.js'
import { type AdapterBuildOptions, adapterBuilders } from './channels/adapter-factory.js'
import { maskSecrets } from 'loopzero-gateway'
import { AppHostStartError, createAppHost, type AppHostCloseResult } from 'loopzero-host/app-host'
import { createChannelAssistant } from 'loopzero-host/channel-assistant'
import { DEFAULT_ACCOUNT, accountOf, channelKey } from 'loopzero-host/channel-accounts'
import {
  ChannelAccessError,
  describeUnservedChannels,
  openAccountPairingStore,
  requireBroadcastChannelsConfigured,
} from 'loopzero-host/channel-access'
import type { AccountPairingStore } from 'loopzero-host/channel-access'
import {
  type ChatLoops,
  createChatLoops,
  createSenderNames,
  createSessionModelSwitch,
  openRuntimeAllowlist,
  openSpokenReplies,
  platformUserLookupOf,
  senderNamesHook,
} from 'loopzero-host/chat-commands'
import type { RetryPolicy } from './channels/channel-loop.js'
import { channelHookParts } from './channel-hooks.js'
import { createChatExecApproval, sessionKeyOfAgent } from './channels/exec-approval-chat.js'
import { readAdvisorSettings } from './channels/advisor.js'
import type { MessageEvent } from 'loopzero-gateway'
import { readCompactSettings, type CompactSettings } from './channels/compact-command.js'
import { createAcpSessions, type AcpSessions } from './channels/acp-command.js'
import { createUsageHook } from './channels/usage-hook.js'
import type { ChannelLoop, PlatformBuild } from './channels/channel-loop.js'
import { installOutputMask, type MaskableStream } from './control-client/masked-entry.js'
import {
  type ConfiguredPlatform,
  descriptorFor,
  isBaileys,
  resolvePlatforms,
} from './channels/platforms.js'
import { createLoginCodes, type LoginCodes, qrWriter } from './channels/whatsapp-qr.js'

import { readLoopClawDisplayConfig } from './channels/display-config.js'
import { createReplyHandler, type TurnAgent } from './channels/reply-handler.js'
import { readAckReaction, typingEnabled, withoutTyping } from './channels/typing.js'
import {
  createSdkChannelAgentFactory,
  isIncognito,
  webchatAgentFactory,
} from './control-plane/agent-factory.js'
import type { CreateAgent } from './control-plane/agent-factory.js'
import { controlOptions, devicePairingFor } from './control-plane/control-wiring.js'
import { workerHubFor } from './sessions/worker-sessions.js'
import { loadCityLookup } from './control-plane/geo-city.js'
import { rpcFirst } from './control-plane/rpc-route.js'
import { browsersFirst } from './control-plane/browsers-route.js'
import {
  browserObserverFirst,
  openBrowserObserver,
  readBrowserObserverMode,
} from './sandbox/browser-observer.js'
import type { DockerRunner } from 'loopzero-agents/sandbox'
import { adminRpcFirst, readAdminRpcSetting } from './control-plane/admin-rpc-route.js'
import { withOwnerOperator } from './webchat/owner-operator.js'
import { createWebApprovals, type WebApprovals } from './webchat/web-approvals.js'
import type { ScheduledAnswer } from './webchat/scheduled-routes.js'
import { WEBCHAT_OWNER_KEY_PREFIX } from './sessions/session-key.js'
import {
  type AttentionNotices,
  openLoopClawWebPush,
  readWebPushSettings,
  webPushWorkerFor,
  withPairingNotices,
} from './control-plane/web-push.js'
import { createOperatorFeed, operatorConsoleSources } from './control-plane/operator-console.js'
import { extensionSwitchesOf } from './agent/extension-switches.js'
import {
  openSyntheticChannel,
  qaRoutesFirst,
  readQaSettings,
  syntheticAccountPath,
} from './qa/qa-wiring.js'
import { readQaJudge } from './qa/qa-judge.js'
import type { SyntheticChannel } from 'loopzero-host/synthetic-channel'
import {
  openPortals,
  portalsFirst,
  portalTools,
  withPortalLaunch,
} from './portals/portal-wiring.js'
import {
  type LoopClawBrowserAccess,
  openBrowserAccess,
  setMiniAppMenuButtons,
} from './webchat/browser-access.js'
import { readTrustedProxy } from './control-plane/trusted-proxy.js'
import { type HttpHandler, serveHandler } from './control-plane/http-dispatch.js'
import { type ControlPlaneHandle, listenControlPlane } from './control-plane/listener.js'
import { readControlPlaneSettings, type ControlPlaneSettings } from './control-plane/settings.js'
import { processSecrets } from './secrets.js'
import {
  builtinSecretStores,
  createJsonlLedger,
  createModelCommandReviewer,
  type ApprovalLedger,
  resolveSecretRefs,
  type SecretStore,
} from 'loopzero-agents/auth'
import { a2aLines, readA2ASettings } from './a2a/a2a-settings.js'
import { a2aRoute } from './a2a/a2a-route.js'
import { peerTools } from './a2a/peer-tools.js'
import { RelayClient, RelayTurnGate, relayTools } from './relay/relay-client.js'
import { relayRoute } from './relay/relay-server.js'
import { readRelaySettings, relaySecrets } from './relay/relay-settings.js'
import { startMcpRelayConnector } from 'loopzero-agents/mcp-relay'
import { mcpRelayDispatch, mcpRelaySecrets, readMcpRelaySettings } from './mcp-relay/command.js'
import { RelayState } from './relay/relay-state.js'
import { installShutdown, type SignalSource } from './control-plane/shutdown.js'
import { formatAddress, reportSurfacesOff } from './control-plane/start-output.js'
import {
  runLoopClawTurn,
  type TurnOptions,
  type TurnRunner,
  type WithAgent,
} from './control-plane/turn.js'
import {
  composedMessage,
  currentComposer,
  PERMISSION_MODES,
  type PermissionMode,
  pickableModels,
} from './webchat/composer.js'
import { createContextWindows } from './webchat/context-windows.js'
import { THINKING_LEVELS } from './agent/create-agent.js'
import { teamReportJob } from './scheduler/team-report.js'
import { heartbeatJob, readHeartbeatSettings } from './scheduler/heartbeat.js'
import { createPostgresApprovalLedger, createPostgresJobStore } from 'loopzero-agents/postgres'
import {
  databaseSecrets,
  openDatabasePool,
  readDatabaseSetting,
  RECEIPTS_TABLE,
  SCHEDULE_TABLE,
  type DatabaseDeps,
} from './database-setting.js'
import {
  loadScheduleStore,
  type RunningScheduler,
  ownerChatTarget,
  webchatInboxChannel,
  wireScheduler,
} from './scheduler/scheduler-wiring.js'
import { readAgentAutomations } from './scheduler/agent-automations.js'
import type { AgentProfile } from './routing/routing-env.js'
import { createLanPublisher } from './discovery/lan-publisher.js'
import { announceOnLan, type LanAnnouncement, stopThenClose } from './discovery/lan-announcer.js'
import { parseDiscoveryMode, type PublisherFactory } from './discovery/publisher.js'
import { NO_PROFILE, startLine, type LoopClawInstance } from './instance.js'
import { browserLine } from './tools/browser-server.js'
import {
  createSharedBrowser,
  type BrowserLauncher,
  type SharedBrowser,
} from 'loopzero-host/browser'
import type { MemoryWiring } from './memory/wiring.js'
import {
  type ChatBoundary,
  type ChatTurns,
  type ChatSessionPool,
  type ChatSessionsOptions,
  chatSessions,
  sessionsFile,
} from './sessions/chat-sessions.js'
import { Generations } from './sessions/generations.js'
import type { SessionAgent } from './sessions/session-agents.js'
import { startTranscriptSweeper } from './sessions/transcript-gc.js'
import { readSessionSettings, type SessionSettings } from './sessions/session-settings.js'
import { createLoopClawDreaming } from './memory/dreaming-wiring.js'
import { sessionModelReviewer } from './agent/run-advisor.js'
import type { Dreaming, DreamingModel } from 'loopzero-agents/dreaming'
import { withFailedStatusLog } from './channels/whatsapp-status-log.js'
import { describeError } from './control-plane/errors.js'
import {
  createWebhookRouter,
  type WebhookRoute,
  webhookAccountOf,
  webhookPlatformOf,
} from 'loopzero-host/event-bridge'
import { loopClawApiFor } from './http-api/api-routes.js'
import {
  createExecApprovalStore,
  execApprovalPlugin,
  type ExecApprovalOptions,
} from './tools/exec-approval.js'
import { controlAgentToolOptions } from './tools/tool-registry.js'
import { createLoopClawEmailTrigger } from './triggers/email-trigger.js'
import { startMcpEvents } from './triggers/mcp-events.js'
import { readMcpEventsSettings } from './triggers/mcp-events-settings.js'
import { triggerRoutes } from './triggers/trigger-route.js'
import { type EventSettings, readEventSettings } from './triggers/trigger-settings.js'
import type { AgentToolOptions } from './tools/tool-registry.js'
import { withInteractiveShell } from './tools/interactive-shell.js'
import { profileToolOptions, readToolProfile } from './tools/tool-profiles.js'
import { readChatToolPolicy } from './tools/tool-policy.js'
import { readAgentSettings } from './routing/agent-settings.js'
import {
  checkHostToolsPosture,
  hostToolsProtectedPaths,
  type ProtectedPath,
  resolveToolSettings,
} from './tools/tool-settings.js'
import type { ToolDeps, ToolSettings } from './tools/tool-settings.js'
import { toolSettingsForProject } from './tools/tool-settings.js'
import {
  openSessionFeatures,
  readSessionFeatureSettings,
  type SessionFeatures,
} from './sessions/session-features.js'
import { knowledgeFirst, withKnowledgeExplorer } from './tools/knowledge-explorer.js'
import { openKnowledgeFeeds, readKnowledgeFeedSettings } from './tools/knowledge-feeds.js'
import {
  knowledgeRecallPlugins,
  knowledgeScribe,
  knowledgeTools,
  readKnowledgeSettings,
  scribeTurns,
} from './tools/knowledge-settings.js'
import { autoReviewTools } from './tools/auto-review-tool.js'
import {
  deepResearchTools,
  openResearchJobs,
  readDeepResearchSettings,
  researchJobTools,
} from './tools/research-settings.js'
import { type ResearchJobs, SCHEDULE_INBOX_PLATFORM } from 'loopzero-agents/tools'
import type { GenerateObject } from './workflows/triage-workflow.js'
import { loadUserWorkflows } from './workflows/user-workflows.js'
import { createWorkflowTools } from './workflows/workflow-tools.js'
import { isWebchatOwner, webchatEvent } from './webchat/chat-id.js'
import { WEBCHAT_ASSETS_DIR } from './webchat/page.js'
import {
  createVoiceCallRoute,
  readVoiceCallSettings,
  voiceCallSecrets,
} from './voice/phone-call.js'
import { createWebchatRoutes, type WebchatOverview } from './webchat/routes.js'
import { webchatTurnFor } from './webchat/session-commands.js'
import { isGranted, visitorAccessOn, visitorsPath } from './webchat/visitors.js'
import {
  cloudflareVisitorsConfigured,
  openCloudflareVisitorAccess,
  startCloudflareVisitorSweeper,
} from './webchat/cloudflare-visitors.js'
import {
  configuredVoiceReplies,
  readSpeechPersonas,
  voiceSecrets,
  withVoiceReplies,
} from './voice/voice-replies.js'
import { createLiveDictation, readDictationSettings } from './voice/dictation.js'
import { createAutoReviewer, createChatPermissions, createModeNotes, readOnlyGuardPlugin } from './tools/chat-permissions.js'
import { createWebchatTalk, readTalkSettings, WEBCHAT_TALK_PATH } from './voice/talk.js'
import { readFastMode } from './agent/fast-model.js'
import { readLoopPacing } from './scheduler/loop-pacing.js'
import {
  type LoopClawSessionShare,
  openLoopClawSessionShare,
  readSessionShareSettings,
  sessionShareFirst,
} from './sessions/session-share.js'
import type { RemoteTransportFactory } from 'loopzero-remote'
import {
  remoteAccessFor,
  remoteControl,
  remoteFirst,
  remoteGuard,
  startRemoteAccess,
} from './remote/remote-access.js'

export {
  createContainer,
  type AgentComposition,
  type AgentCompositionOptions,
} from './agent-container.js'

/** The plugin folders under the plugin workspace, by name; none when the workspace is unset or holds no plugin. */
function installedPlugins(env: Readonly<Record<string, string | undefined>>): string[] {
  const workspace = env.LOOPCLAW_PLUGIN_WORKSPACE?.trim() ?? ''
  const root = join(workspace, '.loopzero', 'plugins')
  if (workspace === '' || !existsSync(root)) return []
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

/** The names of the `LOOPCLAW_*` variables that hold a value. A name tells the owner what is configured; no value leaves the process. */
function settingNames(env: Readonly<Record<string, string | undefined>>): string[] {
  return Object.keys(env)
    .filter((name) => name.startsWith('LOOPCLAW_') && (env[name]?.trim() ?? '') !== '')
    .sort()
}

/** Everything the running app is made of, for the entry and for tests. */
export interface LoopClawOptions {
  readonly env: Readonly<Record<string, string | undefined>>
  /**
   * Builds the agent of one `/control` turn (one request boundary each), with the tool options the
   * start resolved: a fresh tool list per agent (plan D3). Chat replies never use it. `identity`: the
   * template agent a scheduled automation runs as (OC-130).
   */
  readonly agentFactory: (
    toolOptions: AgentToolOptions,
    identity?: AgentProfile,
  ) => TurnAgent | Promise<TurnAgent>
  /**
   * The person-facing side of exec approval (B-549): who is asked, and an optional model reviewer.
   * With `ask` and a `LOOPCLAW_STATE_DIR`, every `shell_exec` of a `/control` agent is held to a
   * saved approval, the reviewer, then the person. Absent: the shell runs as before.
   */
  readonly execApproval?: Pick<ExecApprovalOptions, 'ask' | 'reviewer' | 'waived'>
  /** The model a chat in auto review asks about a command (#77); absent: a fresh agent on the instance model. */
  readonly autoReviewModel?: (prompt: string) => Promise<string>
  /** Where exec approval receipts go (OC-131: PostgreSQL under `LOOPCLAW_DATABASE`); absent: `<stateDir>/activity.jsonl`. */
  readonly approvalLedger?: ApprovalLedger
  /** Resumes a suspended workspace workflow run by its token (`/approve <token>`); absent: no such command. */
  readonly workflowResume?: (token: string, approved: boolean) => Promise<string | undefined>
  /**
   * The session generations, loaded from `<workspace>/.loopclaw/sessions.json`. `startLoopClaw`
   * loads them before anything starts, so a malformed file refuses the start; `composeLoopClaw`
   * loads them itself when it is called alone.
   */
  readonly generations?: Generations
  /**
   * Resolves a chat session's agent by id; default `Agent.getOrCreate`. The chat session pool calls it
   * once per agent id it opens, through `createChannelAgentFactory`, with `sessionAgentOptions`
   * (plan D5, T5.1).
   */
  readonly getOrCreate?: (id: string, options: AgentOptions) => Promise<SessionAgent>
  /** The session settings `startLoopClaw` already read; `composeLoopClaw` reads them itself when absent. */
  readonly sessionSettings?: SessionSettings
  /** Defaults to the ten real adapters; tests pass fakes. */
  readonly builders?: (
    configured: readonly ConfiguredPlatform[],
    options: AdapterBuildOptions,
  ) => PlatformBuild[]
  /** Compacts a session's transcript for `/compact`; default `Agent.compact`. Tests pass a fake. */
  readonly compact?: CompactSettings['run']
  /** The ACP sessions `/acp` manages (B-685); `startLoopClaw` builds them from the external tools file. */
  readonly acp?: AcpSessions
  readonly write: (line: string) => void
  readonly startTimeoutMs?: number
  /** Overrides the background retry of a channel whose start failed (default: 1 s doubling to 30 s, 40 tries). */
  readonly retry?: RetryPolicy
  /** Who the instance serves, parsed from this same `env`; parsed here when absent (`startLoopClaw` parses it first). */
  readonly policy?: AuthorizationPolicy
  /**
   * The pairing store of `policy.stateDir`; built here when absent. `startLoopClaw` builds it before
   * anything is written or installed, since loading it can throw.
   */
  readonly pairing?: AccountPairingStore
  /** Every value a reply must not carry (`processSecrets`); the channel credentials when absent. */
  readonly secrets?: readonly string[]
  /** Stand-ins for the stores a secret reference names (tests); the process uses the real ones. */
  readonly secretStores?: readonly SecretStore[]
  /** The triggers and approved hooks `startLoopClaw` already read; read here when absent (B-397). */
  readonly events?: EventSettings
  /** Builds one trigger run's agent, fresh per run: no tool, like a chat agent. Default: the channel factory. */
  readonly triggerAgentFactory?: () => Promise<TurnAgent>
  /** The tool settings `startLoopClaw` resolved; with `LOOPCLAW_TOOL_PROFILE` they give an owner's direct chat its tools. */
  readonly toolSettings?: ToolSettings
  /** The chat loops `/loop` runs, read per message: `undefined` until the scheduler has started. Absent: no `/loop`. */
  readonly chatLoops?: () => ChatLoops | undefined
  /** Browser pairing and the Telegram Mini App (OC-129, OC-153); `/pair` approves through it. */
  readonly browserAccess?: LoopClawBrowserAccess
  /** More tools an owner's direct chat holds: the research jobs that report back to it (OC-122). */
  readonly ownerChatTools?: ChatSessionsOptions['ownerChatTools']
  /** Wraps an owner's direct-chat agent: the knowledge extractor after each turn (OC-121). */
  readonly ownerChatAgent?: ChatSessionsOptions['ownerChatAgent']
  /** Plugins only an owner's direct chat runs: recall from the knowledge store (OC-121). */
  readonly ownerChatPlugins?: ChatSessionsOptions['ownerChatPlugins']
  /** The knowledge store's mail and Slack scribe (OC-121), run before every other hook. */
  readonly knowledgeFeed?: GatewayHook
  /** The model a dreaming run asks (OC-153); default one tool-free turn on `LOOPCLAW_MODEL`. Tests pass a scripted one. */
  readonly dreamingModel?: DreamingModel
  /** The in-process synthetic platform (`LOOPCLAW_SYNTHETIC_CHANNEL=on`, OC-161), started with the others. */
  readonly syntheticChannel?: SyntheticChannel
  /** More synthetic platforms, one per labelled account (`LOOPCLAW_SYNTHETIC_CHANNEL__<ACCOUNT>=on`, OC-81), by account. */
  readonly syntheticAccounts?: ReadonlyMap<string, SyntheticChannel>
  /** The paired workers placed agents run on (`LOOPCLAW_AGENT_WORKERS`, OC-134). */
  readonly workerHub?: ChatSessionsOptions['workerHub']
  /** `LOOPCLAW_SESSION_SHARE=on` (OC-149): the share store `/share` publishes to. */
  readonly sessionShare?: LoopClawSessionShare
  /** Web Push (OC-153): told while a chat exec waits for an owner's answer. */
  readonly attentionNotices?: AttentionNotices
}

/** What the WebChat tells the instance about a chat's permission mode (#77). */
export interface WebchatPermission {
  /** The mode the owner's composer picked for the chat. */
  readonly set: (event: MessageEvent, mode: PermissionMode) => void
  /** The chat's latest request, which an auto review shows the reviewer with the command. */
  readonly noteRequest: (event: MessageEvent, text: string) => void
}

export interface ComposedLoopClaw {
  readonly loop: ChannelLoop
  /** Stops the channels, the transcript sweeper, then disposes the session agents, once. */
  stopApp(): Promise<AppHostCloseResult>
  readonly router: (request: Request) => Promise<Response>
  /** The one request boundary of every event run: a fresh tool-less agent per run. */
  readonly withEventAgent: EventWithAgent
  /** The chat sessions' agents; `disposeAll()` at stop is the only end of their lifetime (D2). */
  readonly sessions: ChatSessionPool
  /** The chat path's request boundary over the sessions; WebChat leases one chat's agent through it. */
  readonly withChatAgent: ChatBoundary
  /** The sessions' turn control (`/stop`, `/steer`, `/think`, `/new`), shared by the channels and WebChat. */
  readonly turns: ChatTurns
  /** Move a session back to just before one of the owner's messages: the WebChat's retry and edit (#61). */
  readonly rewind: (event: MessageEvent, beforeUserTurn: number) => Promise<void>
  /** Added in #54: the shell commands of the owner's WebChat chats waiting for an answer in the browser. */
  readonly webApprovals: WebApprovals
  /** The permission mode the owner's composer picked for a chat (#56, #77), and the chat's last request. */
  readonly chatPermission: WebchatPermission
  /** The memory every surface shares; absent under incognito or `LOOPCLAW_MEMORY=off`. */
  readonly memory?: MemoryWiring | undefined
  /** The session tools, snoozes, projects and progress card; absent with all of them off. */
  readonly sessionFeatures?: SessionFeatures | undefined
  /** The latest WhatsApp pairing QR, drawn as text, for the operator console (OC-153). */
  readonly loginCodes: LoginCodes
  /** Background memory consolidation (OC-153); absent while memory is. Not started: the start does that. */
  readonly dreaming?: Dreaming | undefined
}

type EventWithAgent = AgentComposition<TurnAgent>['withAgent']

/** The one boundary every event run (trigger route, e-mail trigger, MCP event) opens: a fresh tool-less agent per run. */
function eventAgentBoundary(
  options: Pick<LoopClawOptions, 'env' | 'triggerAgentFactory'>,
): EventWithAgent {
  const factory = options.triggerAgentFactory ?? createSdkChannelAgentFactory(options.env)
  return createContainer<TurnAgent>({ factory }).withAgent
}

/** The trigger routes (B-397): each run on a fresh tool-less agent in its own request boundary, replying through a started adapter, its reply masked (B-398 FR-006). */
function composedTriggers(
  withAgent: EventWithAgent,
  events: EventSettings,
  loop: ChannelLoop,
  write: (line: string) => void,
  secrets: readonly string[],
): ReadonlyMap<string, WebhookRoute> {
  return triggerRoutes(events.triggers, {
    adapterFor: (platform, account) => accountAdapterOf(loop, platform, account),
    withAgent,
    write,
    secrets,
  })
}

/** `{ descriptor }` when there is one, for a channel entry. */
function descriptorEntry(descriptor: ChannelDescriptor | undefined): {
  descriptor?: ChannelDescriptor
} {
  return descriptor === undefined ? {} : { descriptor }
}

/** The started adapter of one account of a platform; absent account: the default one (OC-81). */
function accountAdapterOf(
  loop: ChannelLoop,
  platform: string,
  account: string | undefined,
): BasePlatformAdapter | undefined {
  return loop.startedAccounts.get(channelKey(platform, account ?? DEFAULT_ACCOUNT))?.adapter
}

/**
 * Refuse a broadcast group that names a platform, or an account of one, with no configuration: its
 * messages could never arrive. `configured` holds `channelKey`s (`telegram`, `telegram@alerts`).
 */
export function requireGroupPlatformsConfigured(
  policy: AuthorizationPolicy,
  configured: readonly string[],
): void {
  try {
    requireBroadcastChannelsConfigured(policy, configured, 'LOOPCLAW_')
  } catch (error) {
    if (error instanceof ChannelAccessError)
      throw new LoopClawConfigError(error.message, { variable: error.variable })
    throw error
  }
}

/** How long a WhatsApp pairing may wait for the QR scan. */
const PAIRING_WAIT_MS = 120_000

/**
 * Wire the app: the configured platforms, one runner each, the reply handler, and the routes.
 * Returns at once; the loop keeps starting slow platforms while the router already serves (EC-2).
 */
export function composeLoopClaw(options: LoopClawOptions): ComposedLoopClaw {
  // First: a bad authorization value stops the start before any adapter is built.
  const policy = options.policy ?? parseAuthorizationPolicy(options.env)
  // Read before the sessions open, so a bad LOOPCLAW_TOOL_DENY or sender profile refuses the start (OC-79).
  const toolPolicy = readChatToolPolicy(
    options.env,
    (platform, sender) => isPolicyOwner(policy, platform, sender),
    readAgentSettings(options.env),
  )
  // The chat's exec gate (B-572), built on first use so the chat asker exists by the time a session agent opens.
  let chatGate: Plugin[] | undefined
  // Opened once the chat sessions exist; the sessions read it when an agent opens.
  let sessionFeatures: SessionFeatures | undefined
  const chat = chatSessions({
    ...options,
    sessionTools: (key, event) => sessionFeatures?.chatTools(key, event) ?? [],
    contextFor: (key) => sessionFeatures?.contextFor(key),
    toolsFor: (event, agent) => {
      if (options.toolSettings === undefined) return undefined
      // Only an owner's direct chat: a group session is shared with senders who may not steer a shell.
      if (event.channel.type !== 'dm' || !isPolicyOwner(policy, event.platform, event.sender.id))
        return undefined
      // OC-79: the sender's profile, else the answering agent's, else the instance's; less the denied tools and what a claw's manifest leaves out.
      const profile = toolPolicy.profileFor(event.platform, event.sender.id, agent)
      if (profile === undefined) return undefined
      const key = chat.keyOf(event)
      // A session moved into a project (`LOOPCLAW_PROJECTS`) has its tools rooted in its checkout.
      const project = sessionFeatures?.projectDirectory(key)
      const chosen = profileToolOptions(
        profile,
        project === undefined
          ? options.toolSettings
          : toolSettingsForProject(options.toolSettings, options.env, project),
        () => execChat.elevated(key),
        policy.stateDir !== undefined,
        toolPolicy.denyFor(agent),
      )
      // With no exec gate (no state directory) the read-only refusal rides with the tools (#77).
      return policy.stateDir !== undefined
        ? chosen
        : { ...chosen, plugins: [...(chosen.plugins ?? []), readOnlyGuardPlugin(permissions.modeOf)] }
    },
    plugins: () => {
      if (chatGate === undefined) {
        const gate = execApprovalFor(
          { ...options.execApproval, ...execChat.options, reviewFor },
          policy.stateDir,
          options.env,
          options.approvalLedger,
        )
        // The read-only refusal first, so a read-only chat never puts a command to the owner (#77).
        chatGate =
          gate === undefined ? [] : [readOnlyGuardPlugin(permissions.modeOf), execApprovalPlugin(gate)]
      }
      return chatGate
    },
  })
  const platforms = resolvePlatforms(options.env)
  const { configured, skipped } = platforms
  const secrets = [
    ...(options.secrets ?? platforms.secrets),
    ...voiceSecrets(options.env),
    ...voiceCallSecrets(options.env),
  ]
  // What the routes and the router write can carry a configured value (a verifier's message, an
  // SDK error): masked here as the loop masks its own lines, whatever stream the caller writes to.
  const maskedWrite = (line: string): void =>
    options.write(redactSecrets(maskSecrets(line, secrets)))
  // OC-153: dreaming over the owner's turns and memory, while memory is on.
  const dreaming =
    chat.memory === undefined
      ? undefined
      : createLoopClawDreaming({
          env: options.env,
          memory: chat.memory,
          cwd:
            options.sessionSettings?.workspace ??
            readSessionSettings(options.env, statSync).workspace,
          model: options.dreamingModel ?? sessionModelReviewer(options.env),
          redact: (text) => redactSecrets(maskSecrets(text, secrets)),
          write: maskedWrite,
        })
  // The store exists only with a state directory; the hook runs without one under the other policies.
  const pairing = options.pairing ?? pairingStoreFor(policy)
  const usage = createUsageHook({ keyOf: chat.keyOf })
  const model = options.env.LOOPCLAW_MODEL
  const fastMode = readFastMode(options.env)
  const fastModels = fastMode === undefined ? undefined : createSessionModelSwitch(fastMode)
  // `/allowlist add`: kept beside the pairings, so it needs the state directory pairing needs.
  const runtimeAllowed =
    policy.stateDir === undefined
      ? undefined
      : openRuntimeAllowlist(join(policy.stateDir, 'allowlist.json'))
  // `/allowlist --resolve` (OC-105): the names senders wrote with since the start, where the platform has no lookup.
  const senderNames = createSenderNames()
  // `/tts` (OC-105): kept beside the allowlist with a state directory, in memory without one.
  const spokenReplies = openSpokenReplies(
    policy.stateDir === undefined ? {} : { file: join(policy.stateDir, 'tts.json') },
  )
  const speechPersonas = readSpeechPersonas(options.env)
  // Read for every configured platform now, so a mistyped LOOPCLAW_TYPING_<PLATFORM> stops the start.
  const typingOff = new Set(
    configured
      .map(({ platform }) => platform)
      .filter((platform) => !typingEnabled(options.env, platform)),
  )
  const advisor = readAdvisorSettings(options.env, maskedWrite)
  // The owner's WebChat chats have no channel chat to ask in: their commands wait for the browser (#54).
  const webApprovals = createWebApprovals()
  const execChat = createChatExecApproval({
    env: options.env,
    askElsewhere: (key, command) =>
      key.startsWith(WEBCHAT_OWNER_KEY_PREFIX) ? webApprovals.ask(key, command) : undefined,
    ...(options.attentionNotices === undefined ? {} : { notices: options.attentionNotices }),
    keyOf: chat.keyOf,
    isOwner: (event) => isPolicyOwner(policy, event.platform, event.sender.id),
    send: async (event, text) => {
      // The account that received the message answers it (OC-81).
      const adapter = loop.startedAccounts.get(
        channelKey(event.platform, accountOf(event)),
      )?.adapter
      if (adapter === undefined) throw new Error('the platform is not started')
      await adapter.sendMessage({ channel: event.channel, text })
    },
  })
  // The composer's permission modes (#77). An auto review sees the chat's last request.
  const permissions = createChatPermissions(execChat)
  const lastRequests = new Map<string, string>()
  const autoReview = createAutoReviewer(options.autoReviewModel ?? freshModelAnswer(options.env))
  const reviewFor: ExecApprovalOptions['reviewFor'] = (call) => {
    if (permissions.modeOf(call?.agentId) !== 'auto-review') return undefined
    const key = sessionKeyOfAgent(call?.agentId)
    return (command) => autoReview(command, (key === undefined ? undefined : lastRequests.get(key)) ?? '')
  }
  // The session tools, snoozes, projects and progress card (`LOOPCLAW_SESSION_TOOLS`, `LOOPCLAW_PROGRESS_CARD`).
  const featureSettings = readSessionFeatureSettings(options.env)
  let replyHandler: GatewayHandler | undefined
  sessionFeatures =
    featureSettings.tools || featureSettings.progressCard
      ? openSessionFeatures({
          settings: featureSettings,
          workspace: chat.workspace,
          sessions: {
            keyOf: chat.keyOf,
            reset: (event) => chat.sessions.reset(event),
            sessionIdOf: chat.sessionIdOf,
            rebuildKey: chat.rebuildKey,
            isOwner: chat.isOwner,
          },
          adapterFor: (platform, account) => accountAdapterOf(loop, platform, account),
          handler: () => replyHandler!,
          secrets,
          incognito: isIncognito(options.env),
          write: maskedWrite,
        })
      : undefined
  // The chat handler, with `/snooze`, `/project` and snooze cancelling ahead of it; kept so a created session's first message is answered by it.
  const sessionAware = (inner: GatewayHandler): GatewayHandler =>
    (replyHandler = sessionFeatures?.wrap(inner) ?? inner)
  const withEventAgent = eventAgentBoundary(options)
  const events =
    options.events ??
    readEventSettings(
      options.env,
      configured.map((entry) => channelKey(entry.platform, entry.account) as PlatformName),
    )
  for (const line of describeUnservedChannels({
    skipped,
    configured: configured.filter(
      (entry) => entry.platform !== 'email' || events.emailTrigger === undefined,
    ),
    dmPolicy: policy.dmPolicy,
    trust: loopClawSenderTrust,
    prefix: 'LOOPCLAW_',
  }))
    options.write(line)
  const emailTrigger =
    events.emailTrigger === undefined
      ? undefined
      : createLoopClawEmailTrigger({
          settings: events.emailTrigger,
          adapterFor: (platform) => loop.started.get(platform)?.adapter,
          withAgent: withEventAgent,
          write: maskedWrite,
          secrets,
        })
  // Each adapter is paired with its gateway descriptor, by account: the webhook handler routes by it.
  const descriptors = new Map<string, ChannelDescriptor>(
    configured.map((entry) => [
      channelKey(entry.platform, entry.account ?? DEFAULT_ACCOUNT),
      entry.platform === 'whatsapp'
        ? withFailedStatusLog(descriptorFor(entry.platform, entry.settings), maskedWrite)
        : descriptorFor(entry.platform, entry.settings),
    ]),
  )
  const hookParts = channelHookParts({
    policy,
    ...(emailTrigger === undefined ? {} : { emailTrigger: emailTrigger.hook }),
    ...(options.knowledgeFeed === undefined ? {} : { knowledgeFeed: options.knowledgeFeed }),
    ...(pairing === undefined ? {} : { pairing }),
    write: maskedWrite,
    execApproval: execChat,
    ...(runtimeAllowed === undefined ? {} : { runtimeAllowed }),
    senderNames: senderNamesHook(senderNames),
    ...(options.browserAccess?.pairing === undefined
      ? {}
      : { browserPairing: options.browserAccess.pairing }),
    ...(options.browserAccess?.miniApp === undefined
      ? {}
      : { controlUi: options.browserAccess.miniApp }),
    ...(options.workflowResume === undefined ? {} : { workflowResume: options.workflowResume }),
    ...(options.acp === undefined ? {} : { acp: options.acp }),
    ...(model === undefined ? {} : { usage: usage.hook, model }),
  })
  const { generations, sessionSettings } = options
  const sweeper =
    generations === undefined || sessionSettings === undefined
      ? undefined
      : (heldIds: () => readonly string[]) =>
          startTranscriptSweeper({
            workspace: sessionSettings.workspace,
            generations,
            heldIds,
            retentionDays: sessionSettings.transcriptRetentionDays,
            write: options.write,
          })
  const loginCodes = createLoginCodes()
  const writeQr = qrWriter(options.write)
  const assistant = createChannelAssistant({
    channels: (options.builders ?? adapterBuilders)(configured, {
      onQr: (qr) => {
        writeQr(qr)
        loginCodes.record(qr)
      },
      connectTimeoutMs: PAIRING_WAIT_MS,
      ...(policy.stateDir === undefined ? {} : { stateDir: policy.stateDir }),
    })
      .map(({ platform, account, build }) => ({
        platform,
        ...(account === undefined ? {} : { account }),
        build: (typingOff as ReadonlySet<string>).has(platform)
          ? () => withoutTyping(build())
          : build,
        // A labelled account of a webhook platform is served at `/webhooks/<platform>/<account>` (OC-81).
        ...descriptorEntry(descriptors.get(channelKey(platform, account ?? DEFAULT_ACCOUNT))),
      }))
      .concat(
        options.syntheticChannel === undefined
          ? []
          : [
              {
                platform: 'synthetic',
                build: () => options.syntheticChannel!.adapter,
                descriptor: options.syntheticChannel.descriptor,
              },
            ],
        [...(options.syntheticAccounts ?? new Map<string, SyntheticChannel>())].map(
          ([account, channel]) => ({
            platform: 'synthetic',
            account,
            build: () => channel.adapter,
          }),
        ),
      ),
    // The sessions are the app's own (memory recording, incognito cleanup): the assistant disposes them last.
    sessions: { pool: chat.sessions },
    handler: sessionAware(
      withVoiceReplies(
        createReplyHandler({
          withAgent: chat.withAgent,
          // A full reset also clears the session's progress card, as OpenClaw's `/reset` does.
          reset: async (event) => {
            await chat.sessions.reset(event)
            await sessionFeatures?.cards.clear(chat.keyOf(event))
          },
          ...(sessionFeatures === undefined ? {} : { progressCard: sessionFeatures.turnProgress }),
          turns: chat.turns,
          learn: chat.teaches,
          images: chat.images,
          reasoning: createReasoningSwitch(),
          conversationCommands: {
            conversation: {
              read: chat.conversation,
              fork: chat.fork,
              askAside: chat.askAside,
              workspace: chat.workspace,
              context: chat.contextOf,
              sessionOf: (event) => {
                const sessionKey = chat.keyOf(event)
                const running =
                  fastModels?.isOn(sessionKey) === true ? (fastModels.model ?? model) : model
                return {
                  sessionId: chat.sessionIdOf(event),
                  sessionKey,
                  ...(running === undefined ? {} : { model: running }),
                }
              },
            },
            ...(options.chatLoops === undefined ? {} : { loops: options.chatLoops }),
            allowlist: {
              fixed: [...policy.allowed],
              runtime: runtimeAllowed,
              channels: allowlistPlatforms(),
              entryKey: (platform, senderId) => allowlistEntryOf(`${platform}:${senderId}`),
              accountsOf: (platform) =>
                configured
                  .filter((entry) => entry.platform === platform)
                  .map((entry) => entry.account ?? DEFAULT_ACCOUNT),
              names: senderNames,
              // `--resolve` asks the platform where the started account's adapter has a user lookup (OC-105).
              lookupOf: (platform, account) =>
                platformUserLookupOf(platform, accountAdapterOf(loop, platform, account)),
              ...(pairing === undefined ? {} : { pairing }),
              settings: { dmPolicy: policy.dmPolicy, groupActivation: policy.groupActivation },
            },
            fast: {
              models: fastModels,
              primary: model ?? '',
              keyOf: chat.keyOf,
            },
            isOwner: chat.isOwner,
          },
          ...(options.sessionShare === undefined
            ? {}
            : {
                sessionShare: {
                  share: options.sessionShare,
                  read: chat.conversation,
                  keyOf: chat.keyOf,
                  isOwner: chat.isOwner,
                },
              }),
          inspect: {
            isOwner: chat.isOwner,
            skills: chat.skills,
            plugins: () => installedPlugins(options.env),
            mcpServers: () => Object.keys(resolveExternalTools(options.env).mcpServers).sort(),
            settings: () => settingNames(options.env),
          },
          ...(dreaming === undefined ? {} : { dreaming }),
          secrets,
          display: readLoopClawDisplayConfig(options.env),
          incognito: isIncognito(options.env),
          ...(model === undefined
            ? {}
            : { usage: { modeFor: usage.modeFor, model, write: maskedWrite } }),
          // `loop` is read per message, after it exists: a member whose platform has not started is
          // reported as not delivered.
          broadcast: {
            groups: policy.broadcastGroups,
            adapterFor: (platform, account) => accountAdapterOf(loop, platform, account),
            write: maskedWrite,
          },
          goal: events.goal,
          compact: readCompactSettings(options.env, maskedWrite, options.compact),
          ...(advisor === undefined ? {} : { advisor }),
          ack: {
            emoji: (platform) => readAckReaction(options.env, platform),
            adapters: () => [...loop.startedAccounts.values()].map((entry) => entry.adapter),
          },
        }),
        configuredVoiceReplies(options.env),
        {
          replies: spokenReplies,
          isOwner: chat.isOwner,
          conversation: (event) => chat.conversation(event, { waitForWrites: true }),
          secrets,
          personas: speechPersonas,
          // A spoken answer over the `/tts limit` is summarized aside, never in the conversation.
          summarize: chat.askAside,
        },
      ),
    ),
    preHooks: hookParts.pre,
    accessHook: hookParts.access,
    hooks: hookParts.app,
    help: hookParts.help,
    secrets,
    write: options.write,
    retry: options.retry ?? { initialDelayMs: 1000, maxDelayMs: 30_000, maxAttempts: 40 },
    // A first Baileys start waits for a QR scan, which the 30 s default would cut short.
    ...(options.startTimeoutMs !== undefined
      ? { startTimeoutMs: options.startTimeoutMs }
      : configured.some((entry) => entry.platform === 'whatsapp' && isBaileys(entry.settings))
        ? { startTimeoutMs: PAIRING_WAIT_MS }
        : {}),
    platformFor: webhookPlatformOf,
    accountFor: webhookAccountOf,
    // Returns at once: the platforms keep connecting while the router already serves (EC-2).
    background: true,
    ...(sweeper === undefined ? {} : { transcripts: { start: sweeper } }),
  })
  const loop: ChannelLoop = {
    get started() {
      return assistant.started
    },
    get startedAccounts() {
      return assistant.startedAccounts
    },
    get failed() {
      return assistant.failed
    },
    ready: assistant.ready,
    stopAll: () => assistant.stopChannels(),
  }
  void assistant
    .start()
    .catch((error: unknown) => maskedWrite(`start failed: ${describeError(error)}`))
  // Snoozes are armed once the platforms have started, so a reminder due at start finds its chat.
  const armSnoozes = (): void => sessionFeatures?.start()
  void loop.ready.then(armSnoozes, armSnoozes)
  const voiceCall = readVoiceCallSettings(options.env)
  const router = createWebhookRouter({
    channels: assistant.router,
    ...(voiceCall === undefined
      ? {}
      : {
          named: new Map([
            [
              'voice',
              {
                methods: ['POST'],
                handle: createVoiceCallRoute({
                  settings: voiceCall,
                  withChatAgent: chat.withAgent,
                  write: maskedWrite,
                  secrets,
                }),
              },
            ],
          ]),
        }),
    write: maskedWrite,
    triggers: composedTriggers(withEventAgent, events, loop, maskedWrite, secrets),
  })
  return {
    loop,
    router,
    stopApp: () => {
      sessionFeatures?.stop()
      return assistant.close()
    },
    withEventAgent,
    sessions: chat.sessions,
    withChatAgent: chat.withAgent,
    turns: chat.turns,
    rewind: chat.rewind,
    webApprovals,
    chatPermission: {
      set: (event, mode) => permissions.set(chat.keyOf(event), mode),
      noteRequest: (event, text) => lastRequests.set(chat.keyOf(event), text),
    },
    memory: chat.memory,
    sessionFeatures,
    loginCodes,
    dreaming,
  }
}

export interface StartOptions extends Omit<LoopClawOptions, 'write'> {
  readonly signals: SignalSource
  /** `LOOPCLAW_DATABASE=postgres://...`: the pool and storage manager the job store uses (tests inject fakes). */
  readonly database?: DatabaseDeps
  readonly exit: (code: number) => void
  /** The streams the output mask wraps; `process.stdout` and `process.stderr` by default. */
  readonly streams?: readonly MaskableStream[]
  /** Receives operational lines after the same secret masking as local output. */
  readonly telemetryLog?: (line: string) => void
  /** Where the listening lines go. Default: the first of `streams`. */
  readonly stdout?: (line: string) => void
  /** Where every other line goes. Default: the last of `streams`. */
  readonly stderr?: (line: string) => void
  /** How the listener starts. Default `listenControlPlane`; tests wrap it to count or hold calls. */
  readonly listen?: typeof listenControlPlane
  /** The remote-access tunnel (OC-127). Default: iroh over `LOOPCLAW_REMOTE_RELAY`; tests pass an in-process network. */
  readonly remoteTransport?: RemoteTransportFactory
  /** The fetch the Telegram Mini App menu button is set with. Default: the global one; tests pass a fake. */
  readonly telegramFetch?: typeof fetch
  /** The fetch Web Push reaches the push services with (OC-153). Default: the global one; tests route it to a local service. */
  readonly webPushFetch?: typeof fetch
  /** Builds the LAN publisher. Default `createBonjourPublisher`; tests pass a fake (plan D2). */
  readonly createPublisher?: PublisherFactory
  /** The `docker` the browser observer runs (`LOOPCLAW_BROWSER_OBSERVER`). Default: the real one; tests pass a fake. */
  readonly browserObserverRunner?: DockerRunner
  /**
   * The workspace: where the tool root `files/` is made and whose `.loopzero` and `.loopclaw` the
   * path veto guards. Default the instance's workspace, else `process.cwd()`, where the agents work.
   * Outside tests it must be the directory the agent factory gives the SDK (`local.cwd` in the
   * entry), or the veto would guard a `.loopzero` the SDK does not use; the entry passes none.
   */
  readonly cwd?: string
  /** What the tool tests inject (bubblewrap detection, fetch); the process passes nothing. */
  readonly toolDeps?: ToolDeps
  /** Which instance this process is (B-514); the process entry resolved and applied it. Default: no profile. */
  readonly instance?: LoopClawInstance
  /** The migration import's line (FR-010, D1), computed by the entry and written after the instance line. */
  readonly importedLine?: string
  /** Every `/control` agent's workers, which an import must not reach (FR-009); WebChat's go through `createChatAgent`. Default: `agentFactory`. */
  readonly importFreeAgentFactory?: StartOptions['agentFactory']
  /** The processes an import starts outside the sandbox (`importedMcpPaths`), protected with host tools on. */
  readonly importedPaths?: readonly ProtectedPath[]
  /** The import's env and header values (`importedMcpSecrets`), hidden by the output mask with the others. */
  readonly importedSecrets?: readonly string[]
  /** Builds the tool-less agent of one `digest` call (B-387, D3). Absent: no workflow tool. */
  readonly draftAgentFactory?: () => Promise<SDKAgent>
  /** The JSON-only model call of the `triage` workflow (B-679): shell withheld, memory off. Absent: no `triage` tools. */
  readonly generateObject?: GenerateObject
  /** The SDK's live agent cache, turned off at start (D2). Default `Agent.registry`. */
  readonly agentRegistry?: {
    configure(options: { readonly maxAgents: number; readonly idleTimeoutMs: number }): void
  }
  /** Where the WebChat bundle is read from. Default `WEBCHAT_ASSETS_DIR`, where `build:web` writes it. */
  readonly webchatAssetsDir?: string | URL
  /** Creates a chat-completion API turn's agent from the chat options `webchatAgentFactory` pins. Default: the SDK's, as `/control`'s. */
  readonly createChatAgent?: CreateAgent
}

/** The running process: the channel loop, its webhook router, and the one listener serving both. */
export interface RunningLoopClaw extends ComposedLoopClaw, ControlPlaneHandle {
  /** The `_loopclaw._tcp` service, or nothing on a loopback bind or with `LOOPCLAW_MDNS=off`. */
  readonly announcement: LanAnnouncement
  /** The instance the start line named: its label is the authoritative one (`process.title` may be truncated). */
  readonly instance: LoopClawInstance
}

const NOTHING_TO_WITHDRAW: LanAnnouncement = { stop: () => Promise.resolve() }

function lineWriter(stream: MaskableStream | undefined): (line: string) => void {
  return (line) => void stream?.write(`${line}\n`)
}

const SHELL_READ_LINE =
  'tools: host tools are on; the shell can read every file the process user can read'

/** The tool settings, every refusal included, before anything opens (FR-008). */
function startToolSettings(options: StartOptions, policy: AuthorizationPolicy): ToolSettings {
  // A profiled instance's agents work in its workspace (B-514), so their tool root is made there.
  const cwd = options.cwd ?? options.instance?.workspace ?? process.cwd()
  const tools = resolveToolSettings(options.env, cwd, options.toolDeps)
  checkHostToolsPosture(
    tools,
    hostToolsProtectedPaths(options.env, policy.stateDir, tools, options.importedPaths ?? []),
    options.toolDeps,
  )
  return tools
}

/**
 * The exec gate's options: needs a state directory to keep saved approvals in. Without an asker (the
 * `/control` agents have no chat to ask in) a command no saved approval or reviewer allowed is refused.
 */
function execApprovalFor(
  given: (LoopClawOptions['execApproval'] & Pick<ExecApprovalOptions, 'reviewFor'>) | undefined,
  stateDir: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  ledger: ApprovalLedger | undefined,
): ExecApprovalOptions | undefined {
  if (stateDir === undefined) return undefined
  const reviewer = given?.reviewer ?? execReviewerFor(env)
  return {
    ...given,
    ...(reviewer === undefined ? {} : { reviewer }),
    store: createExecApprovalStore(stateDir),
    ledger: ledger ?? createJsonlLedger(stateDir),
  }
}

/**
 * `LOOPCLAW_EXEC_REVIEWER=on` (OC-78): a model looks at a command no saved approval covers before
 * the person is asked. It runs on a fresh agent with no tool and no history, and only a plain
 * `allow` or `deny` decides; anything else goes to the person as before. Off by default.
 */
export function execReviewerFor(
  env: Readonly<Record<string, string | undefined>>,
): ExecApprovalOptions['reviewer'] {
  const value = env.LOOPCLAW_EXEC_REVIEWER?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return undefined
  if (value !== 'on') {
    throw new LoopClawConfigError('LOOPCLAW_EXEC_REVIEWER must be "on" or "off"', {
      variable: 'LOOPCLAW_EXEC_REVIEWER',
    })
  }
  return createModelCommandReviewer(async (prompt) => {
    const agent = await createSdkChannelAgentFactory(env)()
    try {
      const outcome = await (await agent.send(prompt)).wait()
      if (outcome.status !== 'finished') throw new Error(`the review ended ${outcome.status}`)
      return String(outcome.result ?? '')
    } finally {
      await (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
    }
  })
}

/** Sends `prompt` to a fresh agent with no tool and no history, and returns its final answer. */
function freshModelAnswer(
  env: Readonly<Record<string, string | undefined>>,
): (prompt: string, signal?: AbortSignal) => Promise<string> {
  return async (prompt, signal) => {
    const agent = await createSdkChannelAgentFactory(env)()
    try {
      // The signal stops the model work itself, not only the local run (see `TurnAgent.send`).
      const outcome = await (
        await agent.send(prompt, signal === undefined ? {} : { signal })
      ).wait()
      if (outcome.status !== 'finished') throw new Error(`the review ended ${outcome.status}`)
      return String(outcome.result ?? '')
    } finally {
      await (agent as Partial<AsyncDisposable>)[Symbol.asyncDispose]?.()
    }
  }
}

/**
 * The store of `policy.stateDir`, kept per bot account as OpenClaw keeps its pairings (OC-105), or
 * none without one. It reads the gateway store's `pairing.json` as pairings of every account.
 * Throws on a state file it cannot read.
 */
export function pairingStoreFor(policy: AuthorizationPolicy): AccountPairingStore | undefined {
  if (policy.stateDir === undefined) return undefined
  const path = join(policy.stateDir, 'pairing.json')
  try {
    // Created at start, so a missing directory is not discovered at the first approval.
    mkdirSync(policy.stateDir, { recursive: true, mode: 0o700 })
    return openAccountPairingStore({ dir: policy.stateDir })
  } catch (error) {
    throw new LoopClawConfigError(
      `${path} cannot be used as the pairing file: ${describeError(error)}; fix or remove it`,
      { variable: 'LOOPCLAW_STATE_DIR' },
    )
  }
}

/**
 * With the browser on, makes the instance's one Chromium, on a persistent profile in the workspace
 * state directory, without starting it: it starts with the first `/control` session, so an instance
 * that never uses the browser never launches one. Every session's browser server attaches to it, so
 * a login outlives a turn and sessions do not fight over the profile.
 */
function withSharedBrowser(
  settings: ToolSettings,
  launch: BrowserLauncher | undefined,
  adopt: (browser: SharedBrowser) => void,
): ToolSettings {
  if (settings.browser === undefined) return settings
  adopt(createSharedBrowser(join(settings.workspace, '.loopclaw', 'browser-profile'), launch))
  const was = browserLine(settings.browser)
  const line = browserLine({ ...settings.browser, cdpEndpoint: 'shared' })
  if (!settings.offLines.includes(was))
    throw new Error('loopclaw: the browser start line is missing from the start lines')
  return { ...settings, offLines: settings.offLines.map((l) => (l === was ? line : l)) }
}

/** The tools of one `/control` session: the browser server attached to the shared browser, started on first use. */
async function withBrowserStarted(
  settings: ToolSettings,
  browser: SharedBrowser | undefined,
): Promise<ToolSettings> {
  if (settings.browser === undefined || browser === undefined) return settings
  const { endpoint, headers } = await browser.connect()
  return {
    ...settings,
    browser: {
      ...settings.browser,
      cdpEndpoint: endpoint,
      ...(headers === undefined ? {} : { cdpHeaders: headers }),
    },
  }
}

/** What the start says about the tools: what is off and why, the shell's reach, the external tools by name. */
function writeToolLines(tools: ToolSettings, write: (line: string) => void): void {
  for (const line of tools.offLines) write(line)
  if (tools.hostTools) write(SHELL_READ_LINE)
  if (tools.external.startLine !== undefined) write(tools.external.startLine)
}

/** Write the instance's start line, the first line of the start, then any import line, and return the instance. */
function announceInstance(
  given: LoopClawInstance | undefined,
  stderr: (line: string) => void,
  imported?: string,
): LoopClawInstance {
  const instance = given ?? NO_PROFILE
  for (const line of [startLine(instance), ...(imported === undefined ? [] : [imported])])
    stderr(line)
  return instance
}

/** The `/control` agents' workflow tools: one request boundary per call over the draft factory. */
function workflowTools(
  factory: StartOptions['draftAgentFactory'],
  generateObject: GenerateObject | undefined,
  write: (line: string) => void,
): CustomTool[] {
  return createWorkflowTools({
    write,
    ...(generateObject === undefined ? {} : { generateObject }),
    ...(factory === undefined ? {} : { withDraftAgent: createContainer({ factory }).withAgent }),
  })
}

/**
 * The WebChat routes, or `undefined` while `LOOPCLAW_WEBCHAT_TOKEN` is unset. WebChat is a chat
 * surface, so its agents are built through the chat path's factory, as every chat agent. A tab
 * holding the WebChat token chats as a group with no tool (B-382); a browser holding an owner's
 * session chats as the owner's direct chat, with the owner's tools and its shell commands answered
 * in the browser (getloopscale/loopzero#52, #54).
 */
function startWebchat(
  options: StartOptions,
  settings: ControlPlaneSettings,
  secrets: readonly string[],
  write: (line: string) => void,
  withChatAgent: ChatBoundary,
  turns: ChatTurns,
  reset: (event: MessageEvent) => Promise<void>,
  rewind: (event: MessageEvent, beforeUserTurn: number) => Promise<void>,
  trustedProxy = false,
  overview?: () => WebchatOverview | Promise<WebchatOverview>,
  browserAccess?: LoopClawBrowserAccess,
  webApprovals?: WebApprovals,
  scheduledAnswers?: (chatId: string) => readonly ScheduledAnswer[],
  permission?: WebchatPermission,
): HttpHandler | undefined {
  const token = settings.webchatToken
  const talkSettings = readTalkSettings(options.env)
  if (token === undefined) {
    if (talkSettings !== undefined) {
      throw new LoopClawConfigError(
        'LOOPCLAW_TALK=on needs the WebChat: set LOOPCLAW_WEBCHAT_TOKEN',
        {
          variable: 'LOOPCLAW_TALK',
        },
      )
    }
    return undefined
  }
  const assetsDir = options.webchatAssetsDir ?? WEBCHAT_ASSETS_DIR
  // The agent hears about a change of the chat's permission mode with the message sent in it.
  const modeNoteFor = createModeNotes()
  // One session agent per chat id: the chat's turns lease the same agent, so a follow-up sees the earlier messages.
  const runnerFor = (chatId: string): TurnRunner => {
    const event = webchatEvent(chatId)
    const withAgent: WithAgent = (work) =>
      withChatAgent(event, async (lease) => {
        try {
          return await work(lease.agent)
        } finally {
          lease.release()
        }
      })
    // The composer's files go in the message, and a picked model is sent with the SDK's per-send
    // `model` and named in the usage line (#56).
    return (message, emit, signal) => {
      const composer = currentComposer()
      // Read only from an owner's browser (`readComposer`); the mode holds until another is picked.
      if (composer.permission !== undefined) permission?.set(event, composer.permission)
      permission?.noteRequest(event, message)
      const modeNote = permission === undefined ? undefined : modeNoteFor(chatId, composer.permission)
      const model = composer.model ?? settings.model
      return runLoopClawTurn({
        withAgent: withAgent as TurnOptions['withAgent'],
        message: composedMessage(modeNote === undefined ? message : `${message}\n\n${modeNote}`, composer),
        runId: randomUUID(),
        emit,
        secrets,
        ...(model === undefined ? {} : { model }),
        ...(composer.model === undefined ? {} : { sendOptions: { model: composer.model } }),
        ...(signal === undefined ? {} : { signal }),
      })
    }
  }
  // `/status`, `/model`, `/think`, `/compact`, `/stop`, `/steer`, `/new` and `/help` are answered here, without a model turn (OC-105).
  const turnFor = webchatTurnFor({
    model: settings.model,
    runnerFor,
    withChatAgent,
    turns,
    reset,
    compact: readCompactSettings(options.env, write, options.compact),
  })
  const grants = visitorAccessOn(options.env) ? visitorsPath(options.env) : undefined
  // Dictation into the composer (#76): on wherever a key reaches the speech endpoint.
  const dictation = createLiveDictation(options.env)
  return createWebchatRoutes({
    token,
    turnFor,
    dictate: dictation.dictate,
    rewind: (chatId, beforeUserTurn) => rewind(webchatEvent(chatId), beforeUserTurn),
    assetsDir,
    write,
    trustedProxy,
    ...(overview === undefined ? {} : { overview }),
    models: () => pickableModels(options.env),
    ...(grants === undefined
      ? {}
      : { visitorAllowed: (identity: string) => isGranted(grants, identity) }),
    ...(browserAccess === undefined ? {} : { access: browserAccess.access }),
    ...(webApprovals === undefined
      ? {}
      : { approvals: { queue: webApprovals, controlToken: settings.controlToken } }),
    ...(scheduledAnswers === undefined ? {} : { scheduled: scheduledAnswers }),
    // Talk mode (OC-100, OC-101): voice turns go through the same per-chat turn runner as typed ones.
    ...(talkSettings === undefined
      ? {}
      : {
          talk: {
            routes: createWebchatTalk(talkSettings, turnFor, write),
            path: WEBCHAT_TALK_PATH,
          },
        }),
  })
}

/**
 * Start LoopClaw in the order the settings, the mask and the shutdown need: read and check every
 * setting, the tool settings included (a bad one throws before any socket opens, adapter exists,
 * tool root changes beyond its creation, or agent is built), mask the
 * output before any adapter writes, install shutdown before the loop starts, compose, then listen.
 * One listener serves `/health`, the `/webhooks/<platform>` routes and, with a control token, the
 * `/control` socket, on the bound address (`LOOPCLAW_HOST`, loopback by default). The listening
 * line is read from the socket. Once it is, the instance is announced on the LAN (`LOOPCLAW_MDNS`),
 * and the shutdown withdraws that announcement before it closes the listener.
 */
export async function startLoopClaw(given: StartOptions): Promise<RunningLoopClaw> {
  const shared: { browser?: SharedBrowser } = {}
  try {
    return await startComposed(given, shared)
  } catch (error) {
    // Whatever failed after the browser launched, the entry exits 1: the browser must not outlive it.
    await shared.browser?.close()
    throw error
  }
}

async function startComposed(
  given: StartOptions,
  shared: { browser?: SharedBrowser },
): Promise<RunningLoopClaw> {
  // Secret references are resolved once, first, so every reader and the masks see the values (B-711).
  // No await when nothing is a reference: the start stays as synchronous as it was up to its first real await.
  const stores = given.secretStores ?? builtinSecretStores
  const hasRefs = Object.values(given.env).some(
    (value) => value !== undefined && stores.some((store) => store.matches(value.trim())),
  )
  const resolved = hasRefs
    ? await resolveSecretRefs(given.env, stores)
    : { env: given.env, values: [] as string[] }
  const options: StartOptions =
    resolved.values.length === 0
      ? given
      : {
          ...given,
          env: resolved.env,
          importedSecrets: [...(given.importedSecrets ?? []), ...resolved.values],
        }
  const settings = readControlPlaneSettings(options.env)
  const trustedProxy = readTrustedProxy(options.env)
  const discovery = parseDiscoveryMode(options.env)
  // Read before the mask and the shutdown are installed, so a missing owner leaves nothing behind.
  const policy = parseAuthorizationPolicy(options.env)
  const workerHub = workerHubFor(options.env, settings.controlToken, policy.stateDir, (line) =>
    stderr(line),
  )
  let tools = startToolSettings(options, policy)
  readToolProfile(options.env)
  // Opened now, so an extension-switches file LoopClaw cannot read refuses the start rather than a later turn (OC-153).
  extensionSwitchesOf(options.env)
  // Read before anything is installed, so a bad value refuses the start cleanly.
  const loopPacing = readLoopPacing(options.env)
  const resolvedPlatforms = resolvePlatforms(options.env).configured
  const platforms = resolvedPlatforms.map((entry) => entry.platform)
  // Every configured account by `channelKey` (`telegram`, `telegram@alerts`): a reply target may name one (OC-81).
  const accountKeys = resolvedPlatforms.map(
    (entry) => channelKey(entry.platform, entry.account) as PlatformName,
  )
  requireGroupPlatformsConfigured(policy, accountKeys)
  const events = readEventSettings(options.env, accountKeys)
  const mcpEventsSettings = readMcpEventsSettings(
    options.env,
    accountKeys,
    tools.external.mcpServers,
  )
  const sessionSettings = readSessionSettings(options.env, statSync)
  const generations = Generations.load(sessionsFile(sessionSettings.workspace))
  const database = readDatabaseSetting(options.env)
  // The file store opens (and may refuse a malformed file) before anything is installed; PostgreSQL opens once the shutdown hook exists.
  const fileStore =
    database.engine === 'files' ? loadScheduleStore(sessionSettings.workspace) : undefined
  // OC-131: one pool for the stores with a PostgreSQL schema (jobs, approval receipts); the driver loads on the first query.
  const databasePool =
    database.engine === 'postgres' ? openDatabasePool(database.dsn, options.database) : undefined
  const receipts =
    databasePool === undefined
      ? undefined
      : createPostgresApprovalLedger(databasePool, { table: RECEIPTS_TABLE })
  const heartbeat = readHeartbeatSettings(options.env, platforms)
  // Both refuse a bad value, and the knowledge file a malformed store, before anything is installed.
  const knowledge = readKnowledgeSettings(options.env, sessionSettings.workspace, (line) =>
    stderr(line),
  )
  const knowledgeFeedSettings = readKnowledgeFeedSettings(
    options.env,
    knowledge,
    platforms,
    sessionSettings.workspace,
  )
  const research = readDeepResearchSettings(options.env, tools)
  const a2a = readA2ASettings(options.env)
  // Read here as well so a half-set pair refuses the start before anything is installed.
  readVoiceCallSettings(options.env)
  readSessionFeatureSettings(options.env)
  // OC-161 and OC-160: both refuse a bad value, or a missing control token, before anything is installed.
  const qa = readQaSettings(
    options.env,
    options.cwd ?? options.instance?.workspace ?? process.cwd(),
  )
  const qaJudge = qa === undefined ? undefined : readQaJudge(options.env)
  const syntheticChannel =
    options.syntheticChannel ?? (qa === undefined ? undefined : openSyntheticChannel())
  // OC-81: one more synthetic platform per labelled account, a QA stand-in for a second bot.
  const syntheticAccounts = new Map(
    (qa?.accounts ?? []).map((account) => [account, openSyntheticChannel()] as const),
  )
  const adminRpc = readAdminRpcSetting(options.env)
  // OC-153: on with the admin RPC and a state directory; a bad value refuses the start here.
  const webPushSettings = readWebPushSettings(options.env, { adminRpc, stateDir: policy.stateDir })
  const startedAt = Date.now()
  const relay = readRelaySettings(options.env)
  const mcpRelay = readMcpRelaySettings(options.env)
  // The chat session pool alone decides when a session's agent is disposed: the SDK's cache and its idle
  // sweep know nothing of a turn in flight. `Agent.create` never reads the cache, so `/control`
  // turns are unaffected.
  ;(options.agentRegistry ?? Agent.registry).configure({ maxAgents: 0, idleTimeoutMs: 0 })
  // Created here with 0700, before anything is installed that a failure would have to undo, so the
  // SDK never creates the transcript directory with the umask's mode (D6); one that exists is left
  // as the operator set it. Under a profile the workspace is the profile's own (`instance.ts`).
  mkdirSync(join(sessionSettings.workspace, '.loopclaw'), { recursive: true, mode: 0o700 })
  const streams = options.streams ?? [process.stdout, process.stderr]
  const secretValues = [
    ...processSecrets(options, settings, tools, events, a2a),
    ...relaySecrets(relay),
    ...mcpRelaySecrets(mcpRelay),
    ...databaseSecrets(database),
  ]
  // OC-153: with the admin RPC on, the operator console reads the masked lines back.
  const operatorFeed = adminRpc ? createOperatorFeed() : undefined
  const logged =
    (write: (line: string) => void) =>
    (line: string): void => {
      write(line)
      if (options.telemetryLog !== undefined)
        options.telemetryLog(redactSecrets(maskSecrets(line, secretValues)))
      operatorFeed?.write(redactSecrets(maskSecrets(line, secretValues)))
    }
  const stderr = logged(options.stderr ?? lineWriter(streams[streams.length - 1]))
  const webPush =
    webPushSettings === undefined
      ? undefined
      : openLoopClawWebPush(webPushSettings, stderr, options.webPushFetch)
  // Loaded before the start line, the mask and the shutdown: an unreadable pairing file leaves nothing behind.
  // A bad platform setting throws here, before the pairing file is read or anything is installed.
  resolvePlatforms(options.env)
  const pairing = pairingStoreFor(policy)
  // One lookup for paired devices and pairing browsers; a bad database stops the start here (OC-129, OC-152).
  const geoDb = options.env?.LOOPCLAW_GEOIP_DB?.trim() || undefined
  const cityOf = geoDb === undefined ? undefined : loadCityLookup(geoDb)
  const browserAccess = openBrowserAccess(
    options.env,
    policy,
    { webchat: settings.webchatToken !== undefined, control: settings.controlToken !== undefined },
    cityOf,
  )
  const portals = openPortals(
    options.env,
    { host: settings.host, port: settings.port, token: settings.controlToken },
    stderr,
  )
  const browserObserver = openBrowserObserver(readBrowserObserverMode(options.env), {
    profileDir: join(sessionSettings.workspace, '.loopclaw', 'observer-profile'),
    write: stderr,
    ...(options.browserObserverRunner === undefined
      ? {}
      : { runner: options.browserObserverRunner }),
  })
  // First, once every setting is checked: the line holds a label and a directory, never a secret.
  const instance = announceInstance(options.instance, stderr, options.importedLine)
  const mask = installOutputMask(secretValues, streams)
  const stdout = logged(options.stdout ?? lineWriter(streams[0]))
  const flushOnExit = (): void => mask.flush()
  options.signals.on('exit', flushOnExit)
  let serving: Promise<ControlPlaneHandle> | undefined
  // Bound once the listener resolves; the shutdown hook reads it late, as it reads `serving`.
  let announcement: LanAnnouncement | undefined
  // Every subsystem registers where it starts, so the host owns the order (reverse of registration:
  // the scheduler, then the loop, so no run or turn starts once the agents are being disposed), the
  // rollback of a failed start and the once-only stop. The whole-teardown bound is the shutdown's.
  const host = createAppHost({ stopTimeoutMs: 60_000 })
  // A host that is closed before it starts takes no service and starts none, so a stop that comes
  // first waits until the start has settled; the signal's exit follows the stop either way.
  let startSettled: () => void = () => undefined
  const startGate = new Promise<void>((resolve) => (startSettled = resolve))
  const stopped = async (): Promise<void> => {
    await startGate
    const result = await host.close()
    if (result.ok) return
    const steps = [
      ...result.failed.map((failure) => `${failure.step}: ${describeError(failure.error)}`),
      ...result.timedOut.map((step) => `${step}: did not stop in time`),
    ]
    throw new Error(`stopping failed: ${steps.join('; ')}`)
  }
  const removeShutdown = installShutdown({
    signals: options.signals,
    stopAll: stopped,
    closeServer: async () => {
      const handle = await serving
      if (handle !== undefined) await stopThenClose(announcement ?? NOTHING_TO_WITHDRAW, handle)
    },
    exit: (code) => {
      mask.flush()
      options.exit(code)
    },
    write: stderr,
  })
  let handle!: ControlPlaneHandle
  let composed!: ComposedLoopClaw
  let scheduled!: RunningScheduler
  let researchJobsStarted: ResearchJobs | undefined
  // `/loop`'s view of the scheduler, set once it has started and cleared when it stops.
  let chatLoops: ChatLoops | undefined
  try {
    // After the shutdown hook is in place, so a signal during the probe still closes cleanly. Nothing reads `tools` before this.
    tools = await withInteractiveShell(tools, options.toolDeps)
    // With the observer on, the shared browser is the observer container's Chromium, behind its CDP relay.
    tools = withSharedBrowser(
      tools,
      browserObserver?.launch ?? options.toolDeps?.browser?.launch,
      (browser) => {
        shared.browser = browser
      },
    )
    writeToolLines(tools, stderr)
    const acp = createAcpSessions({ agents: tools.external.acpAgents, cwd: tools.toolRoot })
    for (const line of a2aLines(a2a)) stderr(line)
    // The composition gets the raw factory: chat agents hold no tool, only `/control` agents do.
    const userWorkflows =
      options.generateObject === undefined
        ? undefined
        : loadUserWorkflows({
            workspace: sessionSettings.workspace,
            stateDir: policy.stateDir ?? join(sessionSettings.workspace, '.loopclaw'),
            generate: options.generateObject,
            write: stderr,
          })
    // `/control` agents hold `run_code` and `delegate_all`; their read-only workers carry no import.
    const buildWorker = options.importFreeAgentFactory ?? options.agentFactory
    const beat =
      heartbeat === undefined
        ? {}
        : { heartbeat: heartbeatJob(sessionSettings.workspace, heartbeat) }
    // OC-149: `/share` links and the receiving endpoint, kept in the state directory.
    const shareSettings = readSessionShareSettings(options.env)
    const sessionShare =
      shareSettings === undefined
        ? undefined
        : openLoopClawSessionShare(shareSettings, {
            stateDir: policy.stateDir ?? join(sessionSettings.workspace, '.loopclaw'),
            secrets: secretValues,
            write: stderr,
          })
    // OC-150: a fresh tool-less model writes the summary; the scheduler's delivery (read per report) sends it.
    const reportJob = teamReportJob(options.env, platforms, {
      summarize: freshModelAnswer(options.env),
      deliver: (target, text) => scheduler().deliver(target, text),
      write: stderr,
    })
    const teamReport = reportJob === undefined ? {} : { teamReport: reportJob }
    const relayDir = join(sessionSettings.workspace, '.loopclaw')
    const relayState =
      relay.client === undefined
        ? undefined
        : await RelayState.load(join(relayDir, 'relay.json'), relay.peers)
    if (relayState !== undefined) stderr(`relay: public key ${relayState.publicKey}`)
    const relayClient =
      relayState === undefined || relay.client === undefined || relay.peers.size === 0
        ? undefined
        : new RelayClient(relay.client!.url, relay.client!.token)
    // A turn that read a peer's relay message may not send back; the owner's next turn may (OC-14).
    const relayToolsFor = (gate?: RelayTurnGate): CustomTool[] =>
      relayState === undefined || relayClient === undefined
        ? []
        : relayTools(relayState, relayClient, gate)
    const relayHandler =
      relay.serveToken === undefined
        ? undefined
        : relayRoute(relay.serveToken, { persistPath: join(relayDir, 'relay-mailbox-v2.json') })

    // Research jobs report through the scheduler's delivery, read per report; knowledge learns from the owner's turns.
    const researchJobs = openResearchJobs(
      research,
      options.generateObject,
      sessionSettings.workspace,
      (target, text) => scheduler().deliver(target, text),
      stderr,
    )
    // OC-121: the scribe is shared by the owner's turns and the explorer's switch.
    const scribe = knowledgeScribe(knowledge, options.generateObject, stderr)
    const learnFromTurns = scribeTurns(scribe)
    // Mail, Slack channels and meeting notes feed the same scribe (LOOPCLAW_KNOWLEDGE_MAIL, _SLACK, _MEETING_NOTES).
    const knowledgeFeeds = openKnowledgeFeeds(knowledgeFeedSettings, scribe, stderr)
    // Registered first, so the pool outlives every service that writes through it; a database that is down refuses the start.
    host.service(
      'database',
      () => receipts?.ready(),
      () => databasePool?.end(),
    )
    host.service(
      'knowledge feeds',
      () => knowledgeFeeds?.start(),
      () => knowledgeFeeds?.stop(),
    )
    // Registered in the order they start; stopped in the reverse, once. A getter works from its own start on.
    host.service(
      'browser',
      () => undefined,
      () => shared.browser?.close(),
    )
    host.service(
      'portals',
      () => undefined,
      () => portals?.service.closeAll(),
    )
    host.service(
      'browser observer',
      () => undefined,
      () => browserObserver?.close(),
    )
    // Recall from the knowledge store reaches only the owner's direct chats (LOOPCLAW_KNOWLEDGE_RECALL=on).
    const recallPlugins = knowledgeRecallPlugins(knowledge, stderr)
    const app = host.service(
      'app',
      () =>
        composeLoopClaw({
          ...options,
          chatLoops: () => chatLoops,
          ...(sessionShare === undefined ? {} : { sessionShare }),
          ...(userWorkflows === undefined ? {} : { workflowResume: userWorkflows.resume }),
          acp,
          ...(receipts === undefined ? {} : { approvalLedger: receipts }),
          policy,
          toolSettings: tools,
          sessionSettings,
          generations,
          events,
          ...(pairing === undefined ? {} : { pairing }),
          ...(browserAccess === undefined ? {} : { browserAccess }),
          // Read per turn, after the start: the scheduler service is up by the time an owner writes.
          ownerChatTools: (event): CustomTool[] => {
            const running: RunningScheduler = scheduler()
            const target = ownerChatTarget(event, running.inbox !== undefined)
            if (target === undefined) return []
            return [
              ...researchJobTools(researchJobs, { chat: target }),
              ...running.chatScheduleTools(target),
            ]
          },
          ...(learnFromTurns === undefined
            ? {}
            : { ownerChatAgent: (agent, key) => learnFromTurns(agent, key) }),
          ...(recallPlugins.length === 0 ? {} : { ownerChatPlugins: () => recallPlugins }),
          ...(knowledgeFeeds?.hook === undefined ? {} : { knowledgeFeed: knowledgeFeeds.hook }),
          ...(syntheticChannel === undefined ? {} : { syntheticChannel }),
          ...(syntheticAccounts.size === 0 ? {} : { syntheticAccounts }),
          ...(workerHub === undefined ? {} : { workerHub }),
          ...(webPush === undefined ? {} : { attentionNotices: webPush.notices }),
          write: stderr,
          secrets: secretValues,
        }),
      async (running) => {
        await running.stopApp()
      },
    )
    // OC-153: the dreaming schedule, once the app (and its memory) exists; removed before the app stops.
    host.service(
      'dreaming',
      async () => {
        const dreaming = app().dreaming
        await dreaming?.start()
        return dreaming
      },
      (dreaming) => dreaming?.stop(),
    )
    // OC-121: the Slack channel history, once the Slack account has started, through its own client.
    host.service(
      'knowledge history',
      () => {
        if (knowledgeFeeds === undefined) return
        const loop = app().loop
        void loop.ready.then(() =>
          knowledgeFeeds.readHistory(accountAdapterOf(loop, 'slack', undefined)),
        )
      },
      () => undefined,
    )
    // After the app, so the sessions' ACP agents are stopped before the app disposes them.
    host.service(
      'acp sessions',
      () => acp,
      (sessions) => sessions.stopAll(),
    )
    // A database that is down refuses the start; there is no fallback to the file store.
    const store = host.service(
      'schedule store',
      async () => ({
        store:
          databasePool === undefined
            ? fileStore!
            : await createPostgresJobStore(databasePool, { table: SCHEDULE_TABLE }),
      }),
      () => undefined,
    )
    const scheduler = host.service(
      'scheduler',
      () =>
        wireScheduler({
          store: store().store,
          loop: app().loop,
          buildRunAgent: buildWorker,
          tools,
          platforms,
          workspace: sessionSettings.workspace,
          ...beat,
          ...teamReport,
          write: stderr,
          secrets: secretValues,
          agentAutomations: () => readAgentAutomations(options.env),
        }),
      (running) => {
        chatLoops = undefined
        return running.stop()
      },
    )
    // After the scheduler, so a running job is stopped (and kept for the next start) before its delivery goes.
    host.service(
      'research jobs',
      () => researchJobs,
      (jobs) => jobs?.stop(),
    )
    // The composer's context usage reads each model's window (#56).
    const contextWindows = createContextWindows({ write: stderr })
    const extraTools = (): CustomTool[] => [
      ...workflowToolList,
      ...scheduler().scheduleTools,
      ...(app().sessionFeatures?.controlTools() ?? []),
    ]
    const workflowToolList = [
      ...workflowTools(options.draftAgentFactory, options.generateObject, stderr),
      ...deepResearchTools(research, options.generateObject, stderr),
      ...knowledgeTools(knowledge),
      ...autoReviewTools(options.env, tools, freshModelAnswer(options.env)),
      ...researchJobTools(researchJobs, { platforms: [...platforms, SCHEDULE_INBOX_PLATFORM] }),
      ...(userWorkflows?.tools ?? []),
      ...peerTools(a2a.peers),
    ]
    const execApproval = execApprovalFor(
      options.execApproval,
      policy.stateDir,
      options.env,
      receipts,
    )
    const controlExtras = (): CustomTool[] => [
      ...extraTools(),
      ...relayToolsFor(),
      ...(app().memory?.tools ?? []),
    ]
    const buildControlAgent = async (): Promise<TurnAgent> => {
      const memory = app().memory
      const relayGate = new RelayTurnGate()
      const control = controlAgentToolOptions(
        await withBrowserStarted(tools, shared.browser),
        buildWorker,
        [
          ...extraTools(),
          ...relayToolsFor(relayGate),
          ...(memory?.tools ?? []),
          ...portalTools(portals),
        ],
        execApproval,
      )
      // TUI, desktop and `/control` turns share the owner's SDK memory partition with the chat surfaces' owners.
      const hosted = ((await memory?.agentOptions())?.plugins ?? []) as readonly Plugin[]
      const memoryOptions =
        memory === undefined
          ? control
          : { ...control, memory: memory.settings(), plugins: [...control.plugins, ...hosted] }
      const agent = relayGate.wrap(await options.agentFactory(memoryOptions))
      const recorded = memory === undefined ? agent : memory.record(agent, 'control', 'control')
      return learnFromTurns === undefined ? recorded : learnFromTurns(recorded, 'control')
    }
    if (mcpEventsSettings !== undefined) {
      host.service(
        'mcp events',
        () =>
          startMcpEvents({
            settings: mcpEventsSettings,
            adapterFor: (platform, account) => accountAdapterOf(app().loop, platform, account),
            withAgent: app().withEventAgent,
            write: stderr,
            secrets: secretValues,
          }),
        (running) => running.stop(),
      )
    }
    if (mcpRelay !== undefined) {
      host.service(
        'mcp relay',
        () =>
          startMcpRelayConnector({
            url: mcpRelay.url,
            token: mcpRelay.token,
            tools: () =>
              controlAgentToolOptions(tools, buildWorker, controlExtras(), execApproval).tools,
            dispatch: mcpRelayDispatch(tools),
            log: stderr,
          }),
        (running) => running.stop(),
      )
    }
    // OC-151: an expired Cloudflare visitor grant leaves the Access policy within a minute.
    if (cloudflareVisitorsConfigured(options.env)) {
      host.service(
        'visitor expiry',
        async () => {
          const visitors = await openCloudflareVisitorAccess(options.env)
          return visitors === undefined
            ? undefined
            : startCloudflareVisitorSweeper(visitors, stderr)
        },
        (running) => running?.stop(),
      )
    }
    await host.start()
    composed = app()
    scheduled = scheduler()
    researchJobsStarted = researchJobs
    startSettled()

    const { withAgent } = createContainer<TurnAgent>({ factory: buildControlAgent })
    const pairedDevices = devicePairingFor(policy.stateDir, settings.controlToken, stderr)
    // OC-153: a device asking to pair notifies the owner's browsers; the tunnel's own member devices do not.
    const devices =
      pairedDevices === undefined || webPush === undefined
        ? pairedDevices
        : withPairingNotices(pairedDevices, webPush.notices)
    // OC-127/OC-128: the tunnel in front of this listener, when LOOPCLAW_REMOTE=on.
    const remoteAccess = remoteAccessFor({
      env: options.env,
      stateDir: policy.stateDir,
      token: settings.controlToken,
      devices: pairedDevices,
      tools,
      agentFactory: options.agentFactory,
      secrets: secretValues,
      model: settings.model,
      behindProxy: trustedProxy !== undefined,
      write: stderr,
      ...(options.remoteTransport === undefined ? {} : { transport: options.remoteTransport }),
    })
    // A chat completion is a chat surface: its agent is a chat agent, holding no tool (B-382), so
    // `/tools/invoke` is the only way to the `/control` set, built by the same call as that agent's.
    const chatAgents = createContainer<TurnAgent>({
      factory: webchatAgentFactory(options.env, options.createChatAgent),
    })
    const api = loopClawApiFor(settings.controlToken, {
      model: settings.model,
      withAgent: chatAgents.withAgent,
      toolSettings: tools,
      controlTools: () =>
        controlAgentToolOptions(tools, buildWorker, controlExtras(), execApproval).tools,
      stderr,
    })
    // `/synthetic` and `/qa-lab` (OC-161) and `/api/v1/admin/rpc` (OC-160), each behind the control token, ahead of the API.
    const token = settings.controlToken
    const withAdminRpc =
      !adminRpc || token === undefined
        ? api
        : adminRpcFirst(
            token,
            {
              env: options.env,
              model: settings.model,
              platforms,
              channels: () => composed.loop,
              scheduler: () => scheduled.scheduler,
              devices,
              startedAt,
              ...(webPush === undefined ? {} : { webPush: webPush.methods }),
              ...(operatorFeed === undefined
                ? {}
                : {
                    console: operatorConsoleSources(operatorFeed, {
                      env: options.env as Record<string, string | undefined>,
                      homeDir: options.env.HOME?.trim() || homedir(),
                      secretValues,
                      platforms,
                      workspace: sessionSettings.workspace,
                      stateDir: policy.stateDir,
                      turns: () => composed?.turns,
                      memory: () => composed?.memory,
                      dreaming: () => composed?.dreaming,
                      loginCodes: () => composed?.loginCodes,
                      ...(receipts === undefined ? {} : { receipts }),
                    }),
                  }),
            },
            stderr,
            api,
          )
    const qaAndAdmin =
      qa === undefined || syntheticChannel === undefined || token === undefined
        ? withAdminRpc
        : qaRoutesFirst(
            {
              token,
              channel: syntheticChannel,
              accounts: syntheticAccounts,
              settings: qa,
              ...(qaJudge === undefined ? {} : { judge: qaJudge }),
              write: stderr,
              ...(browserAccess === undefined ? {} : { browserAccess: browserAccess.access }),
            },
            withAdminRpc,
          )
    if (syntheticChannel !== undefined)
      stderr(
        `loopclaw: synthetic channel on (/synthetic, ${[...syntheticAccounts.keys()].map((account) => `${syntheticAccountPath(account)}, `).join('')}/qa-lab${qa?.scenariosFile === undefined ? '' : `, scenarios ${qa.scenariosFile}`})`,
      )
    if (adminRpc) stderr('loopclaw: admin RPC on (POST /api/v1/admin/rpc)')
    if (webPush !== undefined)
      stderr('loopclaw: web push on (push.web.* on the admin RPC, the operator panel subscribes)')
    const controlApi = remoteFirst(
      remoteAccess,
      knowledgeFirst(
        settings.controlToken,
        knowledge,
        scribe,
        browsersFirst(
          settings.controlToken,
          browserAccess?.access,
          browserObserverFirst(
            settings.controlToken,
            browserObserver,
            portalsFirst(
              settings.controlToken,
              portals,
              rpcFirst(settings.controlToken, devices, sessionShareFirst(sessionShare, qaAndAdmin)),
            ),
          ),
        ),
      ),
    )
    const listen = options.listen ?? listenControlPlane
    serving = listen({
      handler: remoteGuard(
        remoteAccess,
        serveHandler(
          composed.router,
          withOwnerOperator(
            browserAccess?.access,
            settings.controlToken,
            controlApi,
            withKnowledgeExplorer(
              withPortalLaunch(
                webPushWorkerFor(
                  webPush,
                  startWebchat(
                    options,
                    settings,
                    secretValues,
                    stderr,
                    composed.withChatAgent,
                    composed.turns,
                    (event) => composed.sessions.reset(event),
                    composed.rewind,
                    trustedProxy !== undefined,
                    async () => {
                      const models = pickableModels(options.env)
                      return {
                        model: settings.model,
                        platforms,
                        schedules: (fileStore?.list() ?? []).map(
                          ({ id, name, cron, timezone }) => ({
                            id,
                            cron,
                            ...(name === undefined ? {} : { name }),
                            ...(timezone === undefined ? {} : { timezone }),
                          }),
                        ),
                        composer: {
                          models,
                          efforts: THINKING_LEVELS,
                          contextWindows: await contextWindows(models),
                          permissions: tools.hostTools && isWebchatOwner() ? PERMISSION_MODES : [],
                          dictation:
                            isWebchatOwner() && readDictationSettings(options.env) !== undefined,
                          permission: 'default',
                          instancePermission:
                            (options.env.LOOPCLAW_ELEVATED ?? '').trim().toLowerCase() === 'on'
                              ? 'full'
                              : 'ask',
                        },
                      }
                    },
                    browserAccess,
                    composed.webApprovals,
                    (chatId) => {
                      const channel = webchatInboxChannel(chatId)
                      return (scheduler().inbox?.list() ?? []).filter(
                        (message) => message.channelId === channel,
                      )
                    },
                    composed.chatPermission,
                  ),
                ),
                portals,
                browserAccess?.access,
                settings.controlToken,
              ),
              knowledge,
              scribe,
              browserAccess?.access,
              settings.controlToken,
            ),
          ),
          devices,
          controlApi,
          a2a.token === undefined
            ? undefined
            : a2aRoute({
                token: a2a.token,
                buildWorker,
                tools,
                secrets: secretValues,
                write: stderr,
              }),
          relayHandler,
          cityOf,
        ),
      ),
      port: settings.port,
      host: settings.host,
      stderr,
      ...(trustedProxy === undefined ? {} : { trustedProxy }),
      ...(settings.controlToken === undefined
        ? {}
        : {
            control: remoteControl(
              remoteAccess,
              controlOptions(
                settings.controlToken,
                withAgent,
                buildControlAgent,
                stderr,
                secretValues,
                devices,
                settings.model,
                workerHub,
              ),
            ),
          }),
    })
    handle = await startRemoteAccess(remoteAccess, await serving)
  } catch (error) {
    // A service that did not start (a database that is down) or a listener that never bound (a busy
    // port, an address the host lacks): the host stops what started and the entry exits 1.
    removeShutdown()
    startSettled()
    options.signals.off('exit', flushOnExit)
    await host.close()
    // The mask stays: the entry writes this error and exits, and that line is masked too.
    mask.flush()
    throw error instanceof AppHostStartError ? error.cause : error
  }
  stdout(`loopclaw: control plane listening on ${formatAddress(handle.address())}`)
  announcement = announceOnLan(handle, {
    mode: discovery,
    log: stderr,
    createPublisher: options.createPublisher ?? createLanPublisher,
  })
  reportSurfacesOff(settings, stdout)
  if (browserAccess?.miniApp !== undefined)
    void setMiniAppMenuButtons(browserAccess.miniApp, stderr, options.telegramFetch).catch(
      (error: unknown) => stderr(`loopclaw: telegram mini app: ${describeError(error)}`),
    )
  // Last: a shutdown that began during the start has already stopped it, and then this registers nothing.
  await scheduled.start()
  chatLoops = createChatLoops({
    scheduler: scheduled.scheduler,
    ...(loopPacing === undefined ? {} : { pacing: loopPacing }),
  })
  if (researchJobsStarted !== undefined)
    stderr(`loopclaw-research: ${String(await researchJobsStarted.resume())} jobs resumed`)
  // `close` withdraws the announcement first, as the shutdown does: a caller that closes the
  // running instance directly must not leave the service advertised.
  const close = async (): Promise<void> => {
    try {
      await stopped()
    } finally {
      await stopThenClose(announcement, handle)
    }
  }
  return { ...handle, ...composed, announcement, instance, close }
}
