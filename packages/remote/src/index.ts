/**
 * loopzero-remote — identity-based remote access for a LoopZero app (OC-127, OC-128).
 *
 * An instance holds its own authority (who may reach it), signs invites as single-use links, and
 * admits a device only after its owner compares six digits with the device. Devices then reach the
 * instance by its key through a tunnel (`loopzero-remote/iroh`), with no open port and no hosted
 * service: the only infrastructure is a relay the app chooses.
 */
export {
  RemoteAccessError,
  RemoteBindingError,
  RemoteEnrollmentError,
  RemoteProtocolError,
  RemoteRecoveryKitError,
  RemoteRelayRequiredError,
  RemoteStateError,
  RemoteTransportError,
} from './errors.js'
export type { BindingRefusal } from './errors.js'
export {
  DEFAULT_MEMBER_INVITE_TTL_MS,
  DEFAULT_NODE_INVITE_TTL_MS,
  MAX_INVITES,
  MAX_MEMBER_INVITE_TTL_MS,
  MAX_NODE_INVITE_TTL_MS,
  PENDING_REQUEST_TTL_MS,
  admittedMember,
  approveRequest,
  createAuthorityState,
  denyRequest,
  dropSpentInvites,
  isValidLabel,
  pendingRequests,
  redeemInvite,
  registerInvite,
  removeEveryone,
  requestCode,
  revokeMember,
  setMemberAppRef,
} from './authority.js'
export type {
  AuthorityEvent,
  AuthorityRefusal,
  AuthorityResult,
  AuthorityState,
  InviteInput,
  InviteRecord,
  MemberRecord,
  PendingRequest,
  RedemptionInput,
} from './authority.js'
export { signServerBinding, verifyServerBinding } from './binding.js'
export { signHandoff, verifyHandoff } from './handoff.js'
export type { Handoff, HandoffBody, HandoffExpectation } from './handoff.js'
export type { BindingPin, ServerBinding, ServerBindingBody } from './binding.js'
export {
  NODE_ROLE,
  ROLE_PATTERN,
  buildInviteLink,
  deriveProofKey,
  inviteProof,
  parseInviteLink,
} from './invite.js'
export type { InviteKind, InviteLink } from './invite.js'
export {
  displayFingerprint,
  ed25519FromSeed,
  fingerprint,
  generateSeed,
  verifyEd25519,
} from './keys.js'
export type { Ed25519Key } from './keys.js'
export { createRecoveryKit, parseRecoveryKit, rootKeyFromKit } from './recovery-kit.js'
export type { RecoveryKit } from './recovery-kit.js'
export { buildRetargetNotice, parseRetargetNotice } from './retarget.js'
export type { RetargetNotice } from './retarget.js'
export { RemoteOwnerActionError, startRemoteServer } from './server.js'
export type {
  CreatedInvite,
  MemberView,
  PendingView,
  RebindResult,
  RemoteGrant,
  RemoteServer,
  RemoteServerOptions,
  RemoteStatus,
} from './server.js'
export {
  DEFAULT_PREVIOUS_KEY_GRACE_MS,
  deleteRemoteState,
  hasRemoteState,
  initRemoteState,
  loadPreviousKeys,
  loadRemoteState,
  rebindRemoteState,
} from './state-store.js'
export type { InstanceRecord, PreviousKey, RemoteState } from './state-store.js'
export { RemoteStreamDuplex } from './stream-duplex.js'
export { CLOSE_CODES, ENROLL_PROTOCOL, TUNNEL_PROTOCOL } from './transport.js'
export type {
  AddressHints,
  CloseName,
  ConnectionEnd,
  RemoteConnection,
  RemoteDialTarget,
  RemoteStream,
  RemoteTransport,
  RemoteTransportFactory,
} from './transport.js'
export { generateNonce, verificationCode } from './verification-code.js'
export type { DeviceDescription, VerificationInput } from './verification-code.js'
