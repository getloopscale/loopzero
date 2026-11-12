---
item: B-228
verdict: ACCEPTED_WITH_CAVEATS
target: apps/loopcode (in-repo consumer) + my-test scaffold (the surface the defect lived on)
date: 2026-09-21
---

# Validation — B-228, and what each measurement does and does not prove

## loopcode

| | |
|---|---|
| command | `npx vitest run` — loopcode's OWN test script, not a root-level run |
| result | **254 files, 1937 passed, 6 skipped, exit 0, zero individual failures** |

**What this proves:** nothing in this session's changes broke loopcode.

**What it does NOT prove, and the distinction matters:** that the B-228 fix works. It cannot,
because the change does not reach loopcode. Measured rather than assumed — `apps/loopcode/package.json`
declares `@getloopscale/loopzero-agents`, `@getloopscale/loopzero-agents-pty` and `@getloopscale/loopzero-sdk`, and **not** `loopzero`; a grep
for `loopzero/vite-plugin` across `apps/loopcode/src` and `apps/loopcode/packages` returns zero.

A green suite over code the change never touches is evidence of no regression and nothing else.
Reporting it as validation of the fix would be the shape this whole session kept refusing.

## Where the fix WAS validated

The scaffold, in real Chrome 149, against a real build with `ssr: true` — because that is the surface
the defect lived on. Four readings, either side of the change:

| reading | before | after |
|---|---|---|
| body contains "Unexpected Application Error" | true | **false** |
| `[data-loopzero-scroll]` present in the live DOM | false | **true** |
| `querySelectorAll('a[href]').length` | 0 | **2** |
| `history.scrollRestoration` | auto | **manual** |

Plus the mechanical property, checkable without a browser: `displayName="Location"` in the built
client bundle went **2 → 1**.

## Caveat

A React **#418** hydration text mismatch remains, visible only because the error boundary is now
gone. Registered as **B-229** before this change was written — not appended at validation time.
