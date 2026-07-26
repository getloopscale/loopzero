// M58 — `@getloopscale/loopzero-agents/pty`: pass-through of `@getloopscale/loopzero-sdk-pty`'s already-OO `PtyInteractiveBackend`
// (the PTY implementation of the `InteractiveBackend` contract). Re-export, never a wrapper
// (parsimony-ladder Rung 9). This is the one M58 domain that pulls a SEPARATE package, so `@getloopscale/loopzero-
// sdk-pty` is declared a dependency of `@getloopscale/loopzero-agents` — the consumer no longer depends on it directly.
export * from '@getloopscale/loopzero-sdk-pty'
