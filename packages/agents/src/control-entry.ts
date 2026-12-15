/** Sub-path entry: loopzero-agents/control — named sessions with interrupt and steer. */
export {
  createSessionStore,
  type SessionOutcome,
  type SessionStore,
  type SessionStoreOptions,
} from './control/session-store.js'
export {
  createNotificationCenter,
  NotificationDeliveryError,
  type NotificationCenter,
  type NotificationCenterOptions,
  type NotificationInput,
} from './control/notifications.js'
export {
  defaultNotificationPolicy,
  type NotificationDecision,
  type NotificationPolicy,
  type NotificationPolicyInput,
} from './control/notification-policy.js'
export {
  createInMemoryNotificationStore,
  NotificationNotFoundError,
  type NotificationLease,
  type NotificationPriority,
  type NotificationRecord,
  type NotificationResult,
  type NotificationStatus,
  type NotificationStore,
} from './control/notification-store.js'
export {
  createSignalProvider,
  type Signal,
  type SignalProvider,
  type SignalProviderOptions,
} from './control/signals.js'
export {
  createInMemorySignalSubscriptionStore,
  type SignalSubscriptionStore,
} from './control/signal-subscriptions.js'
export {
  githubPullRequestResource,
  githubSignals,
  type GitHubDelivery,
  type GitHubSignals,
  type GitHubSignalsOptions,
} from './control/github-signals.js'
export {
  mcpEventResource,
  mcpEventSignal,
  mcpNotificationSignal,
  mcpResource,
  type McpSignalEvent,
} from './control/mcp-signals.js'
// `mcpNotificationSignal` takes it.
export type { McpServerNotification } from 'loopzero-sdk/mcp'
export {
  timelineSessionTurn,
  type TimelineSessionTurnOptions,
} from './control/timeline-session-turn.js'
export {
  createDevicePairing,
  type DevicePairing,
  type DevicePairingOptions,
  type PairingApproval,
  type PairingRequestResult,
} from './control/device-pairing.js'
export { pairRoute } from './control/pair-route.js'
export {
  attachControlSocket,
  type ControlSocketOptions,
  type SocketOutcome,
  type SocketSessions,
  type SocketVerdict,
  type SocketTurns,
} from './control/control-socket.js'
export {
  type AgentTurnUsage,
  type ControlClientFrame,
  type ControlServerFrame,
} from './control/frames.js'
export {
  ControlConnectionError,
  createControlClient,
  type ControlClient,
} from './control/control-client.js'
export {
  createControlStreamInbox,
  createControlStreamSource,
  type ControlStreamClient,
  type ControlStreamEvent,
  type ControlStreamFrame,
  type ControlStreamInbox,
  type ControlStreamNotice,
  type ControlStreamOptions,
  type ControlStreamSource,
} from './control/control-stream.js'
export {
  PairingRefusedError,
  redeemPairing,
  type RedeemedPairing,
  type RedeemPairingOptions,
} from './control/redeem-pairing.js'

export {
  isWorkerFrameType,
  parseWorkerDownFrame,
  parseWorkerUpFrame,
  WORKER_PROTOCOL_VERSION,
  type WorkerDownFrame,
  type WorkerReportedFailure,
  type WorkerTurnFailureCode,
  type WorkerTurnRequest,
  type WorkerTurnResult,
  type WorkerUpFrame,
} from './control/worker-frames.js'
/** The message shape `WorkerTurnAgent.send` accepts, re-exported so a consumer can name it. */
export type { SDKUserMessage } from 'loopzero-sdk'
export {
  WorkerHostError,
  WorkerTurnError,
  type WorkerHostFailureCode,
} from './control/worker-errors.js'
export {
  createWorkerHub,
  type ConnectedWorker,
  type WorkerDevice,
  type WorkerDispatchOptions,
  type WorkerHub,
  type WorkerHubOptions,
  type WorkerLink,
  type WorkerTurnHandle,
} from './control/worker-hub.js'
export {
  connectWorkerHost,
  createSessionTurnRunner,
  type SessionTurnRunner,
  type SessionTurnRunnerOptions,
  type WorkerHost,
  type WorkerHostEnd,
  type WorkerHostOptions,
  type WorkerSessionAgent,
  type WorkerTurnRunner,
} from './control/worker-host.js'
export {
  createWorkerTurnAgent,
  DEFAULT_WORKER_TURN_TIMEOUT_MS,
  type WorkerRunOutcome,
  type WorkerTurnAgent,
  type WorkerTurnAgentOptions,
  type WorkerTurnRun,
  type WorkerTurnSendOptions,
} from './control/worker-turn-agent.js'

// `attachControlSocket` takes the `node:http` server it attaches to, so its type crosses this barrel.
export type { Server } from 'node:http'
