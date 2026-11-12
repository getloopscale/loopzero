# 0035: The API stability policy is recorded in loopzero-sdk

- Status: Proposed
- Date: 2026-11-12
- Record: `packages/sdk/docs/adr/api-stability-policy.md` in `getloopscale/loopzero-sdk`, proposed in https://github.com/getloopscale/loopzero-sdk/pull/1107

## Decision

The stability policy for every published package of both repositories lives in one record, in
loopzero-sdk, so the two repositories cannot drift into two policies. It covers `loopzero`,
`@getloopscale/loopzero-agents`, `@getloopscale/loopzero-agents-pty`, `@getloopscale/loopzero-http`, `@getloopscale/loopzero-presenter`, `@getloopscale/loopzero-tauri`
and `create-loopzero` here, alongside the SDK packages.

In short, the record proposes stability tiers declared by a TSDoc `@experimental` tag (untagged
means stable), a deprecation window of at least 90 days and 2 further minors before a stable export
is removed (numbers pending the owner's confirmation), the removal of test-only `_reset*` helpers
from published entries, and a public-surface diff gate in CI. Packages still at `0.Y.Z`, `loopzero`
among them, treat the `0.Y` bump as the breaking bump.

This record changes status when that one does. Read that record for the context, the measurements
and the alternatives.
