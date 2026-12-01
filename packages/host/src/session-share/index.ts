/**
 * Session sharing, after OpenClaw's Session Share and Beam plugins: turn a session into a
 * sanitized read-only snapshot (secrets masked, reasoning and tool inputs left out, tool outputs
 * only on request), keep it under an unguessable id that expires and can be revoked, serve it as a
 * public transcript page, and receive snapshots other instances post into a catalog listed with a
 * per-person filter. Requires the optional peer `loopzero-gateway` for its credential masking.
 */
export { SessionShareError } from './share-error.js'
export type { SessionShareErrorCode } from './share-error.js'
export {
  buildSessionSnapshot,
  parseSessionSnapshot,
  sanitizeShareText,
  SESSION_SNAPSHOT_VERSION,
} from './snapshot.js'
export type {
  BuildSessionSnapshotOptions,
  SessionSnapshot,
  SnapshotLimits,
  SnapshotMessage,
  SnapshotToolCall,
} from './snapshot.js'
export { openSessionShareStore } from './share-store.js'
export type {
  PublishOptions,
  SessionShareStore,
  SessionShareStoreOptions,
  SharedSession,
  SharedSessionFilter,
} from './share-store.js'
export { createSessionShareRoutes } from './routes.js'
export type { SessionShareRoutes, SessionShareRoutesOptions } from './routes.js'
export { transcriptPageHtml } from './transcript-page.js'
