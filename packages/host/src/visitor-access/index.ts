/**
 * `loopzero-host/visitor-access`: time-boxed visitor access to an app behind Cloudflare Access.
 *
 * - `createCloudflareAccessClient`: reusable Access policies and an application's policy list over
 *   the Cloudflare API, with an injectable `fetch` and typed errors for the API's error bodies.
 * - `createVisitorAccess`: grant an email for a while (with a note and an invitation text), revoke
 *   it, list the live grants, and drop expired ones from the policy.
 * - `startVisitorExpirySweeper`: run the expiry sweep on an interval.
 */
export { CloudflareApiError, VisitorAccessError } from './errors.js'
export type { CloudflareApiErrorDetail, VisitorAccessErrorCode } from './errors.js'
export { createCloudflareAccessClient } from './cloudflare-access.js'
export type {
  AccessApplication,
  AccessApplicationPolicy,
  AccessPolicy,
  AccessPolicyBody,
  AccessRule,
  CloudflareAccessClient,
  CloudflareAccessClientOptions,
} from './cloudflare-access.js'
export {
  createVisitorAccess,
  normalizeVisitorEmail,
  startVisitorExpirySweeper,
} from './visitor-access.js'
export type {
  GrantedVisitor,
  GrantVisitorInput,
  VisitorAccess,
  VisitorAccessOptions,
  VisitorExpirySweeper,
  VisitorExpirySweeperOptions,
  VisitorGrant,
} from './visitor-access.js'
