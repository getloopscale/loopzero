# create-loopzero

## 0.1.0-alpha.4

### Patch Changes

- Hotfix: default template now declares `react-router` and `zod` (loopzero peer dependencies). Without these, `pnpm dev` failed immediately on a freshly scaffolded project — entry-client couldn't resolve `react-router`, and `server/routes/chat.ts` couldn't resolve `zod`. Found by running `pnpm dlx create-loopzero my-app` end-to-end against the published packages. Regression test added in `tests/unit/scaffold-default-agent.test.ts` to keep peer deps locked to the template.

  Also bumps the template's `loopzero` pin to `^0.1.0-alpha.4` so freshly scaffolded projects pick up this hotfix.

## 0.1.0-alpha.3

### Minor Changes

- LoopZeroUI default integration — `npx create-loopzero my-app` now scaffolds a working agent surface out of the box.

  **`loopzero`** (`0.1.0-alpha.2`)

  - `defineAgentEndpoint({ handler })` (`loopzero/server`) — sugar over `defineRoute` that turns an `async *handler(): AsyncGenerator<AgentEvent>` into a Server-Sent Events response. Standards-compliant `text/event-stream` framing; respects `request.signal` for prompt cancellation; emits a final `{ type: 'error', message }` event when the generator throws.
  - `useAgentStream(path, options?)` (`loopzero/client`) — React hook returning `{ events, status, send, abort, reset }`. Transport is `fetch + ReadableStream` (not `EventSource` — POST + body required). Cleans up on unmount (StrictMode-safe).
  - `consumeAgentStream(path, options)` + `parseSSEChunk(line)` (`loopzero/client`) — the pure primitive the hook glues, exposed for non-React consumers and for tests.
  - Runtime `AgentEvent` discriminated union (`message | tool_call | tool_result | error`) exported from `loopzero/server` and `loopzero/client`. Server emits, client consumes — no cross-package type coupling with `@getloopscale/ui`.
  - Auto-injection of `@getloopscale/ui` in the dev/build pipeline: when the user's project declares `@getloopscale/ui` as a dependency and the package resolves, the Vite plugin emits `import '@getloopscale/ui/styles.css'`, `import '@getloopscale/ui/fonts.css'` (or `fonts-cdn.css` when configured), and wraps `RouterProvider` in `<LoopZeroUIProvider theme={{ defaultTheme }}>`. New optional `ui` field in `loopzero.config.ts` (`false | { theme, fonts }`) for opt-out and theme selection. Conservative detection: package must be declared in `package.json` AND resolvable — prevents false positives in monorepos.

  **`create-loopzero`** (`0.1.0-alpha.2`)

  - Default template now scaffolds an **agent surface**: `app/page.tsx` ships `AgentComposer` + `AgentTimeline` from `@getloopscale/ui`, `server/routes/chat.ts` is a mock SSE endpoint emitting three `AgentEvent`s. Replace the mock with your real LLM provider.
  - New `--bare` flag — skips the LoopZeroUI defaults for users who want a minimal scaffold. Atomic rollback: if the bare transform fails for any reason (filesystem perms etc.), the entire target directory is removed so no half-scaffolded project is left behind. `--bare` is only valid with `--template=default`.
  - `@getloopscale/ui ^0.1.0-next.0` is now a direct dependency of the default template.

## [Unreleased]

### Changed

- License set to **Apache-2.0** (was unset in `package.json`). Aligns with getloopscale open-core pillars — see root `CLAUDE.md` strategic review of 2026-05-14.

## [0.1.0-alpha.0] - 2026-05-09

### Added

- `create-loopzero` CLI for scaffolding new LoopZero projects
- 3 templates: `default` (Hello LoopZero + health route), `dashboard` (nested layouts), `api-only` (API routes)
- `--template` flag for template selection
- Package manager detection (npm, pnpm, yarn, bun)
- Automatic dependency installation after scaffold
- Clear error messages for invalid project names and missing templates
