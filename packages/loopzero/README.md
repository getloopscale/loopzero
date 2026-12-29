# `loopzero`

**Build the app your agent lives in.** Routing, auth, real-time, deploy — wired.

This is the framework core: the file-based router, the server surfaces, the Vite plugin, the CLI,
the deploy adapters and the devtools. The agent pipeline lives in
[`loopzero-agents`](https://www.npmjs.com/package/loopzero-agents), the decorator pipeline in
[`loopzero-http`](https://www.npmjs.com/package/loopzero-http), and the runtime in
[`loopzero-sdk`](https://www.npmjs.com/package/loopzero-sdk) — LoopZero compiles and serves; the SDK
runs the agent.

Full documentation, examples and the changelog live in the
[repository](https://github.com/getloopscale/loopzero#readme).

## Install

Scaffold rather than install by hand — the app layout is a convention the framework reads:

```bash
npx create-loopzero my-app
cd my-app
pnpm dev
```

Node `>= 22.19.0`. Peers: `react`, `react-dom`, `react-router`, `zod`, and — where you use them —
`loopzero-sdk`, `loopzero-ui`, `loopzero-studio`, `ws`, `db0`, `unstorage`.

## The conventions

| Put a file here | Get |
|---|---|
| `app/page.tsx` | the `/` route (`layout` · `loading` · `error` · `not-found` beside it) |
| `app/(group)/pricing/page.tsx` | `/pricing` — the group organizes without entering the URL |
| `agents/support.ts` | `POST /api/agents/support`, bound on the client by `useAgent` |
| `server/routes/users.ts` | `/api/users`, one export per HTTP verb |
| `server/actions/*.ts` | server actions, with CSRF and validation handled |
| `server/controllers/*.ts` | `@Controller` classes |
| `server/ws/chat.ts` | `ws://…/ws/chat` |
| `server/middleware/01-cors.ts` | request middleware, in filename order |

### `next` is supported on one of the two paths

A middleware receives `(request, context, next)`. What `next` does depends on which runner is
executing it, and the two differ today:

| path | `next` |
|---|---|
| `executeWebRequest` — the Web runner | runs the rest of the chain **and the route**, so code after `await next()` observes the route's response |
| `server/middleware/*.ts` — the file-scan runner | **refuses.** It runs BEFORE routing, so there is no downstream to await |

The file-scan path throws `MiddlewareNextUnavailableError`, naming the alternative. It used to
accept the call and continue silently, which meant the code after `await next()` never ran and
nothing said so.

**This is a real limitation, not a bug being hidden.** Closing it means either folding the
file-scan path so the chain wraps the route, or retiring this contract for a single one; both are
large and the choice is open.

Write a `server/middleware/*.ts` middleware that returns a `Response` to answer the request, or
returns nothing to continue. Use the Web path when you need code to run after the route.

## Posting a file to a server action

An action reads `multipart/form-data` through its Zod schema. `objectToFormData` (from `loopzero/client`) is
the matching encoder: dot paths for nested objects, a repeated key for arrays, `'true'`/`'false'` for booleans.

```ts
import { objectToFormData } from 'loopzero/client'
import { z } from 'zod'

// server/actions/profile.ts — served at /api/__actions/profile/uploadAvatar
import { action } from 'loopzero/server'

export const uploadAvatar = action()
  .input(z.object({ title: z.string(), avatar: z.instanceof(File) }))
  .accept('form')
  .handler(async ({ input }) => ({ name: input.avatar.name }))
  .build()

// browser
const schema = z.object({ title: z.string(), avatar: z.instanceof(File) })

await fetch('/api/__actions/profile/uploadAvatar', {
  method: 'POST',
  headers: { 'X-LoopZero-Action': '1' }, // required by the default strict CSRF check
  body: objectToFormData({ title: 'Me', avatar: input.files![0] }, schema),
})
```

An array of objects, or an array of arrays, throws `FormDataEncodingError`, because the server cannot read it back.

## Authoring surfaces

Every surface is a fluent builder whose `.build()` is a compile error while a required link is
missing:

```typescript
import { route, action, websocket, middleware, tool, plugin } from 'loopzero/server'

export const GET = route()
  .policy('public')
  .query(z.object({ search: z.string().optional() }))
  .handler(({ query }) => ({ results: search(query.search) }))
  .build()
```

## Subpaths

| Subpath | What lives there |
|---|---|
| `.` | `config()` and the framework entry |
| `./server` | The authoring builders plus every `server/*` capability re-exported |
| `./server/{agent,auth,cost,cron,daemon,define,http,jobs,observability,plugins,rate-limit,realtime,scan,security,storage,webhook}` | The capabilities on their own doors |
| `./client` | `loopZeroFetch`, `useAgent`, `Link`, `Metadata`, `Image`, the transports |
| `./client/core` | The framework-agnostic client (no React) |
| `./react-query` | The TanStack Query adapter over `loopZeroFetch` |
| `./vite-plugin` | The plugin that makes all of the above work |
| `./testing` | `startTestServer`: boot the app as a real process from a test |
| `./boot`, `./adapters/web-shim`, `./adapters/ws-shim` | Runtime shims |

## OIDC discovery

`discoverOidcProvider(issuer)` from `loopzero/server/auth` fetches and caches a provider's
metadata. The issuer and every endpoint it returns (`authorization_endpoint`, `token_endpoint`,
and `userinfo_endpoint`, `jwks_uri`, `end_session_endpoint` when present) must be https, or http
on a loopback host (`localhost`, `[::1]`, `127.0.0.0/8`; never `0.0.0.0`). Endpoints need not
share the issuer's host. Otherwise it throws `OidcInsecureEndpointError` (`code:
'oidc_insecure_endpoint'`, with `field` and `url`), and the failure is not cached.
`isSafeOidcUrl(url)` applies the same rule.

## Serving a hosted chat page

`createHostedChat` from `loopzero/server/http` mounts a chat page behind one handler, `(request) => Promise<Response>`:

```ts
import { createHostedChat, hashedSessionScope } from 'loopzero/server/http'

const chat = createHostedChat({
  route: '/chat',
  assetsDir: new URL('./dist/web/assets/', import.meta.url), // app.js and app.css
  maxBodyBytes: 65_536,
  auth: (request) => (isSignedIn(request) ? { identity: userOf(request) } : new Response(null, { status: 401 })),
  sessionScope: hashedSessionScope,
  createRun: (message, chatId, signal) => runAgent(message, chatId, signal), // an AsyncIterable of stream events
})
```

It serves `GET /chat` (the shell, with a CSP), `GET /chat/sandbox` (the sandboxed widget frame), `GET /chat/assets/<name>` (only the names in `assets`) and `POST /chat/chat`. `auth` runs before the body is read: return a `Response` to refuse, or `{ identity }` to let the post in. Past `maxBodyBytes` the post is 413, a message with no valid chat id is 400, both before `createRun` is called. `sessionScope(identity)` prefixes the chat id, so two identities naming one chat id get two sessions. The `signal` aborts when the client leaves or cancels the stream.

## Testing

`loopzero/testing` starts the app's own `loopzero dev` (or `loopzero start`) on a free port and resolves
once `/__loopzero/ready` answers. No stdout parsing, no `npx`, no hand-rolled process-group kill.

```ts
import { afterAll, beforeAll, expect, it } from 'vitest'
import { startTestServer, type TestServer } from 'loopzero/testing'

let server: TestServer
beforeAll(async () => {
  server = await startTestServer({ cwd: process.cwd() }) // mode: 'dev' by default
})
afterAll(async () => {
  await server.close()
})

it('is healthy', async () => {
  expect((await fetch(`${server.origin}/__loopzero/health`)).status).toBe(200)
})
```

If the child exits or the deadline (`timeoutMs`, default 60 s) passes, `startTestServer` throws
`TestServerBootError` with the child's output. `mode: 'start'` expects a prior `loopzero build`.

## Storage

`loopzero.config.ts > storage` declares servers and databases; route code gets a cached client from
`getStorageManager()` in `loopzero/server/storage`, built by a factory you write so the driver stays
optional:

```typescript
import pg from 'pg'
import { getStorageManager } from 'loopzero/server/storage'

const pool = getStorageManager().usePostgres('main', (server, db) => {
  const { host, port, user, password } = server
  const p = new pg.Pool({ host, port, user, password, database: db.database })
  p.on('error', (err) => console.warn('[pg] idle client error:', err.message))
  return p
}) as pg.Pool
```

A `pg.Pool` emits `error` when Postgres drops an idle connection (restart, failover,
`pg_terminate_backend`, a proxy timeout), and Node exits on an `error` event with no listener. If
the factory attaches none, `usePostgres` attaches one that logs a structured warning, so the process
stays up and the next query reconnects. Attach your own, as above, to handle it differently.

## Jobs

Declare a backend in `loopzero.config.ts` and every file route and server action gets `ctx.queue`:

```typescript
import { config } from 'loopzero'
import { PostgresJobBackend } from 'loopzero/server/jobs'

export default config()
  .set({ jobs: { backend: new PostgresJobBackend({ pool }) } })
  .build()
```

`ctx.queue.enqueue('send-email', input)` hands the job to the backend when the response succeeds
(a 4xx, a 5xx or an aborted request discards it). A job is a file under `<serverDir>/jobs/`
exporting `defineJob(name, { handler })`.

A route or action handler's `ctx` is a `RouteContext` (from `loopzero/server/define`), whose keys are
`unknown` until the app declares them. `ctx.queue` is there only when `jobs.backend` is set, so
declare it yourself in a `.d.ts` file, together with the job names in `JobRegistry` (the scaffold's
`types/jobs.d.ts` has both blocks):

```typescript
declare module 'loopzero/server/jobs' {
  interface JobRegistry {
    'send-email': { to: string; subject: string }
  }
}
declare module 'loopzero/server/define' {
  interface RouteContext {
    queue: import('loopzero/server/jobs').QueueClient
  }
}
export {}
```

`loopzero start` and `loopzero dev` call the backend's `migrate()` once at boot, so the
`loopzero_jobs` table is created (or upgraded) before the first request. If that fails, for example
because the database is unreachable, the boot fails rather than serving routes whose jobs would be
lost. Do not call `migrate()` from `loopzero.config.ts`: `loopzero build` loads that file too, and the
build would then need a database.

The outbox hands jobs over after the response, on a different connection from the one your route
wrote with, so a route can commit a row and then lose its job to a failure in between. When the job
table lives in your own database, write the job inside your transaction instead:

```typescript
const client = await pool.connect()
try {
  await client.query('BEGIN')
  const task = await client.query('INSERT INTO task (title) VALUES ($1) RETURNING id', [title])
  await ctx.queue.enqueueInTransaction(client, 'process-task', { taskId: task.rows[0].id })
  await client.query('COMMIT')
} catch (err) {
  await client.query('ROLLBACK')
  throw err
} finally {
  client.release()
}
```

The job commits or rolls back with the row, and workers cannot see it before the commit. It needs a
backend with `enqueueInTransaction` (`PostgresJobBackend` has it); any other backend rejects with
`TransactionalEnqueueUnsupportedError` instead of enqueueing outside the transaction.

`PostgresJobBackend` also moves pending jobs in the caller's transaction, skipping jobs a worker has
leased: `defer(client, { name, where, until })` moves the jobs whose input matches `where` (top-level
keys, compared as text) to `until` (a `Date` or `'infinity'`) and remembers the time each had;
`restore(client, { name, where })` gives that time back; `reschedule(client, jobId, { availableAt })`
sets one job's time, to bring it ahead of others.

To take back a queued job in a transaction, call
`ctx.queue.cancelInTransaction(client, 'process-task', { idempotencyKey })`. It removes the job
only while no worker ever leased it and resolves `true` if it removed one; a leased job (even with
an expired lease) or a failed one is left alone. A backend without `cancelInTransaction` rejects
with `TransactionalCancelUnsupportedError`.

`loopzero start` and `loopzero dev` run a job worker in the same process whenever jobs are declared
and a backend is set: it polls the backend, runs each job and backs off while the backend is
unreachable. On `SIGTERM`, `start` stops polling and waits for the job in progress before closing
storage, up to `jobs.worker.shutdownTimeoutMs` (20 seconds by default). Jobs that run longer need a
larger value, and a process manager that waits as long before it kills the process (systemd
`TimeoutStopSec`, Kubernetes `terminationGracePeriodSeconds`, Docker `stop_grace_period`). In a
container the server has to be process 1, as in the Dockerfile `loopzero docker` writes: started
through `npm start`, `npx` or `pnpm start`, the package manager receives the signal, exits at once,
and the server is killed with it (#43). `jobs.worker` also takes
`pollIntervalMs`, `batchSize` and `lockSeconds`, and
`enabled: false` turns it off in a process that should only serve requests, for example
`enabled: process.env.ROLE !== 'web'`. Several workers can share one Postgres backend; each job is
leased to one of them. To run a worker on its own, call `createJobWorker(createJobRunner(backend,
definitions)).start()` from `loopzero/server/jobs`.

A job leases for `lockSeconds`, and `ctx.signal` aborts when the lease runs out, so a handler that
may run longer than that calls `await ctx.extendLease(seconds)` while it makes progress. The
deadline of `signal` moves with it, and the call rejects with `JobLeaseLostError` (and aborts the
signal) if another worker holds the job by then. `PostgresJobBackend` and `InMemoryJobBackend` can
extend a lease; a custom backend opts in with `extendLease`, and without it the call rejects with
`JobLeaseExtensionUnsupportedError`.

A job too long to wait for on shutdown declares `handOffOnShutdown: true`. When the worker stops,
`ctx.signal` aborts with a `JobWorkerStoppingError`; if the handler then throws (`ctx.signal.throwIfAborted()`
does), another worker can take the job at once, and the interrupted attempt is not counted. The next
run starts the handler from the beginning. Jobs the worker had leased and not started always go back
to the queue. A custom backend opts in with `release`; without it the attempt is counted.

`defineWorkflowJob` is that for a `loopzero-sdk` workflow, whose steps can be agent turns:

```typescript
// server/jobs/publish-report.ts
import { defineWorkflowJob } from 'loopzero/server/jobs'

import { publishReport } from '../workflows/publish-report.js'

export default defineWorkflowJob('publish-report', { workflow: publishReport })
```

Give the workflow `persistence: { backend: 'store', store, durability: 'step' }` with a store every
worker shares, such as `PostgresWorkflowSnapshotStore` from `loopzero-storage-postgres`. The job id is
the run id: the first attempt starts the run and a later one, after a deploy, a crash or a failed
step, continues after the last completed step. The step that was interrupted runs again, and so does
the whole workflow if the process dies between the end of the run and the job being marked done, so
give side effects an idempotency key such as `ctx.runId` with the step id. A run that suspends ends
the job; continue it with `Workflow.resume()`. Defaults: 5 attempts and a limit of one hour per
attempt (`maxAttempts`, `maxRunSeconds`).

Jobs that answer a conversation take three options on enqueue. `concurrencyKey` (the chat id)
runs the jobs of one key one at a time, oldest first. A job declared with `batch: { max }` gets the
pending jobs of its key in `ctx.inputs`, so messages sent while one is being answered are answered
together. `settle: { seconds, maxSeconds }` makes the job wait `seconds` after the latest message of
its key before any of them runs, so three messages typed in a row arrive as one batch rather than the
first alone; `maxSeconds` (four times `seconds` by default) caps the wait for a chat that never
pauses. With an `idempotencyKey`, `keepKeyForSeconds` keeps the key after the job finished, so a
webhook the platform delivers again is not answered twice. `handleChannelWebhook` takes the same
options in its `enqueue` mode.

```typescript
await backend.enqueue({
  name: 'reply',
  input: message,
  idempotencyKey: `slack:${message.eventId}`,
  keepKeyForSeconds: 24 * 60 * 60,
  concurrencyKey: message.channelId,
  settle: { seconds: 4 },
})
```

The pool you pass is yours, and so is its `error` listener if you attach one. A `pg.Pool` emits
`error` when Postgres drops an idle connection, and the worker keeps idle clients in the pool. If
the pool has no `error` listener when the backend is constructed, `PostgresJobBackend` attaches one
that logs a structured warning (`component: "loopzero:jobs"`), the process stays up and the next
query reconnects. `createPostgresCronLock(pool)` does the same with `component: "loopzero:cron"`.
Attach `pool.on('error', ...)` before passing the pool to handle it yourself; loopzero then adds
nothing.

In `loopzero dev`, route modules load through Vite, so a route that imports the backend from
`loopzero.config.ts` gets a second instance of it. Use `ctx.queue` to enqueue. Deploy targets other
than `node` do not wire `ctx.queue`; `loopzero build` says so when `jobs` is set.

## Crons

A cron is a file under `<serverDir>/crons/` (or `<agentsDir>/schedules/`) exporting
`defineCron(name, { schedule, handler })`. On the `node` target, `loopzero start` schedules them in
the same process; serverless targets translate them to the platform's scheduler.

Every process running `loopzero start` runs the scheduler, so with two replicas each tick fires
twice unless they share a lock. When `jobs.backend` is a `PostgresJobBackend`, `start` takes a lock
on its pool: one row per tick in `loopzero_cron_runs`, and only the replica that inserts it runs the
handler. To pick the lock yourself, or to opt out:

```typescript
import { createPostgresCronLock } from 'loopzero/server/cron'

export default config()
  .set({ cron: { lock: createPostgresCronLock(pool) } }) // or { lock: false }
  .build()
```

If the lock cannot be reached, that tick is skipped and logged rather than run on every replica.
With no lock, a single process behaves as before, and the boot line says the crons are not guarded.

`loopzero dev` does not schedule crons unless asked, so a cron that sends mail does not do it on
every dev boot. It prints how many are declared; `loopzero dev --crons` schedules them. Cron files
are loaded once at boot, so an edit takes effect after restarting `dev`.

A nightly memory consolidation is a cron like any other. `defineDreamingCron(name, { schedule,
agents })` reflects and then dreams for each agent in turn (`agents` returns `{ agentId, dreaming,
reflect }`, where `dreaming` is a `loopzero-agents/dreaming` `createDreaming` and `reflect` is, for
example, LoopMem's `reflect` on the agent's scope). Under the shared lock each tick runs once across
replicas, which the dreaming's own timer, one per process, cannot promise, so give those dreamings
no schedule of their own. An agent that fails does not stop the others; the tick then fails naming
each one.

```typescript
export default defineDreamingCron('nightly-dream', {
  schedule: '0 3 * * *',
  agents: () => bots.map((bot) => ({ agentId: bot.handle, dreaming: bot.dreaming, reflect: () => memory.reflect({ agentId: bot.handle }) })),
})
```

## Repository jobs

`loopzero/server/repository-job` has a coding agent change a GitHub repository and answer with a pull
request. The agent can be any that speaks the Agent Client Protocol. It needs Docker, and an image that has
the agent, git and Node:

```typescript
import { createRepositoryJobs } from 'loopzero/server/repository-job'

const jobs = createRepositoryJobs({
  dir: '/var/lib/mybot/jobs',
  image: 'ghcr.io/me/coding-agent:1',
  branchPrefix: 'mybot/',
})

const { said, pullRequest } = await jobs.run({
  repository: 'pine/shop',
  task: 'The shop opens at 9, and isOpen(9) answers false. Fix it, with a test.',
  author: { name: 'Mybot', email: 'mybot@example.com' },
  gitHubToken: () => process.env.GITHUB_TOKEN ?? '',
  agent: {
    command: ['lpzcode', 'acp'],
    env: { LOOPCODE_MODEL: 'openai/gpt-5.2-mini', LOOPCODE_TRUST_ALL_DIRS: '1' },
    files: { '.loopcode/auth.json': '{"provider":"openai","api_key":"sk-placeholder"}' },
    credentials: [
      {
        host: 'api.openai.com',
        header: 'authorization',
        placeholder: 'sk-placeholder',
        value: () => process.env.OPENAI_API_KEY ?? '',
      },
    ],
  },
})
```

The container has no network. A proxy outside it adds the real tokens, and only to requests the job may make:
reads of that repository, a push to the one branch of the job and a pull request from it, and whatever the
`credentials` of the agent allow. The npm and PyPI registries are open to it too, unless you pass `hosts`.
`pullRequest` in a later job goes on with one an earlier job opened. A pull request from anybody else is
refused with a `RepositoryJobRefusedError`.

`onStep` hears what the agent is doing and `signal` stops it. Give the job an `id` that stays the same when
your process comes back from a crash: a second run with it goes on from what the first one pushed. In a tool,
`ctx.toolCallId` is that id, and `.idempotent()` tells a continued turn it may run the tool again.

## Daemons

A daemon is a task that stays up as long as the server, such as a bot holding a WebSocket to its
platform. It is a file under `<serverDir>/daemons/` exporting `defineDaemon(name, { start })` from
`loopzero/server/daemon`:

```typescript
import { defineDaemon } from 'loopzero/server/daemon'

export default defineDaemon('discord-bot', {
  async start({ signal, log, queue }) {
    const client = new Client({ intents: [GatewayIntentBits.Guilds] })
    client.on('messageCreate', (message) => {
      void queue.enqueue('discord-reply', { messageId: message.id }, { idempotencyKey: message.id })
    })
    await client.login(process.env.DISCORD_TOKEN)
    log.info('connected')
    return () => client.destroy()
  },
})
```

`loopzero build` lists the daemons in `node_modules/.loopzero/daemons.json`, and `loopzero start` starts each one
in the same process. `start` should return once the connection is up. If it throws, the error is
logged with the daemon's name and `start` runs again after 1 second, then 2, 4 and so on up to 60
seconds, while the server and the other daemons keep running. Once `start` has resolved it is not
called again, so reconnecting after a later drop is up to the daemon (most client libraries already
do it).

`ctx.queue.enqueue(name, input, { idempotencyKey })` writes a job to `jobs.backend` at once and
resolves with its id. There is no outbox to flush, since `start` does not return per event. Without
`jobs.backend` it rejects with `JobsBackendNotConfiguredError`.

On `SIGTERM`, `start` waits for the job worker first, because a job may still use a daemon's
connection, then aborts `ctx.signal` and calls the function each `start` returned. The whole stop
shares the `jobs.worker.shutdownTimeoutMs` budget. Only `loopzero start` runs daemons: a serverless
target has no process that outlives a request, and `loopzero build` says so.

`loopzero dev` runs daemons by default, loaded through Vite once at boot, so an edit takes effect
after a restart. `loopzero dev --no-daemons` leaves them off, for example when the bot token is the
one production uses and both would answer.

## Where files go

| Path | Holds | In git |
|---|---|---|
| `.loopzero/` | what you write: `LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/`, `hooks.json`, `config.json` | yes, except `*.local.*` |
| `node_modules/.loopzero/` | the build and the generated declarations (`distDir`) | no |
| `~/.loopzero/projects/<encoded project path>/` | runtime state: session transcripts, and with `loopzero-sdk` 0.15 or later the agent registry, memory and credential pool | no |
| `~/.loopzero/` | user level: `auth.json`, `mcp-tokens.json` | no |

`LOOPZERO_STATE_DIR` or `state.dir` in `loopzero.config.ts` moves the state root, and
`LOOPZERO_AUTH_HOME` or `auth.dir` moves the credential store. When both are set, the environment
wins. A project built by an earlier version moves with `loopzero migrate layout --apply`; until
then, `loopzero start` reads a build left in `.loopzero/` and warns once.

## CLI

```bash
loopzero dev | build | start          # build takes --target <adapter>, dev takes --crons and --no-daemons
loopzero generate <type> <name>       # page, route, action, ws, controller, agent, toolbox, …
loopzero agent <name> [message]       # run an agent in the terminal, approvals included
loopzero routes | check | doctor | info
loopzero types                        # write node_modules/.loopzero/*.d.ts so tsc works without dev or build
loopzero openapi | db <action> | migrate <kind> | docker | add <package>
loopzero migrate layout [--apply]     # move a project from the old layout; a dry run without --apply
loopzero auth login openai | status | logout
loopzero mcp <agent>                  # serve an agent as an MCP server over stdio
loopzero feedback <agent>             # what people and scorers said about the runs of a running app
```

## Deploy

`loopzero build --target <name>`: `node` (default), `loopscale-cloud`, `vercel`, `netlify`,
`cloudflare`, `bun`, `deno-deploy`, `aws-lambda`, `static`.

`loopzero start` and `loopzero dev` answer two reserved routes ahead of your own:
`GET /__loopzero/health` is always 200 while the process is up, and `GET /__loopzero/ready` is 200 only
when the app's dependencies answer, 503 otherwise. Readiness pings a `jobs.backend` that supports
it (`PostgresJobBackend` runs `SELECT 1`) and calls the `ready` probe you declare:

```typescript
export default config()
  .set({ ready: async () => (await pool.query('SELECT 1')).rowCount === 1 })
  .build()
```

The entries the `vercel`, `netlify`, `cloudflare`, `bun`, `deno-deploy` and `aws-lambda` targets
emit answer the same two routes. A `ready` probe is a function, which a generated entry cannot
carry, so on those targets `loopzero build` names it as not applied and `GET /__loopzero/ready` answers
503 while it stays in the config. Remove `ready`, or build for `node`, to get a 200 there.

Cloudflare Workers, step by step: [`docs/wiki/sops/cloudflare-deploy.md`](https://github.com/getloopscale/loopzero/blob/main/docs/wiki/sops/cloudflare-deploy.md).

## Guarding MCP tool calls with plugins

`handleMcpToolsJsonRpc`, `handleMcpJsonRpc` and `handleMcpStdioLine` from `loopzero/server/agent` take a trailing `McpToolsOptions`: `plugins` (the `pre_tool_call` hooks of these plugins run before each `tools/call`) and `hookContext` (`{ agentId }`; a `runId` is generated per call). A blocking hook, or one that throws, answers the call with `isError: true` and the plugin message, and the tool does not run. `tools/list` is not filtered. Without options nothing changes.

## Licence

Apache-2.0 — see `LICENSE`.

## Agents inside a server you already have

`createLoopZeroHandler` serves the agents of a directory from a Web `Request` to a `Response`, with the
routes, the CSRF check, the policies and the streaming of `loopzero start`:

```ts
import { createLoopZeroHandler } from 'loopzero/server/handler'

const agents = createLoopZeroHandler({
  projectRoot: process.cwd(),
  prefix: '/ai', // `agents/support.ts` answers on /ai/support
  subject: (request) => userOf(request), // { id } or null, for the policy an agent exports
})

// Hono
app.use(async (c, next) => (agents.owns(c.req.path) ? agents(c.req.raw) : next()))
```

Elysia and any other server built on `Request` use it the same way. `agents.serveNode(req, res)` does the
same over `node:http`. For the rest there are packages: [`loopzero-express`](../express),
[`loopzero-fastify`](../fastify) and [`loopzero-next`](../next).

On the client, pass the path instead of the agent's name: `useAgent('/ai/support')`.

The directory is read once, when the handler is made. `loopzero.config.ts`, `server/context.ts`, plugins
and rate limits are not read: the host has its own. Without `subject` everybody is anonymous, so an agent
whose policy is not `'public'` refuses them.

## Serving tools over MCP (HTTP)

`loopzero/server/agent` exports two helpers for serving a list of `CustomTool`s as an MCP server:

- `handleMcpToolsHttp(tools, name, request, options?)` handles a whole HTTP request: 405 with `allow: POST` for other methods, 400 with `-32700` for bad JSON, 400 with `-32600` for a batch, and 202 with an empty body for a notification such as `notifications/initialized`. `initialize` echoes the client's `protocolVersion` when it is in `options.protocolVersions` (default `2026-07-28`, `2025-06-18`, `2025-03-26`, `2024-11-05`), else the newest that has `initialize`.
- `handleMcpToolsJsonRpc(tools, name, body)` takes an already parsed body. A message without `id` (notification) gets a 202 with an empty body, `ping` returns `{}`, and a successful `tools/call` carries `isError: false`. The agent MCP route and stdio (which writes no line for a notification) behave the same.

A client of revision `2026-07-28` is served without `initialize`, over HTTP and stdio, with the same tools, resources, approval rule and plugins. Its requests go through the official `@modelcontextprotocol/server`, which checks the headers that revision asks for and answers some errors with a 4xx status. The server sends no notifications, so `subscriptions/listen` gets `-32601`. Leave `2026-07-28` out of `protocolVersions` to serve the older revisions only.

### Long calls as tasks

A tool that takes minutes outlives the client's request. With `export const mcpTasks = {}` next to `export const mcp = true`, or `tasks: {}` in the options of the helpers above, a `tools/call` whose tool still runs after 2 seconds answers with a task. The client polls it with `tasks/get` and can cancel it, which aborts `ctx.signal` of the handler. Only a client of `2026-07-28` that declares the Tasks extension gets one; the others wait for the tool as before.

```ts
export const mcp = true
export const mcpTasks: McpTasksOptions = {
  tools: { transcode: 'always', lookup: 'off' }, // the others: 'auto'
  syncWindowMs: 5_000,
  ttlMs: 60 * 60_000, // a tool still running then is aborted; default 24 hours
}
```

A tool can ask the person behind the client, and its task is `input_required` until the answer comes:

```ts
const { action, content } = await askMcpClient({
  message: 'Which environment?',
  requestedSchema: { type: 'object', properties: { env: { type: 'string' } }, required: ['env'] },
})
```

`content` comes from the client unchecked, so parse it. `canAskMcpClient()` is `false` where nobody can answer, and there `askMcpClient` rejects with `McpClientInputUnavailableError`. For a workflow that suspends, give `createWorkflowTool` a `whenSuspended` that asks and resumes the run.

Tasks live in the memory of the process. To let any instance answer the polls, set a shared store at startup:

```ts
import { createPostgresMcpTaskStore, setMcpTaskStore } from 'loopzero/server/agent'

setMcpTaskStore(createPostgresMcpTaskStore({ pool }))
```

The tool itself runs in the instance that took the call. When that instance stops, the task ends as `failed` within a minute and the tool is not run again. Only the caller that started a task, by the id `server/context.ts` gives it, can see it. A process runs up to 100 tools as tasks; past that, a call waits for its tool.

### Publishing skills

`export const mcpSkills` next to `export const mcp = true`, or `skills` in the options of the helpers above, publishes skills through the Skills extension of MCP. A client of `2026-07-28` that has the extension lists them and reads their files as `skill://` resources.

```ts
export const mcp = true
export const mcpSkills: McpSkillsDeclaration = {
  dirs: ['.loopzero/skills'], // each skill is a folder with a SKILL.md
  inline: [Skill.create({ name: 'release', description: 'How we ship', instructions: '...' })],
}
```

Every file in a published folder can be read by whoever reaches the route, scripts and references included, so name only folders meant for that. An inline skill wins over a folder of the same name, and the first folder over the later ones. A skill with an invalid `SKILL.md`, a name that differs from its folder, or a symlink inside is left out with a line on stderr. The folders are read once, so an edited skill is served after a restart.

## Feedback on the runs of an agent

`export const feedback = {}` in an agent lets a person rate its runs and scores them in production. Each rating names the trace of its run, which the run returns in `x-loopzero-trace-id`.

```ts
import { Scorers } from 'loopzero-sdk/eval'
import type { AgentFeedback } from 'loopzero/server/agent'

const polite = Scorers.llmJudge({
  model: { id: 'anthropic/claude-haiku-5-5' },
  apiKey: process.env.ANTHROPIC_API_KEY!,
  criteria: 'polite and correct',
})

export const feedback: AgentFeedback = {
  canReadAll: (subject) => subject.id === 'support-lead',
  scorers: [{ scorer: polite, sampleRate: 0.1 }],
}
```

| Route | What it does |
| --- | --- |
| `POST /api/agents/<name>/feedback` | Stores `{ traceId, value, comment?, name?, spanId? }`, with `value` from 0 to 1 |
| `GET /api/agents/<name>/feedback?traceId=<id>` | Lists what the caller wrote; a caller that `canReadAll` accepts sees everybody's and the scores, and may leave `traceId` out |
| `PUT /api/agents/<name>/feedback/<id>` | Replaces the `value` and `comment` the caller wrote |

The agent's `policy` covers the three routes, as the `feedback` endpoint. The author is the subject that `server/context.ts` resolves, never something in the body. An anonymous rating cannot be changed, and on an agent without a policy anyone who reaches the app can post one.

In the browser, `HttpTransport` does it: `await transport.sendFeedback({ value: 0, comment: 'wrong price' })` rates the last run, and `transport.lastTraceId` keeps the id of a run to rate later. From a terminal, `loopzero feedback <agent> --url https://app.example --trace <id>` lists it.

A scorer runs on the share of runs its `sampleRate` says, after the answer is out, and one that throws is logged and leaves the run alone. Runs that failed, were cancelled or said nothing are not scored, nor is the turn that continues a run after a durable approval. A platform that stops the process when the response ends can lose a score that asks a model.

Feedback lives in the memory of the process until a store is set at startup. Each entry is also exported as an `agent.feedback` span of the run's trace.

```ts
import { createPostgresFeedbackStore, setFeedbackStore } from 'loopzero/server/agent'

setFeedbackStore(createPostgresFeedbackStore({ pool }))
```

## Traces of the runs of an agent

The server can keep the spans of every served run, so a past run can be listed, opened and scored again without a tracing backend. In development it keeps them in the memory of the process; anywhere else, set a store at startup:

```ts
import { createPostgresTraceStore, setTraceStore } from 'loopzero/server/agent'

setTraceStore(createPostgresTraceStore({ pool, retention: { maxAgeMs: 7 * 86_400_000, maxSpans: 100_000 } }))
```

`createSqliteTraceStore({ path })` keeps them in one file for a single process, and `createInMemoryTraceStore()` until the process stops. Give the `pg` pool an `error` listener, as `pg` asks of every pool: without one, a dropped database connection ends the process. A store that fails is logged and leaves the run's answer alone. A store drops spans older than `maxAgeMs` and, past `maxSpans`, the oldest ones; the defaults are seven days and 100,000 spans (one day and 10,000 in memory). Spans still go to the configured exporter as before.

A run is kept as its `agent.run` span with the model, tokens and cost, an `agent.model` span for each stretch of time it waits on the model, an `agent.tool` span for each tool call and an `agent.hitl` span for each approval it paused on. Beside them the store keeps the question, the answer and the tool calls, which a scorer reads and the exporter never receives. A run joins the trace of the `traceparent` its request carries, so one trace can hold several runs; each keeps its own record, listed by its run span.

| Route | What it does |
| --- | --- |
| `GET /api/agents/<name>/traces` | Lists the runs, the latest first; `sessionId`, `status` (`ok` or `error`), `from`, `to` (epoch milliseconds) and `limit` filter them |
| `GET /api/agents/<name>/traces/<traceId>` | Returns the spans of this agent's runs in that trace, and what its scorers read of each run |
| `POST /api/agents/<name>/traces/<traceId>/score` | Runs the agent's `feedback.scorers` on its stored runs in that trace and keeps each score as feedback of the trace, under the run's span |

The routes exist for an agent that exports `feedback`, and answer only a caller that `feedback.canReadAll` accepts. From a terminal:

```bash
loopzero traces list support --url https://app.example --header "Authorization: Bearer $TOKEN"
loopzero traces show support <traceId> --url https://app.example --header "Authorization: Bearer $TOKEN"
```

## Durable human-in-the-loop approvals

By default a pending `@HumanInTheLoop` approval lives in the memory of the process that holds the paused run, so a restart loses it and the listing answers `scope: 'instance'`. To keep approvals in a store instead, configure a durable registry once at startup:

```ts
import {
  configureApprovalRegistry,
  createDurableApprovalRegistry,
  createFileApprovalStore,
} from 'loopzero/server/agent'

configureApprovalRegistry(createDurableApprovalRegistry(createFileApprovalStore('.data/approvals')))
```

A gated call is then written to the store and the run ends deferred; `GET /api/agents/<name>/approvals` lists from the store (`scope: 'shared'`), and `POST /api/agents/<name>/approve/<id>` resumes the same session with the decision. An expired record is settled by its `onTimeout`. Instances share approvals only when they share the store directory (and the agent's session storage); with several instances, use `createPostgresApprovalStore({ pool })` (call its `migrate()` at boot) or implement `ApprovalStore` over another database.

The route is not the only way to answer. A chat button, which carries the approval id and reaches your own handler rather than the route, calls `settleApproval(store, approvalId, { approved: true }, resume)`: it takes the record, so a second tap resolves `not_pending`, resumes the session through `resume`, and puts the record back if the resume throws. `makeApprovalResume(mod, request, apiKey, options)` builds that `resume` over `mountAgent`; a continuation does not read the request, so an internal `new Request('http://internal/api/agents/<name>', { method: 'POST' })` with `csrfMode: 'off'` will do. An approval nobody answers stays pending until something settles it, so run `settleExpiredApprovals(store, resume)` from a cron: it settles every record past its `expiresAt` by its `onTimeout`, each once across instances when the store has `claimExpired` (the Postgres store does), and keeps a record whose resume failed for the next sweep.

When a turn paused several calls, each answer waits for the others (`202`, `{ status: 'waiting' }`) and the turn resumes once, with all of them. If the SDK refuses that resume (`400`), every call of the turn goes back to pending with no answer, so each can be answered again. A new message to the session drops the approvals of the turn it leaves behind.

## Serving an agent over A2A

Every agent also answers [A2A](https://a2a-protocol.org) protocol 1.0 at `POST /api/agents/<name>/a2a`, and `/.well-known/<name>/agent-card.json` describes that endpoint. A client of another framework finds the agent from the card, sends messages, streams a turn, reads and lists its tasks, cancels them and subscribes to them again. A client that still speaks 0.3 (no `A2A-Version` header) is answered in 0.3. `export const a2a = false` turns the route off and keeps the card the agent had before.

The route answers to the agent's `policy`, like the run route. A caller sees only the tasks it started, and a context's conversation belongs to the caller who sent it: two callers that send the same `contextId` each get their own. Callers that `server/context.ts` does not identify (on an agent without a policy, or with `'public'`) are one caller to the route, so they share their tasks, including what `ListTasks` returns, and their contexts. Give an agent whose callers must not see each other a policy that needs a subject.

A turn that pauses for an approval, or a tool that paused its own call with `ctx.suspend(payload)`, ends the task `input-required`. The status message lists the calls under `pendingApprovals`, each with its `approvalId`, the tool, its input, the question and what the tool asked for. The client answers with a message on the same task and context that holds a data part:

```json
{ "toolDecisions": [{ "approvalId": "…", "approved": true, "payload": { "date": "2027-01-15" } }] }
```

The decision goes through the approval route's own handler, so the owner check and the single use of a durable approval apply to it. A follow-up that does not answer every pending call leaves the task waiting and says what to send.

Tasks live in memory until the app keeps them on disk. Push notifications turn on when the app gives them a store, and are delivered only to `https` webhooks on public addresses:

```ts
import { configureA2A } from 'loopzero/server/agent'
import { createFileA2ATaskStore, createFilePushNotificationStore } from 'loopzero-agents/a2a'

configureA2A({
  tasks: createFileA2ATaskStore('.data/a2a/tasks'),
  push: createFilePushNotificationStore('.data/a2a/push'),
})
```

A paused turn that waits in memory is lost on a restart; with a durable approval store (`configureApprovalRegistry`), the task resumes on any instance.

`signCard` in the same call signs every agent card as the spec describes (a JWS over the card's canonical JSON), with a signer from `loopzero-agents/a2a`: `generateAgentCardSignature(privateKey, { alg: 'ES256', kid: 'my-key', typ: 'JOSE' })`. A client checks it with `verifyAgentCardSignature` and the public key for that `kid`.

## Agent turns across a crash or a deploy

`loopzero start` holds each turn of a served agent under a lease and writes it step by step. A worker in every process looks for turns whose lease ended without the turn finishing (the process crashed or was killed) and continues them from their last written step, at startup and then every 30 seconds. A tool call that already returned is not run again; a model call that was in flight is made again.

On `SIGTERM` the server refuses new turns and gives the running ones up to 30 seconds to end. A turn still running at that point keeps its lease until it runs out, and another process continues it. Give the process manager a longer grace period than that wait (see Jobs above).

```ts
// loopzero.config.ts
export default {
  agents: {
    durableTurns: {
      leaseMs: 30_000, // how long a lease lasts between renewals
      recoverEveryMs: 30_000, // how often the worker looks for stopped turns
      drainTimeoutMs: 30_000, // how long SIGTERM waits for running turns
      // leases: (agentName) => new PostgresAgentRunLeases({ pool }), // shared across hosts
    },
  },
}
```

The default lease store is a directory per agent under the project's state directory, which covers the processes of one host. Several hosts need a shared store, such as `PostgresAgentRunLeases` from `loopzero-storage-postgres`, and a session store they share. `durableTurns: false` turns all of this off. A recovered turn has no client listening: its answer lands in the session history, not in the stream that started it. `loopzero dev` and `createLoopZeroHandler` do not run the recovery worker.
