# loopzero-agents-pty

The PTY interactive backend for [`loopzero-agents`](https://www.npmjs.com/package/loopzero-agents).

```bash
npm install loopzero-agents-pty
```

```ts
import { PtyInteractiveBackend } from 'loopzero-agents-pty'
```

## Why it is a separate install

`loopzero-sdk-pty` carries a native install step — it downloads a prebuild, or falls back to
compiling C++. While it was a hard dependency of `loopzero-agents`, **every application paid that
cost**, including the web apps that never open a terminal: installing `loopzero-agents` alone took
6.7 s with it and 1.4 s without, and in a scaffolded app that was most of the gap in time to first
green run.

So it moved here. An application that drives a terminal declares this package; one that does not
never compiles it. See [getloopscale/loopzero#460](https://github.com/getloopscale/loopzero/issues/460).

## Migrating from `loopzero-agents/pty`

The subpath is gone. Install this package and change the import — the surface is identical, six
symbols, unchanged:

```diff
-import { PtyInteractiveBackend } from 'loopzero-agents/pty'
+import { PtyInteractiveBackend } from 'loopzero-agents-pty'
```

Nothing else changes. The `loopzero-sdk-pty` surface is re-exported whole, not wrapped (the owner
below is an addition), which is also why you should not import `loopzero-sdk-pty` directly: an application takes its primitives from
the `loopzero-*` layer, and this package is that layer for the PTY backend.

## Owning the backend per session

The sandbox wrap is fixed when a process starts, so a shell launched under `danger-full-access`
stays unconfined after the user switches to `read-only`. `createPtyOwner` keeps one backend per
session and follows the mode: tightening kills every live PTY and builds a new backend; loosening
keeps them. A new command is always wrapped with the current mode.

```ts
import { createPtyOwner } from 'loopzero-agents-pty'
import { interactiveWrapCommand } from 'loopzero-agents/sandbox'
import type { SandboxMode } from 'loopzero-agents/sandbox'

const owner = createPtyOwner<SandboxMode>({
  mode: 'workspace-write',
  maxSessions: 16,
  wrapFor: (mode) => interactiveWrapCommand({ mode }),
})

owner.backend() // hand this to the app's interactive tools
owner.setMode('read-only') // => { killed: n }
owner.rotate() // e.g. /new: kill and rebuild
owner.shutdown() // kill on exit
```

`order` (most confined first) defaults to `read-only`, `workspace-write`, `danger-full-access`.
`maxSessions < 1` or a mode outside `order` throws `PtyOwnerConfigError` (`code: 'pty_owner_invalid'`).

## Licence

Apache-2.0
