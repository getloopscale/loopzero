---
'loopzero': minor
'create-loopzero': minor
---

LoopZeroUI default integration — `npx create-loopzero my-app` now scaffolds a working agent surface out of the box.

**`loopzero`** (`0.1.0-alpha.2`)

- `defineAgentEndpoint({ handler })` (`loopzero/server`) — sugar over `defineRoute` that turns an `async *handler(): AsyncGenerator<AgentEvent>` into a Server-Sent Events response. Standards-compliant `text/event-stream` framing; respects `request.signal` for prompt cancellation; emits a final `{ type: 'error', message }` event when the generator throws.
- `useAgentStream(path, options?)` (`loopzero/client`) — React hook returning `{ events, status, send, abort, reset }`. Transport is `fetch + ReadableStream` (not `EventSource` — POST + body required). Cleans up on unmount (StrictMode-safe).
- `consumeAgentStream(path, options)` + `parseSSEChunk(line)` (`loopzero/client`) — the pure primitive the hook glues, exposed for non-React consumers and for tests.
- Runtime `AgentEvent` discriminated union (`message | tool_call | tool_result | error`) exported from `loopzero/server` and `loopzero/client`. Server emits, client consumes — no cross-package type coupling with `@getloopscale/loopzero-ui`.
- Auto-injection of `@getloopscale/loopzero-ui` in the dev/build pipeline: when the user's project declares `@getloopscale/loopzero-ui` as a dependency and the package resolves, the Vite plugin emits `import '@getloopscale/loopzero-ui/styles.css'`, `import '@getloopscale/loopzero-ui/fonts.css'` (or `fonts-cdn.css` when configured), and wraps `RouterProvider` in `<LoopZeroUIProvider theme={{ defaultTheme }}>`. New optional `ui` field in `loopzero.config.ts` (`false | { theme, fonts }`) for opt-out and theme selection. Conservative detection: package must be declared in `package.json` AND resolvable — prevents false positives in monorepos.

**`create-loopzero`** (`0.1.0-alpha.2`)

- Default template now scaffolds an **agent surface**: `app/page.tsx` ships `AgentComposer` + `AgentTimeline` from `@getloopscale/loopzero-ui`, `server/routes/chat.ts` is a mock SSE endpoint emitting three `AgentEvent`s. Replace the mock with your real LLM provider.
- New `--bare` flag — skips the LoopZeroUI defaults for users who want a minimal scaffold. Atomic rollback: if the bare transform fails for any reason (filesystem perms etc.), the entire target directory is removed so no half-scaffolded project is left behind. `--bare` is only valid with `--template=default`.
- `@getloopscale/loopzero-ui ^0.1.0-next.0` is now a direct dependency of the default template.
