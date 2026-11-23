/**
 * The PTY interactive backend — `@getloopscale/loopzero-sdk-pty`'s `PtyInteractiveBackend`, re-exported.
 *
 * ## Why this is a package and not a subpath of `@getloopscale/loopzero-agents`
 *
 * It used to be `@getloopscale/loopzero-agents/pty`, and that made **every web application compile a terminal**
 * (getloopscale/loopzero#460). `@getloopscale/loopzero-sdk-pty` declares
 * `"install": "node scripts/prebuild.js || node-gyp rebuild"` — a native step that downloads a
 * prebuild or falls back to a C++ compile — and as a hard dependency of `@getloopscale/loopzero-agents` every
 * consumer paid it. Measured 2026-08-20: installing `@getloopscale/loopzero-agents` alone took **6.7 s** with it
 * and **1.4 s** without, and in a scaffolded app that difference was most of the gap in the
 * benchmark's time-to-first-green-run (30.40 ± 7.50 s against Next.js's 14.93 ± 0.91 s) — with our
 * build faster and our dependency tree smaller.
 *
 * The obvious fix was tried and reverted: an optional peer would make the APPLICATION declare
 * `@getloopscale/loopzero-sdk-pty`, and M63 says an app takes its primitives from `@getloopscale/loopzero-agents`, never from
 * `@getloopscale/loopzero-sdk*` directly. Two rules, both right, in conflict — an implementation the consumer
 * cannot import must not be a peer, and an application should not compile a terminal it will never
 * open.
 *
 * A sibling package resolves both: the app declares THIS name (not an `@getloopscale/loopzero-sdk*` one), so the
 * boundary holds, and `@getloopscale/loopzero-agents` returns to a zero-native install.
 *
 * ## Re-export, never a wrapper
 *
 * The surface is `@getloopscale/loopzero-sdk-pty`'s, whole and unreduced — the same rule `auth-entry.ts` records:
 * enriching never reduces. Names are enumerated rather than `export *` so a symbol removed upstream
 * fails THIS build with `tsc` pointing at the line, instead of vanishing from the surface and
 * surprising a consumer at a call site.
 */
export {
  clampYield,
  createConfinedPtyBackend,
  MaxSessionsError,
  probeConfinement,
  PtyInteractiveBackend,
  YIELD_MAX_MS,
  YIELD_MIN_MS,
} from '@getloopscale/loopzero-sdk-pty'

export type {
  ConfinedPtyBackendOptions,
  ConfinementProbeResult,
  PtyInteractiveBackendOptions,
} from '@getloopscale/loopzero-sdk-pty'

export { createPtyOwner, PtyOwnerConfigError } from './pty-owner.js'
export type { OwnedPtyBackend, PtyOwner, PtyOwnerOptions } from './pty-owner.js'
