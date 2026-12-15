/** `loopzero-connect`: accounts users connect, and the MCP tools an agent gets from them. */
export { composioToolkit, type ComposioToolkitOptions } from './composio.js'
export {
  type Connections,
  type ConnectionsOptions,
  type ConnectionStatus,
  type ConnectionToolsOptions,
  defineConnections,
} from './connections.js'
export { ConnectionProviderError, ConnectionRequiredError } from './errors.js'
export { type ConnectHandlerOptions, createConnectHandler } from './handler.js'
export { oauthProvider, type OAuthProviderOptions } from './oauth.js'
export type {
  ConnectionCredentials,
  ConnectionFinish,
  ConnectionProvider,
  ConnectionServer,
  ConnectionStart,
} from './provider.js'
export {
  type ConnectionAttempt,
  type ConnectionStore,
  createInMemoryConnectionStore,
  type StoredConnection,
} from './store.js'
