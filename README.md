# LoopZero

**Build the app your agent lives in.** Routing, auth, real-time, deploy — wired.

Part of the [getloopscale](https://getloopscale.com) workflow — LoopCode codes the agent, LoopZero shapes the app, `loopzero deploy` ships it to production.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](./LICENSE)
[![Status](https://img.shields.io/badge/status-production-success?style=flat-square)](#status)

## Quick Start

```bash
npx create-loopzero my-app
cd my-app
loopzero dev
```

Want a polyglot project (Go, Python, Rust, Java, Ruby, PHP, Node)? Use **LoopZeroCreate**:

```bash
npm create loopzero@latest
```

## What You Get

- **Routes are just files** — `app/page.tsx` → `/`. Layouts, errors, loading, not-found — no config.
- **APIs that validate themselves** — schemas in, types out, end-to-end on server and client.
- **Server actions without plumbing** — CSRF, validation, serialization handled.
- **Backend calls that compile** — import the route type, get request and response inferred.
- **Sessions that just work** — encrypted cookies, one helper to require a logged-in user. For OAuth and 2FA, see [`docs/concepts/auth-providers.md`](docs/concepts/auth-providers.md).
- **Per-request context, no globals** — plug your DB and user once, reach them anywhere.
- **WebSocket as a file** — drop a file in `server/ws/`, it's a real-time endpoint.
- **Server rendering on demand** — opt in with one flag.
- **Rate limiting built in** — off by default, one config away.
- **Generators that scaffold** — `loopzero generate route users`, done.
- **Deploys anywhere** — Docker, Vercel, Cloudflare Workers, LoopScale PaaS.
- **Real starting templates** — default, dashboard, API-only, Postgres.

## What you'd ship

- **Customer-facing agent dashboard.** The surface where your users talk to the agent you built. Real auth, real sessions, real domain.
- **Real-time agent control panel.** Stream tool calls and step events into the UI as they happen. WebSocket primitives + typed routes do the wiring; bring any SDK underneath.
- **Multi-tenant agent SaaS.** Per-user sessions, per-request context, isolated state. Drizzle + Postgres template included.
- **Agent admin tool with audit log.** Staff-only routes guarded by `requireAuth`, audit trail persisted to your DB.
- **Webhook + messaging gateway.** Receive webhooks, fan them out to your agent, ack with typed responses.
- **B2B agent product.** Onboarding, billing webhook, dashboard — deployable to Vercel or Cloudflare Workers in one command.

## Why LoopZero

**Hermes** picked your Telegram. **Cursor** picked your IDE. **LoopCode** picked your terminal. The agent your customers will pay for needs something different — a real domain, real auth, real WebSockets, a real product. The agent ecosystem has two halves: frameworks for **orchestrating** agents, and frameworks for **shipping apps**. Most teams build the agent, then realize they need an app — and stitch six libraries together. LoopZero is the app, with batteries for the agent built in.

| Capability | LoopZero | Mastra | Vercel AI SDK + Next.js | Roll your own |
|---|---|---|---|---|
| **Frame** | Build the app your agent lives in | Orchestrate the agent | Wrap LLM calls in a Next.js app | Pick six libs, glue them |
| File-based routing | ✓ | DIY | Next.js | Next.js |
| Typed RPC client (`loopZeroFetch<typeof GET>`) | ✓ | DIY | DIY | DIY |
| Server actions with CSRF + Zod | ✓ | DIY | Partial (Next.js Actions) | DIY |
| Encrypted sessions, one helper | ✓ (AES-256-GCM, `requireAuth`) | DIY | DIY | DIY |
| WebSocket as a file | ✓ | DIY | DIY (needs separate WS server) | DIY |
| Deploy targets out of the box | Docker · Vercel · Cloudflare Workers · LoopScale PaaS | DIY | Vercel | DIY |
| Templates with DB wired | ✓ (postgres, dashboard, api-only) | Limited | DIY | DIY |
| CLI scaffolding (`loopzero generate`) | ✓ | Limited | Next.js (partial) | DIY |
| License | Apache-2.0 | Open | Open (MIT SDK) | N/A |

Mastra builds the agent. LoopZero ships the product around it. You can use both.

---

## How it works

The rest of this README is the technical surface. Vocabulary shifts here on purpose — `defineRoute`, `defineWebSocket`, `loopZeroFetch`, and friends earn their keep below. If you came for the pitch, the bullets above are enough.

## Project Structure

```
my-app/
├── app/                       # Pages — file-based routing
│   ├── page.tsx               # /
│   ├── layout.tsx             # Root layout
│   └── dashboard/
│       └── page.tsx           # /dashboard
├── server/                    # Backend — explicit and typed
│   ├── routes/                # API routes → /api/*
│   ├── actions/               # Server actions
│   ├── ws/                    # WebSocket endpoints → /ws/*
│   ├── middleware.ts           # Request middleware
│   └── context.ts             # Request context factory
├── loopzero.config.ts              # Framework config
└── package.json
```

## Server Routes

```typescript
// server/routes/users.ts
import { defineRoute } from 'loopzero/server'
import { z } from 'zod'

export const GET = defineRoute({
  query: z.object({ search: z.string().optional() }),
  handler: ({ query }) => {
    return { users: [{ name: 'Alice' }] }
  },
})

export const POST = defineRoute({
  body: z.object({ name: z.string(), email: z.string().email() }),
  status: 201,
  handler: ({ body }) => {
    return { id: crypto.randomUUID(), ...body }
  },
})
```

## Typed Client

```typescript
import { loopZeroFetch } from 'loopzero/client'
import type { GET } from '../../server/routes/users'

const data = await loopZeroFetch<typeof GET>('/api/users', {
  query: { search: 'alice' }
})
// data is typed as { users: { name: string }[] }
```

## Auth

```typescript
import { createSessionManager, requireAuth } from 'loopzero/server'

const auth = createSessionManager<{ userId: string }>({
  secret: process.env.SESSION_SECRET!, // min 32 chars
})

export const GET = defineRoute({
  handler: ({ ctx }) => {
    requireAuth(ctx.user) // throws 401 if null, narrows type
    return { userId: ctx.user.userId }
  },
})
```

## WebSocket

```typescript
// server/ws/chat.ts → ws://localhost:3000/ws/chat
import { defineWebSocket } from 'loopzero/server'

export default defineWebSocket({
  onMessage(ws, data) {
    ws.send(`echo: ${data}`)
  },
})
```

## Streaming SSR

Opt-in. Flag in `loopzero.config.ts`:

```typescript
import { defineConfig } from 'loopzero'

export default defineConfig({
  ssr: true,
  ssrStreaming: true,
})
```

When enabled, `loopzero start` uses `renderToPipeableStream` and flushes the React shell as soon as it is ready (`onShellReady`). Suspense boundaries stream progressively. The response uses `Transfer-Encoding: chunked`.

**Suspense boundaries are required for streaming to deliver value** — without them the renderer still has to wait for the full tree, and you get no progressive HTML, only the chunked header overhead.

```tsx
// app/page.tsx
import { Suspense } from 'react'

export default function Page() {
  return (
    <main>
      <h1>Stream me</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <SlowSection />
      </Suspense>
    </main>
  )
}
```

Client disconnect handling: LoopZero wires `req.on('close')` to an `AbortController` and propagates the abort to the React stream. Plugins receive `ctx.signal` in their hooks — pass it to your DB/fetch calls so they cancel when the browser tab closes.

Status-code semantics follow React 19: errors that happen **before** the shell flushes produce a synchronous 500. Errors **inside** a Suspense boundary after the shell has flushed stream a `fallback` and the response stays 200 — make sure your CDN does not cache that response as success when the user-visible content is an error fallback.

## CLI

```bash
loopzero dev                              # Dev server with HMR
loopzero build                            # Production build
loopzero build --target=vercel            # Build for Vercel
loopzero build --target=cloudflare        # Build for Cloudflare Workers
loopzero build --target=bun                # Build for Bun runtime
loopzero build --target=deno-deploy        # Build for Deno Deploy
loopzero build --target=netlify            # Build for Netlify Functions
loopzero build --target=aws-lambda         # Build for AWS Lambda (API Gateway v2)
loopzero build --target=static             # Pre-render to static HTML
loopzero start                            # Production server (Node)
loopzero check                            # Run typecheck + scan + (optional) eslint
loopzero check --upgrade-readiness 0.3    # Static scan for 0.3.0 breakage — see docs/migration/0.2-to-0.3.md
loopzero add bun                          # Install a known adapter/plugin (whitelist)
loopzero info                             # Print runtime + project diagnostic
loopzero generate route users             # Scaffold API route
loopzero generate page dashboard          # Scaffold page
loopzero generate action create-user      # Scaffold action
loopzero generate ws notifications        # Scaffold WebSocket
loopzero routes                           # List all endpoints
loopzero docker                           # Generate Dockerfile
```

## Plugins (server runtime)

`defineLoopZeroPlugin` lets you hook into every request without touching individual routes. Four lifecycle hooks: `onRequest`, `preHandler`, `onResponse`, `onError`. Plugin can also `decorateRequest<T>(key, value)` to inject typed properties onto `ctx`.

```typescript
// plugins/request-id-echo.ts
import { defineLoopZeroPlugin } from 'loopzero/server'

export const requestIdEcho = defineLoopZeroPlugin({
  name: 'request-id-echo',
  register(app) {
    app.decorateRequest('startedAt', Date.now())

    app.addHook('onRequest', (ctx) => {
      // Short-circuit by ending the response here (e.g. auth gate).
    })
    app.addHook('onResponse', (ctx) => {
      ctx.response.setHeader('x-request-id-echo', ctx.requestId)
    })
    app.addHook('onError', (ctx) => {
      console.error(`[plugin] request ${ctx.requestId} failed:`, ctx.error)
    })
  },
})
```

Wire it via `loopzero.config.ts > plugins`:

```typescript
import { defineConfig } from 'loopzero'
import { requestIdEcho } from './plugins/request-id-echo.js'

export default defineConfig({
  plugins: [requestIdEcho],
})
```

Hooks fire in registration order. `decorateRequest` collisions throw `DuplicateDecorationError`. `onResponse` thrown in the error path is guarded against `onError → onResponse → onError` recursion.

## Integrations (build-time)

`defineLoopZeroIntegration` is the build/dev counterpart — third parties plug into the Vite lifecycle to register routes, virtual modules, or Vite plugins without forking.

```typescript
// integrations/my-observability.ts
import { defineLoopZeroIntegration } from 'loopzero/vite-plugin'

export const observability = defineLoopZeroIntegration({
  name: 'observability',
  hooks: {
    'loopzero:config:setup': (ctx) => {
      ctx.addRoute('/metrics', async () => new Response('metrics_total 1'))
      ctx.addVirtualModule(
        'virtual:integration:observability/info',
        'export const info = { version: "0.1" }',
      )
    },
  },
})
```

Two guards enforced:

- `addVirtualModule(id, ...)` requires `id` to start with `virtual:integration:<name>/` — prevents collisions with `/@loopzero/*` internals and other integrations.
- `addRoute(path, ...)` throws `IntegrationRouteCollisionError` when `path` already exists in `server/routes/` or in another integration's routes — no silent override.

## Templates

```bash
npx create-loopzero my-app                        # Default
npx create-loopzero my-app --template=dashboard    # Nested layouts
npx create-loopzero my-app --template=api-only     # API routes only
npx create-loopzero my-app --template=postgres     # Drizzle ORM + PostgreSQL
```

## Configuration

```typescript
// loopzero.config.ts
import { defineConfig } from 'loopzero'

export default defineConfig({
  port: 3000,
  ssr: false,
  rateLimit: { windowMs: 60_000, max: 100 },
})
```

## Imports

```typescript
import { defineConfig } from 'loopzero'
import { defineRoute, defineAction, defineMiddleware } from 'loopzero/server'
import { createSessionManager, requireAuth } from 'loopzero/server'
import { defineWebSocket } from 'loopzero/server'
import { loopZeroFetch, LoopZeroFetchError } from 'loopzero/client'
```

## Built With

| Layer | Technology |
|---|---|
| Bundler + Dev Server | Vite 6 |
| UI Framework | React 19 |
| Type Validation | Zod |
| Build | tsup |
| Testing | Vitest + Playwright |

## Status

Honest claims only.

- **Production.** Framework, CLI, four templates (default, dashboard, api-only, postgres), and four deploy targets (Docker, Vercel, Cloudflare Workers, LoopScale PaaS) all shipped. Public API surface stable.
- **Agent layer (`agents/` directory).** On the roadmap. The framework already ships the primitives (sessions, WebSockets, server actions, typed RPC) an agent surface needs; the dedicated `agents/` convention formalizes the wiring.
- **Documentation site.** On the roadmap. Today the README is the canonical reference; deep docs land with the dedicated site.
- **OpenAPI generation from Zod schemas.** On the roadmap.
- **More templates (auth-basic, stripe-saas).** On the roadmap.

## License

Apache-2.0 — see [LICENSE](LICENSE).

## Community

- Discord: https://discord.getloopscale.com/
- X: https://x.com/getloopscale
- LinkedIn: https://linkedin.com/company/getloopscale
