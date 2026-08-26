# @getloopscale/loopzero-agents-pty

The PTY interactive backend for [`@getloopscale/loopzero-agents`](https://www.npmjs.com/package/@getloopscale/loopzero-agents).

```bash
npm install @getloopscale/loopzero-agents-pty
```

```ts
import { PtyInteractiveBackend } from '@getloopscale/loopzero-agents-pty'
```

## Why it is a separate install

`@getloopscale/loopzero-sdk-pty` carries a native install step — it downloads a prebuild, or falls back to
compiling C++. While it was a hard dependency of `@getloopscale/loopzero-agents`, **every application paid that
cost**, including the web apps that never open a terminal: installing `@getloopscale/loopzero-agents` alone took
6.7 s with it and 1.4 s without, and in a scaffolded app that was most of the gap in time to first
green run.

So it moved here. An application that drives a terminal declares this package; one that does not
never compiles it. See [getloopscale/loopzero#460](https://github.com/getloopscale/loopzero/issues/460).

## Migrating from `@getloopscale/loopzero-agents/pty`

The subpath is gone. Install this package and change the import — the surface is identical, six
symbols, unchanged:

```diff
-import { PtyInteractiveBackend } from '@getloopscale/loopzero-agents/pty'
+import { PtyInteractiveBackend } from '@getloopscale/loopzero-agents-pty'
```

Nothing else changes. This package re-exports `@getloopscale/loopzero-sdk-pty` whole and adds no wrapper, which is
also why you should not import `@getloopscale/loopzero-sdk-pty` directly: an application takes its primitives from
the `@getloopscale/loopzero-*` layer, and this package is that layer for the PTY backend.

## Licence

Apache-2.0
