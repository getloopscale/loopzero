import type { PtyOwner } from '@getloopscale/loopzero-agents-pty'
import type { SandboxMode } from '@getloopscale/loopzero-agents/sandbox'

export const MAX_PTY_SESSIONS = 16

/** The framework's per-session PTY owner, keyed by the sandbox modes. */
export type SessionPtyOwner = PtyOwner<SandboxMode>
