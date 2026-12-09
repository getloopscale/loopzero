# LoopZero guide

The reference that used to open the README: architecture, project structure and each surface of the framework. For a first run, start at the [README](../README.md).

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                        User Application                             │
│  app/           Frontend — file-based routing + route groups        │
│  agents/        Agents — one file per agent, plus tools/ prompts/   │
│  server/        Backend — routes, actions, controllers, ws          │
└─────────────────────────────────────────────────────────────────────┘
                              │
    ┌───────────────┬──────┴────────┬─────────────────┐
    ▼               ▼               ▼                 ▼
┌────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
│  loopzero   │ │loopzero-http │ │loopzero-agents│ │loopzero-presenter│
│  router    │ │ decorators   │ │ AgentBuilder  │ │ one event,       │
│  server    │ │ pipeline     │ │ compiler      │ │ N surfaces:      │
│  vite+cli  │ │ typed client │ │ guardrails    │ │ web·term·json    │
└────────────┘ └──────────────┘ └───────┬──────┘ └──────────────────┘
                                        ▼
                                  loopzero-sdk
                                  Agent.create()
                                  the only runtime
```

**Key design decisions:**

- HTTP and AI run through **distinct execution pipelines** — not the same middleware chain. A file-based agent is gated in its own chain, with `.approval()`, `.guardrail()` and `.hooks()`. Guards become shared only where the two surfaces meet: an agent bound to a controller property with `@Expose` is served through the controller's dispatch, so the controller's `@UseGuards` protects it (interceptors do not run on that path).
- **Agent authoring is builder-only.** The `@Agent` / `@Tool` / `@Toolbox` / `@MainLoop` decorators were removed from the public API — one authoring surface rather than two grammars that must be kept in step, and a decorator path that could drift from the builder without a compile error saying so (`CHANGELOG.md`, the `builder-only-authoring-api` entries); their implementations remain internal, read by the compiler. `AgentBuilder.create()` and `tool()` are the single authoring surface.
- `loopzero-sdk` is the **only** agent runtime. LoopZero compiles definitions and owns the surface; the SDK owns the loop, the providers, and conversation persistence.
- A tool always requires an explicit name, description, and input schema — no implicit capability exposure.

## Project Structure

```
my-app/
├── agents/                    # The agent, and what composes it
│   ├── chat.ts                #   → POST /api/agents/chat, useAgent('/api/agents/chat')
│   ├── prompts/               #   system prompts / personas
│   ├── tools/                 #   tools the agent can call
│   └── skills/                #   procedures the model loads on demand
├── app/                       # Pages — file-based routing + route groups
│   ├── page.tsx               #   /
│   ├── layout.tsx             #   root layout
│   ├── (marketing)/           #   route group (not in the URL)
│   │   └── pricing/page.tsx   #   /pricing
│   ├── components/            #   presentational UI (never routes)
│   ├── hooks/                 #   custom hooks — where state lives
│   └── lib/                   #   app modules / config
├── server/                    # Backend — explicit and typed
│   ├── routes/                #   API routes (route() builder)
│   ├── actions/               #   server actions (action() builder)
│   ├── controllers/           #   @Controller classes
│   ├── middleware/            #   request middleware (alphabetical; use 01-, 02- prefixes)
│   ├── ws/                    #   WebSocket endpoints
│   └── context.ts             #   createContext() — what every handler sees as `ctx`
├── shared/                    # Code imported by more than one layer
├── loopzero.config.ts             # Framework config
└── package.json
```

The sub-folders under `agents/` are **semantic, not routes**. Thirteen names are reserved
as composition concerns — `tools skills prompts lib hooks channels connections subagents
schedules sandbox workflows evals memory` — so `agents/tools/weather.ts` never becomes a
phantom `/api/agents/tools/weather` endpoint. An agent that outgrows one file becomes a
folder instead: `agents/<name>/index.ts` with its own `tools/` and `prompts/` beside it.

Same idea in `app/`: a folder is a route only when it holds a
`page`/`layout`/`loading`/`error`/`not-found` file, so `components/`, `hooks/` and `lib/`
sit next to the routes without becoming any.

## Agents (`loopzero-agents`)

### The builder

Every link returns a new builder type, so what you have set is visible to the compiler.

| Group | Methods |
|---|---|
| **Contract** | `.input(schema)`, `.model(id)`, `.system(prompt)`, `.reasoningEffort(effort)`, `.context(value)` |
| **Capabilities** | `.tool(t)`, `.tools([...])`, `.skills(selection)`, `.mcp(servers)`, `.plugins([...])` |
| **Policy** | `.approval(tool, options)`, `.approvals(map)`, `.guardrail(g)`, `.guardrails([...])`, `.hooks(map)` |
| **State** | `.memory(settings)`, `.settingSources(selection)` |
| **Composition** | `.use(preset)`, `.when(condition, apply)`, `.build()` |

`.use(preset)` applies a reusable sub-chain and carries its type-state through;
`.when(cond, apply)` skips a link mid-chain without collapsing what came before.

### Guardrails

Pluggable input/output guards that run at the framework boundary, before the SDK:

```ts
import { promptInjectionDetector, piiDetector, costGuard } from 'loopzero-agents'

AgentBuilder.create()
  .model('openrouter/openai/gpt-4o-mini')
  .guardrails([promptInjectionDetector(), piiDetector(), costGuard({ maxTokens: 100_000 })])
  .build()
```

Also shipped: `unicodeNormalizer`, `outputModeration`, and `moderateOutputStream`
for streaming responses.

### Stream events

A discriminated union of 18 variants, opened by `run_started` and closed by `done` or `error`:

| Group | Variants |
|---|---|
| Output | `text_delta`, `thinking`, `artifact_start`, `artifact_chunk` |
| Tools | `partial_tool_call`, `tool_call`, `tool_result`, `shell_output`, `file_edit` |
| Control | `run_started`, `iteration`, `task_progress`, `state_update`, `checkpoint_saved` |
| Human | `approval_required`, `input_requested` |
| Terminal | `done`, `error` |

Type guards ship with the union: `isTextDelta`, `isToolCall`, `isPartialToolCall`,
`isToolResult`, `isApprovalRequired`, `isDone`, `isError`.

### Multi-agent delegation

```typescript
import { delegate } from 'loopzero-agents/bridge'

const result = await delegate(
  { name: 'research', compiled: compiledResearchAgent },
  'Find papers on RAG',
  {
    apiKey: process.env.API_KEY,
    budget: 0.5,                  // USD cap for this delegation
    parentBudgetRemaining: 1.0,   // clamped to min(budget, parent)
    parentTools: compiledTools,   // inherited tools (sub-agent wins on collision)
    parentHooks,                  // the member runs under the parent's authority
  },
)
```

Budget is clamped at delegation and enforced mid-stream; each delegation gets an
isolated session.

## HTTP Decorators (`loopzero-http`)

NestJS-compatible decorator system on Web Standards (`Request`/`Response`, not `node:http`).

```typescript
import { Controller, Get, Post, Body, Param, UseGuards, HttpCode, HttpStatus } from 'loopzero-http'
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

Every route declares who may call it — `@UseGuards(...)` names who decides, `@Public()` says it is
open on purpose. A route that declares neither is refused with 403 rather than served, and
`loopzero build` fails on it first. `loopzero/server/auth` ships `Authenticated(sessions)` for the
commonest answer, so "any signed-in caller" is not a guard each app writes by hand, and
`loopzero/server/rate-limit` ships `RateLimited({ max, windowMs })` for the second commonest —
a caller over budget gets `429` with `Retry-After` and the remaining budget, which is the answer a
boolean guard cannot give:

```typescript
import { RateLimited } from 'loopzero/server/rate-limit'

@Post('transcribe')
@UseGuards(Authenticated(sessions), RateLimited({ max: 20, windowMs: 60_000 }))
transcribe(@Body(schema) body) { ... }
```

### Pipeline

`middleware → guards → interceptors → handler`, with filters catching what escapes.

```typescript
import { HttpException } from 'loopzero-http'
import type { ArgumentsHost, CanActivate, ExecutionContext, Interceptor } from 'loopzero-http'

// Guards — decide whether the request enters. `false` answers 403; throw an HttpException when
// the refusal needs its own status or headers (429 + Retry-After, 401 + WWW-Authenticate).
class AuthGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    return ctx.getRequest().headers.get('authorization') !== null
  }
}

// Interceptors — wrap the handler call. Skip `next()` and the handler never runs.
class TimingInterceptor implements Interceptor {
  async intercept(request: Request, next: () => Promise<unknown>): Promise<unknown> {
    const start = Date.now()
    const result = await next()
    console.log(`${request.method} ${request.url} — ${Date.now() - start}ms`)
    return result
  }
}

// Exception filters — turn what was thrown into a Response.
class HttpErrorFilter {
  catch(error: unknown, host: ArgumentsHost): Response {
    const status = error instanceof HttpException ? error.statusCode : 500
    return Response.json({ error: String(error), path: host.getRequest().url }, { status })
  }
}
```

An `ExecutionContext` carries `getRequest()`, `getUrl()`, `getClass()` and `getMethodName()` —
enough for a guard to decide, and no response to mutate before there is one.

### Available decorators

| Category | Decorators |
|---|---|
| **Routing** | `@Controller`, `@Get`, `@Post`, `@Put`, `@Patch`, `@Delete`, `@Options`, `@Head`, `@All` |
| **Parameters** | `@Body`, `@Param`, `@Query`, `@Headers`, `@Session`, `@Req`, `@Res`, `@Ip`, `@HostParam` |
| **Response** | `@HttpCode`, `@Header`, `@Redirect` |
| **Pipeline** | `@UseGuards`, `@UseInterceptors`, `@UseFilters`, `@Catch` |
| **Policies** | `@Throttle`, `@SkipThrottle` |
| **Metadata** | `@SetMetadata`, `createDecorator` + `Reflector` |
| **Agents** | `@Expose` (bind a built agent to a controller property) |

`createDecorator` is how you build your own: `const Roles = createDecorator<string[]>()`,
then read it back in a guard with `reflector.get(Roles, handler)`.

`@Expose` is where the HTTP and AI surfaces meet. It binds an agent built in
`agents/<name>.ts` to a controller property, serving it at `POST <prefix>/<property>`
through `mountAgent` — the one runtime, never a parallel one. The exposure, its route
and its auth then sit in a single code review:

```typescript
import { Controller, Expose, UseGuards } from 'loopzero-http'

import supportAgent from '../../agents/support.js'

@Controller('api/agents')
@UseGuards(AuthGuard)
class AgentsController {
  @Expose(supportAgent)
  support!: unknown // → POST /api/agents/support, behind AuthGuard
}
```

Guards run on that route (`middleware → guards → handler`); interceptors do not,
because the dispatcher delegates straight to the agent runtime.

`HttpStatus` carries the 30 status codes the framework actually uses —
`HttpStatus.OK`, `HttpStatus.CREATED`, `HttpStatus.TOO_MANY_REQUESTS`, and so on.

### `.plugins([...])` is not `loopzero-plugin-*`

Two unrelated things wear the word, and both appear in this README:

| | What it is | Where it goes |
|---|---|---|
| `loopzero-plugin-canvas`, `loopzero-auth-github`, … | **framework** plugins — routes, UI, devtools, CLI verbs | installed in the app, declared in its config |
| `.plugins([...])` on the builder | **SDK** plugins — `PermissionPlugin`, `Handoff` — they extend the agent | passed through to `Agent.create` |

Installing `loopzero-plugin-payments` does nothing for an agent; passing `PermissionPlugin` does
nothing for a route. The SDK's own option additionally has two mutually exclusive forms — see
[`loopzero-sdk`'s README](https://github.com/getloopscale/loopzero-sdk#three-things-are-called-plugin).

## Server Routes

```typescript
// server/routes/users.ts
import { route } from 'loopzero/server/define'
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

`.params(schema)` types the path params, `.response(schema)` validates the return at
runtime, and `.csrf(false)` opts a webhook or OAuth callback out of CSRF enforcement.
`.build()` is a compile error before `.handler()`.

## Typed Client

```typescript
import { loopZeroFetch } from 'loopzero/client'
import type { GET } from '../../server/routes/users'

const data = await loopZeroFetch<typeof GET>('/api/users', {
  query: { search: 'alice' }
})
// data is typed as { users: { name: string }[] }
```

`loopzero/client` also ships `Link` (with route prefetch), `Metadata`, `Image`,
`useAgent`, and the `loopzero/react-query` adapter.

### Navigation

`Link` prefetches the route it points at. The strategy decides how many requests
that costs, so it is stated here rather than left to be discovered in a network
panel — for a viewport holding **N** prefetchable links:

| `prefetch` | Requests | When they fire |
|---|---|---|
| `intent` *(default)* | one per link the reader hovers or focuses | ~200 ms before a click, so a click that never happens still cost a request |
| `viewport` | **N** — every link visible | as each link enters the viewport |
| `none` | zero | never |

Each URL is fetched at most once per session, so a second hover over the same
link is free. `viewport` on a long index page is the case worth thinking about:
it is the fastest option for the reader and the only one whose cost scales with
the page rather than with what the reader does.

Scroll position is restored on back navigation. The router mounts restoration at
the root, and the document needs no application code.

**An element that scrolls has to say so.** A layout that scrolls an inner element
instead of the document — `h-full` with `overflow-hidden` on a wrapper, which is
what the default scaffold ships — leaves the document with no offset to save, and
browsers and react-router alike restore only the document. Mark the element and
its offset is restored too:

```tsx
<main data-loopzero-scroll="main" className="overflow-y-auto">…</main>
```

The attribute's value is the id, so a page with two scrollers stays unambiguous.
It is declared rather than detected on purpose: walking the DOM for
`overflow: auto` picks one container silently, and picks a different one as the
layout changes. Measured in a browser on 2026-08-22, before this existed: the
offset of an inner container was not restored across a back navigation.

## Auth

```typescript
import { createSessionManager, requireAuth } from 'loopzero/server/auth'
import { route } from 'loopzero/server/define'

const auth = createSessionManager<{ userId: string }>({
  secret: process.env.SESSION_SECRET!, // min 32 chars; pass an array to rotate keys
})

export const GET = route()
  .handler(({ ctx }) => {
    requireAuth(ctx.user) // throws AuthRequiredError (401) if null, narrows the type
    return { userId: ctx.user.userId }
  })
  .build()
```

`ctx` is whatever `server/context.ts` returns from `createContext({ request, response })` —
that factory is what puts `user` there, and its return type is the `ctx` every handler sees.

Cookies are encrypted and `httpOnly`. The array form of `secret` (max 5) enables
dual-key rotation: encryption always uses the newest, decryption walks the list and
transparently re-encrypts on a hit against an older key.

## WebSocket

```typescript
// server/ws/chat.ts → ws://localhost:3000/ws/chat
import { websocket } from 'loopzero/server/define'

export default websocket()
  .onOpen((ws) => ws.send('connected'))
  .onMessage((ws, data) => ws.send(`echo: ${data}`))
  .build()
```

`.onClose()` and `.onError()` complete the surface.

## CLI

```bash
loopzero dev                              # Dev server with HMR (--crons also schedules crons, --no-daemons skips daemons)
loopzero build                            # Production build (--target <adapter>)
loopzero start                            # Production server (serves the last build)
loopzero preview                          # Build, then serve it — one step
loopzero generate page dashboard          # Scaffold a page
loopzero generate route users             # Scaffold an API route
loopzero generate agent support           # Scaffold an agent
loopzero generate resource posts title:string  # Scaffold a full resource (name:type fields)
loopzero agent support "hello"            # Run an agent in the terminal (stream + approvals)
loopzero agent sessions gc                # Collect old transcripts (dry run unless --apply)
loopzero mcp support                      # Serve an agent as an MCP server over stdio
loopzero routes                           # List all routes, actions and WebSocket endpoints
loopzero check                            # Typecheck + scan (+ eslint)
loopzero doctor                           # Report the resolved state of the installation
loopzero info                             # Print environment info
loopzero openapi                          # Emit openapi.json from route schemas
loopzero db generate                      # Write SQL migration files from the Drizzle schema
loopzero db migrate                       # Apply them (drizzle-kit migrate); `db push` diffs without files
loopzero db studio [--host h] [--port p]  # drizzle-kit studio (reads drizzle.config.ts)
loopzero db check                         # drizzle-kit check (reads drizzle.config.ts)
loopzero db seed                          # Run <serverDir>/db/seed.ts
loopzero db reset --force                 # Run <serverDir>/db/reset.ts (destructive; you write the script)
loopzero migrate router                   # One-shot convention migrations
loopzero add <package>                    # Install a known adapter or plugin (whitelist-only)
loopzero docker                           # Generate a production Dockerfile
```

`loopzero generate` also knows `action`, `ws`, `controller`, `toolbox`, `workflow`,
`eval`, `sandbox`, `schedule`, and `memory`.

## Configuration

```typescript
// loopzero.config.ts
import { config } from 'loopzero'

export default config()
  .port(3000)
  .ssr(false)
  // Named setters: name, port, host, allowedHosts, ssr, appDir, serverDir, agentsDir, distDir.
  // `.set()` carries anything else.
  .set({ rateLimit: { windowMs: 60_000, max: 100 } })
  .build()
```

Defaults: `appDir: 'app'`, `serverDir: 'server'`, `agentsDir: 'agents'`.

### Reaching the dev server through a tunnel

Developing against a webhook platform means the platform has to reach your machine, which means a
tunnel or a reverse proxy — and a `Host` header the dev server refuses by default. `allowedHosts` is
what allows it:

```typescript
export default config()
  .allowedHosts(['.trycloudflare.com']) // a leading dot covers the subdomains too
  .build()
```

`host()` is a different setting and does not help here: it is the bind address, and the request is
refused by hostname rather than by interface. Pass `true` when the tunnel mints a fresh random
hostname per run — it turns the check off, including the DNS-rebinding protection it provides, so
prefer the list whenever the hostname is knowable. Dev only; `loopzero start` has no such check.

## Deploy

`loopzero build --target <name>` selects the adapter:

| Target | Notes |
|---|---|
| `node` | Default — a self-contained Node server |
| `loopscale-cloud` | **Principal target.** Validates `.loopzero/services.json` and prepares the bundle; LoopScaleCloud emits the K8s manifests on its side |
| `vercel`, `netlify`, `cloudflare` | Platform adapters |
| `bun`, `deno-deploy`, `aws-lambda` | Alternative runtimes |
| `static` | Prerendered output |

In a container, `loopzero start` has to be process 1, or run under an init. `docker stop` signals process 1 only, and npm, npx, pnpm, yarn and a shell-form `CMD` keep SIGTERM to themselves, so the job in progress is killed instead of drained. The Dockerfile `loopzero docker` writes already runs `CMD ["./node_modules/.bin/loopzero", "start"]`; for one you write yourself, do the same or add `init: true` to the compose service. `loopzero start` prints a warning when it is not.

Step by step, with the traps a green build does not show: [`docs/wiki/sops/cloudflare-deploy.md`](./wiki/sops/cloudflare-deploy.md). Five defects sat between that build and a URL that answered, and three of them are invisible to `wrangler deploy --dry-run`.

## Built With

| Layer | Technology |
|---|---|
| Bundler + Dev Server | Vite 6 |
| UI Framework | React 19 |
| Routing (client) | react-router 7 |
| Type Validation | Zod 4 |
| Build | tsup |
| Testing | Vitest 4 (unit, integration, type-level) |
| Agent Runtime | `loopzero-sdk` |
