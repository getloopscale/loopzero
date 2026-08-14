# LoopZero

**Build the app your agent lives in.** Routing, auth, real-time, deploy — wired.

Part of the [LoopZero](https://getloopscale.com) family of products. LoopZero is the **web framework** layer — independent and self-contained, with **LoopScaleCloud** as its principal deploy target. See [the Ecosystem section](#ecosystem) for how it relates to its siblings.

[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](./LICENSE)
[![Status](https://img.shields.io/badge/status-beta-yellow?style=flat-square)](#status)
[![Tests](https://img.shields.io/badge/tests-717%20passing-brightgreen?style=flat-square)](#)
[![npm](https://img.shields.io/npm/v/loopzero?style=flat-square&label=loopzero)](https://www.npmjs.com/package/loopzero)
[![npm](https://img.shields.io/npm/v/@getloopscale/loopzero-http?style=flat-square&label=@getloopscale/loopzero-http)](https://www.npmjs.com/package/@getloopscale/loopzero-http)
[![npm](https://img.shields.io/npm/v/@getloopscale/loopzero-agents?style=flat-square&label=@getloopscale/loopzero-agents)](https://www.npmjs.com/package/@getloopscale/loopzero-agents)

## Quick Start

```bash
npx create-loopzero my-app
cd my-app
pnpm dev
```

## Your first agent in 5 minutes

1. Point LoopZero at an Anthropic model — set your key:

   ```bash
   export ANTHROPIC_API_KEY=sk-ant-...
   ```

2. Create an agent and send it a message. The canonical 6-line essence uses
   `throwOnError: true` so failures surface as exceptions you handle with
   `try`/`catch` — no status-code checking:

   ```ts
   import { Agent } from '@getloopscale/loopzero-sdk'

   const agent = await Agent.create({ model: 'claude-sonnet-4-6' })

   try {
     const result = await agent.send('Write a haiku about TypeScript.', { throwOnError: true })
     console.log(result.text)
   } catch (err) {
     console.error('agent failed:', err)
   }
   ```

That is the whole loop: create, send, read the text. Everything else —
streaming, tools, conversation history — is sugar over this.

## What You Get

- **Routes are just files** — `app/page.tsx` → `/`. Layouts, errors, loading, not-found — no config.
- **Route groups** — `app/(marketing)/pricing/page.tsx` → `/pricing`. Organize without affecting URLs.
- **APIs that validate themselves** — Zod schemas in, types out, end-to-end.
- **NestJS-style decorators** — `@Controller`, `@Get`, `@Post`, `@Body(Zod)`, `@UseGuards`, `@UseInterceptors`, `@UseFilters` for structured HTTP pipelines.
- **AI agents as first-class citizens** — `@Agent`, `@Tool`, `@Toolbox`, `@MainLoop` with SSE streaming, budget control, human-in-the-loop approval.
- **Convention over configuration** — `@Controller()` on `UsersController` infers `api/users`. `@Agent()` on `SupportAgent` infers name + route. Zero boilerplate.
- **Shared guards between HTTP and AI** — same `@UseGuards(AuthGuard)` protects controllers and agents. Same RBAC, one model.
- **Server actions without plumbing** — CSRF, validation, serialization handled.
- **Backend calls that compile** — import the route type, get request and response inferred.
- **Sessions that just work** — encrypted cookies, one helper to require a logged-in user.
- **WebSocket as a file** — drop a file in `server/ws/`, it's a real-time endpoint.
- **SDK is the only agent runtime** — `@getloopscale/loopzero-sdk` handles LLM calls, tool execution, conversation persistence. No reimplemented runners.
- **Ship to LoopScaleCloud** — managed runtime with hosted Postgres, Redis, secret rotation, audit log.
- **62 HTTP status codes** — `HttpStatus.OK`, `HttpStatus.TOO_MANY_REQUESTS`, etc.

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                        User Application                             │
│  app/           Frontend — file-based routing + route groups        │
│  server/        Backend — controllers, agents, toolboxes, routes    │
└─────────────────────────────────────────────────────────────────────┘
                              │
        ┌─────────────────────┼─────────────────────┐
        ▼                     ▼                     ▼
┌──────────────┐    ┌──────────────────┐    ┌──────────────┐
│  loopzero     │    │  @getloopscale/loopzero-http   │    │@getloopscale/loopzero-agents│
│  Framework   │    │  HTTP Pipeline   │    │  AI Pipeline  │
│  core/config │    │  16 decorators   │    │  15 decorators│
│  router/cli  │    │  395 tests       │    │  239 tests    │
└──────────────┘    └──────────────────┘    └──────────────┘
                              │                     │
                         Guards shared          @getloopscale/loopzero-sdk
                         (same @UseGuards)      Agent.create()
                                                Run.stream()
```

**Key design decisions:**
- HTTP and AI share **guards/policies**, but run through **distinct execution pipelines** (not the same middleware chain).
- `@UseInterceptors` and `@UseFilters` on agents emit explicit warnings — they are metadata-only in this version. Guards are the shared surface.
- `@Budget` on top-level agents is metadata-only; enforcement is active in `delegate()` sub-agent calls via clamping + mid-stream abort.
- `@Tool()` always requires explicit `name`, `description`, and `input` schema — no implicit tool exposure.

## HTTP Decorators (`@getloopscale/loopzero-http`)

NestJS-compatible decorator system with Web Standards (Request/Response, not node:http).

### Controllers

```typescript
import { Controller, Get, Post, Body, Param, UseGuards, HttpStatus } from '@getloopscale/loopzero-http'
import { z } from 'zod'

// Convention: @Controller() on UsersController → prefix "api/users"
@Controller()
@UseGuards(AuthGuard)
class UsersController {
  @Get()
  async list() {
    return { users: await db.users.findAll() }
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(@Body(z.object({ name: z.string(), email: z.string().email() })) body) {
    return db.users.create(body)
  }

  @Get(':id')
  async findOne(@Param('id') id: string) {
    return db.users.findById(id)
  }
}
```

### Pipeline

```typescript
// Guards — decide if the request enters
class AuthGuard {
  canActivate(ctx: ExecutionContext): boolean {
    return ctx.getRequest().headers.get('authorization') !== null
  }
}

// Interceptors — wrap the handler
class TimingInterceptor {
  async intercept(ctx, next) {
    const start = Date.now()
    const result = await next()
    ctx.getResponse().headers.set('X-Response-Time', `${Date.now() - start}ms`)
    return result
  }
}

// Exception Filters — transform errors into responses
class HttpErrorFilter {
  catch(error, ctx) {
    return new Response(JSON.stringify({ error: error.message }), { status: error.status ?? 500 })
  }
}
```

### Available Decorators (16)

| Category | Decorators |
|---|---|
| **Routing** | `@Controller`, `@Get`, `@Post`, `@Put`, `@Delete`, `@Patch` |
| **Parameters** | `@Body`, `@Param`, `@Query`, `@Headers` |
| **Response** | `@HttpCode` |
| **Pipeline** | `@UseGuards`, `@UseInterceptors`, `@UseFilters` |
| **Policies** | `@Roles`, `@Throttle` |

## AI Agents (`@getloopscale/loopzero-agents`)

Decorator-based agent definitions that compile to `@getloopscale/loopzero-sdk` runtime.

### Agent + Toolbox

```typescript
import { Agent, MainLoop, Tool, Toolbox } from '@getloopscale/loopzero-agents'
import { UseGuards } from '@getloopscale/loopzero-http'
import { z } from 'zod'

// Convention: @Agent() on SupportAgent → name "support", route "/api/agents/support"
@Agent()
@UseGuards(AuthGuard)
class SupportAgent {
  @MainLoop({ strategy: 'react', maxIterations: 8 })
  async run() {}
}

// Convention: @Toolbox() on TicketTools → namespace "ticket"
@Toolbox()
class TicketTools {
  @Tool({
    name: 'search_tickets',
    description: 'Search support tickets by keyword',
    input: z.object({ query: z.string(), status: z.enum(['open', 'closed']).optional() }),
  })
  async searchTickets(input: { query: string; status?: string }) {
    return JSON.stringify(await db.tickets.search(input.query, input.status))
  }

  @Tool({
    name: 'close_ticket',
    description: 'Close a ticket by ID',
    input: z.object({ ticketId: z.string() }),
    risk: 'medium',
  })
  @RequiresApproval({ reason: 'Closing a ticket affects customer workflow' })
  async closeTicket(input: { ticketId: string }) {
    await db.tickets.close(input.ticketId)
    return `Ticket ${input.ticketId} closed`
  }
}
```

### Available Decorators (15)

| Category | Decorators |
|---|---|
| **Definition** | `@Agent`, `@Tool`, `@Toolbox`, `@MainLoop` |
| **Model** | `@Model`, `@SubAgents`, `@Gateway` |
| **Policies** | `@Budget`, `@RequiresApproval` |
| **Lifecycle** | `@Memory`, `@Checkpoint`, `@Hook` |
| **Security** | `@Sandbox` (path traversal, command injection, null byte rejection) |
| **Observability** | `@Trace`, `@Audit` |

### Agent Stream Events (14 types)

```
run_started → text_delta → tool_call → tool_result → thinking →
iteration → approval_required → artifact_start → artifact_chunk →
state_update → checkpoint_saved → file_edit → error → done
```

### Multi-Agent Orchestration

```typescript
import { delegate } from '@getloopscale/loopzero-agents/bridge'

const result = await delegate(ResearchAgent, 'Find papers on RAG', {
  apiKey: process.env.API_KEY,
  budget: 0.50,                    // USD cap
  parentBudgetRemaining: 1.00,     // Clamped to min(budget, parent)
  parentTools: compiledTools,       // Inherited tools
})
// result: { response, toolCalls, cost, tokens }
```

Budget enforcement: clamping at delegation + mid-stream abort on exceed.

## Decorator Support Matrix (Agents)

| Decorator | Agent support | Notes |
|---|---|---|
| `@UseGuards` | **enforced** | Same as HTTP — shared execution |
| `@UseInterceptors` | metadata-only | Warning `LOOPZERO_AGENT_INTERCEPTOR_METADATA_ONLY` |
| `@UseFilters` | metadata-only | Warning `LOOPZERO_AGENT_FILTER_METADATA_ONLY` |
| `@Budget` (top-level) | metadata-only | Warning `LOOPZERO_AGENT_BUDGET_TOP_LEVEL_METADATA_ONLY` |
| `@Budget` (delegate) | **enforced** | Clamping + mid-stream abort |
| `@RequiresApproval` | **enforced** | Human-in-the-loop |

## Convention Naming

Rails-style inference from class names — zero boilerplate for common patterns.

```typescript
@Controller()
class UsersController {}        // → prefix: "api/users"
class UserOrdersController {}   // → prefix: "api/user-orders"

@Agent()
class SupportAgent {}           // → name: "support", route: "/api/agents/support"
class CodeReviewAgent {}        // → name: "code-review", route: "/api/agents/code-review"

@Toolbox()
class ProjectTools {}           // → namespace: "project"
class BillingTools {}           // → namespace: "billing"
```

**Explicit always overrides inferred.** Pass arguments to any decorator to override.

**Safety rule:** Convention naming applies to routing (HTTP) and namespace (toolbox) — never to tool capabilities. `@Tool()` always requires explicit `name`, `description`, and `input` schema.

---

## How it works

The rest of this README is the technical surface. Vocabulary shifts here on purpose — `route()`, `websocket()`, `loopZeroFetch`, and friends earn their keep below.

## Project Structure

```
my-app/
├── app/                       # Pages — file-based routing
│   ├── page.tsx               # /
│   ├── layout.tsx             # Root layout
│   ├── (marketing)/           # Route group (not in URL)
│   │   └── pricing/page.tsx   # /pricing
│   └── dashboard/
│       └── page.tsx           # /dashboard
├── server/                    # Backend — explicit and typed
│   ├── controllers/           # @Controller classes
│   ├── agents/                # @Agent classes
│   ├── toolboxes/             # @Toolbox classes
│   ├── guards/                # Shared guards
│   ├── interceptors/          # HTTP interceptors
│   ├── filters/               # Exception filters
│   ├── routes/                # API routes (route() builder)
│   ├── actions/               # Server actions (action() builder)
│   ├── ws/                    # WebSocket endpoints
│   ├── middleware.ts           # Request middleware
│   ├── context.ts             # Request context factory
│   └── index.ts               # Single registration point
├── loopzero.config.ts              # Framework config
└── package.json
```

## Server Routes

```typescript
// server/routes/users.ts
import { route } from 'loopzero/server'
import { z } from 'zod'

export const GET = route()
  .query(z.object({ search: z.string().optional() }))
  .handler(({ query }) => ({ users: [{ name: 'Alice' }], search: query.search }))
  .build()

export const POST = route()
  .body(z.object({ name: z.string().min(1), email: z.string().email() }))
  .status(201)
  .handler(({ body }) => ({ id: crypto.randomUUID(), ...body }))
  .build()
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
import { createSessionManager, requireAuth, route } from 'loopzero/server'

const auth = createSessionManager<{ userId: string }>({
  secret: process.env.SESSION_SECRET!, // min 32 chars
})

export const GET = route()
  .handler(({ ctx }) => {
    requireAuth(ctx.user) // throws 401 if null, narrows type
    return { userId: ctx.user.userId }
  })
  .build()
```

## WebSocket

```typescript
// server/ws/chat.ts → ws://localhost:3000/ws/chat
import { websocket } from 'loopzero/server'

export default websocket()
  .onOpen((ws) => ws.send('connected'))
  .onMessage((ws, data) => ws.send(`echo: ${data}`))
  .build()
```

## CLI

```bash
loopzero dev                              # Dev server with HMR
loopzero build                            # Production build
loopzero start                            # Production server
loopzero generate route users             # Scaffold API route
loopzero generate controller products     # Scaffold @Controller
loopzero generate agent support           # Scaffold @Agent
loopzero generate toolbox billing         # Scaffold @Toolbox
loopzero generate page dashboard          # Scaffold page
loopzero generate action create-user      # Scaffold action
loopzero generate ws notifications        # Scaffold WebSocket
loopzero routes                           # List all endpoints
loopzero docker                           # Generate Dockerfile
loopzero check                            # Typecheck + scan
```

## Configuration

```typescript
// loopzero.config.ts
import { config } from 'loopzero'

export default config()
  .port(3000)
  .ssr(false)
  // Named setters exist for the common keys; `.set()` carries anything else.
  .set({ rateLimit: { windowMs: 60_000, max: 100 } })
  .build()
```

## Built With

| Layer | Technology |
|---|---|
| Bundler + Dev Server | Vite 6 |
| UI Framework | React 19 |
| Type Validation | Zod 4 |
| Build | tsup |
| Testing | Vitest + Playwright |
| Agent Runtime | @getloopscale/loopzero-sdk |

## Packages

### LoopZero (this repo)

| Package | Version | Description |
|---|---|---|
| [`loopzero`](https://www.npmjs.com/package/loopzero) | 0.15.1 | Framework core — routing, server, CLI, config, adapters, the `agents/*.ts` surface + HITL/checkpoint harness + `loopzero agent` terminal |
| [`@getloopscale/loopzero-http`](https://www.npmjs.com/package/@getloopscale/loopzero-http) | 0.5.4 | NestJS-style HTTP decorators + pipeline |
| [`@getloopscale/loopzero-agents`](https://www.npmjs.com/package/@getloopscale/loopzero-agents) | 0.30.1 | AI agent decorators + SDK adapter (`defineAgent`, `@HumanInTheLoop`, `@Checkpoint`) |
| [`create-loopzero`](https://www.npmjs.com/package/create-loopzero) | 1.0.16 | Project scaffolding CLI |

### SDK (agent runtime — sibling repo)

| Package | Version | Description |
|---|---|---|
| [`@getloopscale/loopzero-sdk`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk) | 2.18.1 | Agent runtime — `Agent.create()`, `Run.stream()`, providers, persistence (`>= 2.13.0` required by `@getloopscale/loopzero-agents`) |
| [`@getloopscale/loopzero-sdk-tools`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk-tools) | 0.1.0 | Tool definition helpers for SDK agents |
| [`@getloopscale/loopzero-sdk-budget`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk-budget) | 0.1.0 | Cost tracking + budget enforcement for agent runs |
| [`@getloopscale/loopzero-sdk-cache`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk-cache) | 0.1.0 | Response caching layer for agent calls |
| [`@getloopscale/loopzero-sdk-memory`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk-memory) | 0.1.0 | Persistent memory for agent conversations |
| [`@getloopscale/loopzero-sdk-handoff`](https://www.npmjs.com/package/@getloopscale/loopzero-sdk-handoff) | 0.1.0 | Agent-to-agent handoff protocol |
| [`@getloopscale/loopzero-codemod-sdk-2-0`](https://www.npmjs.com/package/@getloopscale/loopzero-codemod-sdk-2-0) | 1.0.0 | ~~Codemod for SDK v1 → v2 migration~~ — **DEPRECATED/archived** (abandoned `@getloopscale/loopzero-sdk-core` rename that never shipped; do not use) |

### Auth providers (sibling repo)

| Package | Version | Description |
|---|---|---|
| [`@getloopscale/loopzero-auth-github`](https://www.npmjs.com/package/@getloopscale/loopzero-auth-github) | 0.1.0 | GitHub OAuth provider |
| [`@getloopscale/loopzero-auth-google`](https://www.npmjs.com/package/@getloopscale/loopzero-auth-google) | 0.1.0 | Google OAuth provider |
| [`@getloopscale/loopzero-auth-magic-link`](https://www.npmjs.com/package/@getloopscale/loopzero-auth-magic-link) | 0.1.0 | Passwordless magic link auth |

### Plugins (sibling repo)

| Package | Version | Description |
|---|---|---|
| [`@getloopscale/loopzero-plugin-canvas`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-canvas) | 0.3.0 | Canvas/whiteboard UI plugin |
| [`@getloopscale/loopzero-plugin-copilot`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-copilot) | 0.1.0 | In-app AI copilot assistant |
| [`@getloopscale/loopzero-plugin-db-drizzle`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-db-drizzle) | 0.1.0 | Drizzle ORM integration |
| [`@getloopscale/loopzero-plugin-email`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-email) | 0.1.0 | Transactional email (Resend/SendGrid) |
| [`@getloopscale/loopzero-plugin-forms`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-forms) | 0.1.2 | Form builder + validation |
| [`@getloopscale/loopzero-plugin-payments`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-payments) | 0.1.0 | Stripe payments integration |
| [`@getloopscale/loopzero-plugin-realtime`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-realtime) | 0.1.0 | Real-time subscriptions (WebSocket/SSE) |
| [`@getloopscale/loopzero-plugin-voice`](https://www.npmjs.com/package/@getloopscale/loopzero-plugin-voice) | 0.7.0 | Voice/audio agent interface |

### Gateways (messaging channels — sibling repo)

| Package | Version | Description |
|---|---|---|
| [`@getloopscale/loopzero-gateway-sms`](https://www.npmjs.com/package/@getloopscale/loopzero-gateway-sms) | 0.1.0 | SMS gateway (Twilio/Vonage) |
| [`@getloopscale/loopzero-gateway-line`](https://www.npmjs.com/package/@getloopscale/loopzero-gateway-line) | 0.1.0 | LINE messaging gateway |
| [`@getloopscale/loopzero-gateway-matrix`](https://www.npmjs.com/package/@getloopscale/loopzero-gateway-matrix) | 0.1.0 | Matrix protocol gateway |
| [`@getloopscale/loopzero-gateway-mattermost`](https://www.npmjs.com/package/@getloopscale/loopzero-gateway-mattermost) | 0.1.0 | Mattermost gateway |

## Ecosystem

LoopZero sits inside the [`LoopZero`](https://getloopscale.com) product family. It is **self-contained** — builds, ships, and runs without any sibling project. The ecosystem spans **27 published npm packages** across multiple repos.

| Sibling | Direction | How it relates | Status |
|---------|-----------|----------------|:------:|
| **`@getloopscale/loopzero-sdk` v2.0.1** — agent runtime | LoopZero ← sibling | SDK is the **only** agent runtime (rule: INQUEBRAVEL). `Agent.create()`, `Run.stream()`, `defineTool()`. 6 sub-packages (tools, budget, cache, memory, handoff, codemod). | ✅ Wired |
| **`@getloopscale/loopzero-auth-*`** — auth providers | LoopZero ← sibling | GitHub, Google OAuth + magic link. Each is an independent npm package. | ✅ Published |
| **`@getloopscale/loopzero-plugin-*`** — 8 plugins | LoopZero → sibling | canvas, copilot, db-drizzle, email, forms, payments, realtime, voice. Apps install explicitly. | ✅ Published |
| **`@getloopscale/loopzero-gateway-*`** — 4 gateways | LoopZero ← sibling | SMS, LINE, Matrix, Mattermost. Each is an independent npm package. | ✅ Published |
| **`@getloopscale/loopzero-ui`** — AI-native React component library | LoopZero ← sibling | Chat + agent surfaces (ChatMessage, ChatThread, AgentEvent, ToolCallCard, DiffViewer), theme system. Generic primitives moved to `@getloopscale/ui`. Auto-injected when detected. npm dep, not workspace link. | ✅ Wired |
| **LoopScaleCloud** — managed platform | LoopZero → sibling | **Principal deploy target.** Thin validator adapter shipped. K8s emission lives in LoopScaleCloud (Go). | ✅ Adapter shipped |

## Status

- **717 tests passing** across the decorator + scaffolder suites (395 `@getloopscale/loopzero-http` + 239 `@getloopscale/loopzero-agents` + 77 `create-loopzero` + 6 E2E), in addition to the `loopzero` framework suite (`tests/`). Zero lint errors, zero typecheck errors.
- **31 decorators** (16 HTTP + 15 agent) with convention naming inference.
- **14 agent stream event types** with discriminated union.
- **27 npm packages published** across the LoopScale ecosystem (4 core + 7 SDK + 3 auth + 8 plugins + 4 gateways + 1 codemod).
- **13 system design guardrails** enforced on every interaction (G1-G13 including YAGNI, DRY, Feature Creep).
- **Real E2E tests** — scaffold → install → dev server → HTTP request → 200 response.
- **SDK integration complete** — all agent execution flows through `@getloopscale/loopzero-sdk` v2.0.1.
- **LoopScaleCloud adapter shipped** — thin validator that bundles + uploads `services.json`.
- **Honest warnings** — `@UseInterceptors`, `@UseFilters`, `@Budget` on agents emit stable warning codes when enforcement is metadata-only.

## License

Apache-2.0 — see [LICENSE](LICENSE).

## Community

- Discord: https://discord.getloopscale.com/
- X: https://x.com/getloopscale
- LinkedIn: https://linkedin.com/company/getloopscale
