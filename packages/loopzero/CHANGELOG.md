# loopzero

## 0.24.3

### Patch Changes

- ee5780b: A repository job no longer ends without a pull request because its agent stopped after saying what it would do next. The job looks at GitHub when a turn ends and has the agent go on in the same conversation, at most five times, until the pull request is there or the agent says the task cannot be done.

## 0.24.2

### Patch Changes

- 230bd0a: A dropped database statement no longer changes what is recorded about a background job. The worker writes a job's outcome again until its lease runs out, so a job that finished is not reported failed. A follow-up job that cannot be written now fails its parent with `FollowUpJobNotWrittenError`, which follows `maxAttempts`, instead of being lost. (#222, #223)

## 0.24.1

### Patch Changes

- 259a80d: A file uploaded to a route or an action keeps the accents in its name. `relatório.csv` arrived as `relatÃ³rio.csv` on the Node server.

## 0.24.0

### Minor Changes

- `answerAgentApproval` in `loopzero/server/agent` answers an approval a turn waits for without a request, for a yes given in a chat app, and returns how the turn ended. Two answers at once run the tool one time.

## 0.23.1

### Patch Changes

- The peer range of `loopzero-ui` takes every 0.x version, so 0.18 installs without a warning, and a new app starts on `loopzero-ui` 0.18.

## 0.23.0

### Minor Changes

- `createACPTool` takes `onUpdate`, which hears each `session/update` of the turn as it arrives, and `tool().idempotent()` marks a tool that a turn continued after a crash may run again. A builder's handler now sees the whole context of the call in its types, `toolCallId` included.
- `loopzero/server/repository-job` has a coding agent change a GitHub repository and answer with a pull request. `createRepositoryJobs` runs any agent that speaks ACP in a container with no network but a proxy, which adds your GitHub and model access to the requests the job may make: reads of one repository, a push to one new branch and a pull request from it. A later job can go on with a pull request an earlier one opened, and is refused any other. `onStep` says what the agent is doing, `signal` stops it, and a job run again with the same `id` goes on from the branch the first one pushed. The peer range of `loopzero-sdk` starts at 0.27.0, the first version whose proxy limits a credential to the requests you permit.

## 0.22.8

### Patch Changes

- Updated dependencies [c14009a]
  - loopzero-agents@0.21.0

## 0.22.7

### Patch Changes

- Updated dependencies [95a028c]
  - loopzero-agents@0.20.0

## 0.22.6

### Patch Changes

- Updated dependencies [8ce280d]
  - loopzero-agents@0.19.0

## 0.22.5

### Patch Changes

- 3dfdd74: `loopzero start`, the Bun entry and the Vercel build answer 404 for a missing file under `/assets/`, where they sent the document with status 200 (#218).
- 7eecea7: A tab opened before a deploy opens the next page on the new build. When a page chunk is gone, the browser asks the server for the current document and, if the build changed, reloads onto the requested page, at most once per build. A server that is restarting is asked again for up to 15 seconds (#217).
- d04afca: `loopzero start` closes the connections still open 2 seconds after the agent turns drain on SIGTERM. An event stream held by a browser kept the port closed for 25 seconds (#219).

## 0.22.4

### Patch Changes

- 92fb52d: `loopzero` accepts `loopzero-ui` 0.17. A new project starts on it, and a failed step in the chat shows a circled X.
- 1f8a721: A cron whose timer fires a millisecond early no longer loses its tick: the next tick is counted from the tick that fired, not from the moment the timer ran (#214).

## 0.22.3

### Patch Changes

- 64f4692: `loopzero` accepts `loopzero-ui` 0.15 and 0.16. A new project starts on 0.16 and draws its delete button, its suggestions and the window controls of the desktop app with the kit.

## 0.22.2

### Patch Changes

- 5781f6a: The optional `loopzero-ui` peer accepts 0.14, and a new project starts on it. The starter prompts of the desktop surface have icons of what they do.

## 0.22.1

### Patch Changes

- 02270a0: The optional `loopzero-ui` peer accepts 0.13, and a new project starts on it.

## 0.22.0

### Minor Changes

- 27e17bf: Needs `loopzero-sdk` 0.26.1 or later. Approving a tool call no longer fails the turn when an older call of the conversation was abandoned by a newer message.

### Patch Changes

- Updated dependencies [27e17bf]
- Updated dependencies [27e17bf]
  - loopzero-agents@0.18.0

## 0.21.0

### Minor Changes

- 305c8fe: `runAgentTurn` in `loopzero/server/agent` runs one turn of a served agent without a request, for a schedule or another agent. It returns the text, the approvals the turn waits for, or the reason it failed.

### Patch Changes

- 305c8fe: A follow-up through the thread route reaches a provider the agent declares in `.plugins(...)`, such as the ones in `Provider.builtins()`. It used to fail with "which is not registered".
- Updated dependencies [3f4ed0b]
- Updated dependencies [305c8fe]
  - loopzero-agents@0.17.2

## 0.20.4

### Patch Changes

- 01e7e89: The optional `loopzero-ui` peer accepts 0.7 to 0.12. A new project starts on `loopzero-ui` 0.12, `lucide-react` 1.x, `shiki` 4 and Tailwind CSS 4.3.

## 0.20.3

### Patch Changes

- b984d1a: The provider line logs the base URL without its credentials or query; the trace listing leaves out a run of the same agent nested under another; the pause span of an approval closes when the approve route settles it under `loopzero start`.

## 0.20.2

### Patch Changes

- ef7c73e: The provider startup line and `resolveProvider().baseUrl` name `OPENAI_API_BASE_URL` or `OPENROUTER_API_BASE_URL` when one is set, the endpoint the SDK dials.
- bab8f02: Stores set at startup (`setTraceStore`, `setFeedbackStore`, `setRunEventStore`, `setThreadRunStore`, `setMcpTaskStore`, `configureA2A`) reach `loopzero start`; the trace listing counts only a run's own spans and retention drops a run's record with its spans; the run and thread routes refuse the session ids of A2A contexts.

## 0.20.1

### Patch Changes

- 17b2a04: A2A: the conversation behind a `contextId` belongs to the caller who sent it, so two callers that send the same `contextId` no longer share one conversation.
- c29dddc: Traces: a run record belongs to its run span, so a run under another run's `traceparent` no longer replaces it; a run whose stream reported an error is kept and exported as failed; a store that throws no longer cuts a run's answer off.

## 0.20.0

### Minor Changes

- 2631763: The server keeps the traces of served agent runs in a trace store (memory, SQLite or PostgreSQL), reads them back on `/api/agents/<name>/traces` for a caller that `feedback.canReadAll` accepts, scores a stored run again, and prints them with `loopzero traces list|show`. A run now has `agent.model` spans for the time it waits on the model.

## 0.19.1

### Patch Changes

- 335a905: The A2A route answers a client of another framework under the default CSRF mode. It asked every request for the `X-LoopZero-Action` header, which an A2A client does not send, so `loopzero start` refused the official `@a2a-js/sdk` client with 403. The CSRF check now applies to requests that carry an `Origin`, a `Sec-Fetch-Site` or a cookie, which a browser adds and a protocol client does not, so a cross-site browser request without the header is still refused. (#180)

## 0.19.0

### Minor Changes

- 0948328: Agents answer A2A protocol 1.0 at `POST /api/agents/<name>/a2a`, with tasks, streaming, resubscription, cancellation and push notifications, and resume a task that paused for an approval when the client sends `toolDecisions`. The well-known card describes that endpoint in 1.0. `configureA2A` keeps tasks on disk, turns push notifications on and signs the cards. `export const a2a = false` turns the route off. `loopzero-agents/a2a` exports the server pieces. (#180)

### Patch Changes

- a0d0394: Every agent route answers a caller the app could not resolve instead of rejecting the handler's promise: `401 AUTH_REQUIRED` when `server/context.ts` rejected the credential and `500 IDENTITY_UNAVAILABLE` when it failed. This covers the approve route, the run route's outage case, and the feedback and MCP routes of an agent whose policy is `'public'`. A `node:http` host that did not catch the rejection stopped on such a request. (#179, #181)
- Updated dependencies [0948328]
- Updated dependencies [47dbcb7]
  - loopzero-agents@0.17.0

## 0.18.2

### Patch Changes

- 5f72a91: An agent route answers 401 `AUTH_REQUIRED` when `server/context.ts` rejects the caller's credential with `AuthRequiredError`, as file routes and actions do. The run route answered 500 and the approvals, feedback, thread and MCP routes answered 500 `IDENTITY_UNAVAILABLE`. An MCP agent that declares `mcpOAuth` answers with its `WWW-Authenticate` challenge. (#179)
- ff5117c: A send the SDK refuses before the turn starts (`session_busy`, a refused resume, a recovery another process took) is logged as one warning, `agent turn refused (<code>)`, and no longer as a failed turn with a stack. `loopzero-agents` exports the list of these codes as `SEND_REFUSAL_CODES`, which the agent route uses to answer them. (#178)
- Updated dependencies [ff5117c]
  - loopzero-agents@0.16.0

## 0.18.1

### Patch Changes

- d9843aa: When two processes recover the same stopped turn at once, the one that finds its session already held reports it as `taken`, not `continued`, and a recovered turn whose stream ends in an error is reported as `failed` with the error. (#176)
- 2f5d845: Need `loopzero-sdk` 0.22.1 or later. 0.22.1 makes a recovery worker wait for a lock another recoverer holds instead of failing on it. (#176)
- Updated dependencies [2f5d845]
  - loopzero-agents@0.15.1

## 0.18.0

### Minor Changes

- 771bde7: `loopzero start` keeps agent turns across a crash or a deploy. Each turn of a served agent is held under a lease and written step by step, and a worker continues the turns a stopped process left unfinished, at startup and then every 30 seconds. On SIGTERM the server refuses new turns, waits up to 30 seconds for the running ones, and leaves any still running to another process, which continues it from its last step. `agents.durableTurns` in `loopzero.config.ts` sets `leaseMs`, `recoverEveryMs`, `drainTimeoutMs` and the lease store of each agent (`leases`, a directory per agent by default), or turns it all off with `false`. `loopzero-agents` passes `runLeases`, `runLeaseMs` and `recoverInterruptedTurn` through to `loopzero-sdk`. Both packages now need `loopzero-sdk` 0.22.0 or later. (#176)

### Patch Changes

- 9925b27: A turn that paused several calls no longer locks when the SDK refuses its resume: every call of the turn goes back to pending with no answer, so each can be answered again. A new message to a session drops the pending approvals of the turn it abandons. (#177)
- Updated dependencies [771bde7]
  - loopzero-agents@0.15.0

## 0.17.1

### Patch Changes

- d084e90: A turn that deferred several calls now resumes once every approval of it is answered, with all the decisions: an earlier answer gets `202 { status: "waiting", pending }` and is kept, and two last answers arriving together resume the turn once. `ResumeDeferredCall` and `ResumeApproval` receive the turn's decisions as a third argument, and `MountAgentOptions.continuation` no longer takes `toolName`. A resume that `loopzero-sdk` refuses at the send answers 400 with the SDK's code and leaves the approval pending, and `settleApproval` treats a non-2xx `Response` as a refusal by default. The approve route accepts any JSON value as `payload`, and a paused call's approval keeps the question the client was shown. (#173, #174, #175)
- Updated dependencies [d084e90]
  - loopzero-agents@0.14.1

## 0.17.0

### Minor Changes

- e4db27e: A served agent can now resume a tool that paused its own call with `ctx.suspend(payload)` (`loopzero-sdk` 0.21.0). When the run ends with a paused call and the app has a durable approval store, the call is stored as an approval and the client gets a `tool-approval-request` whose detail carries `suspendedPayload`, the value the tool passed. `POST /api/agents/<name>/approve/<id>` with `{ approved: true, payload }` runs the tool again with `payload` as its `ctx.resumeData`; a payload the tool's `resumeSchema` rejects answers 400 `TOOL_RESUME_DATA_INVALID` and the approval stays pending. A paused subagent call is answered the same way, with `payload: { toolDecisions }`. The approvals listing shows `suspendedPayload`, `WireToolApproval` carries it, and `loopzero-agents` exports `OnToolSuspended`, the hook `streamAgentUIMessages` takes as `onToolSuspended`. The payload of a call a gate deferred still never reaches the tool. (#172)

### Patch Changes

- Updated dependencies [e4db27e]
  - loopzero-agents@0.14.0
  - loopzero-presenter@0.3.0

## 0.16.1

### Patch Changes

- Updated dependencies [cb621f9]
  - loopzero-agents@0.13.0

## 0.16.0

### Minor Changes

- fc9fb14: The job worker can run several jobs at once: set `jobs.worker.concurrency` (or `concurrency` in `createJobWorker`) and a short job no longer waits behind a long one. It ran one lease at a time and awaited each lease of a poll in turn, so an hour-long job held the only slot and a job a person was waiting on stayed unleased. The default stays 1, one job at a time. The worker now leases only as many jobs as it has free slots, so a leased job no longer sits in memory while its lease runs out, and `stop()` waits for every job in flight. `JobRunner` gains `lease()` and `run()`, which the worker uses in place of `tick()`; a hand-written `JobRunner` has to add them. (#137)

### Patch Changes

- 1ce0aad: `loopzero build --help` and `loopzero preview --help` list all nine deploy targets, taken from the list the build validates against. They named only `node`, `vercel` and `cloudflare`. (#165)
- Updated dependencies [99a982e]
- Updated dependencies [c209c5c]
  - loopzero-agents@0.12.1
  - loopzero-presenter@0.2.1

## 0.15.1

### Patch Changes

- d351362: A mounted agent answers 400 `BAD_REQUEST` when the last entry of `messages` is not an object, such as `null`. It threw a `TypeError` reading `.parts`, so the client got a server error. (#161)

## 0.15.0

### Minor Changes

- 50e0cad: `AgentBuilder.subagents(map, { exclusive: true })` makes `map` the whole set of subagents: the runtime reads no `agents/*.md` from disk (`local.subagentSources: []`), so an app that discovers its own roles and refuses one does not see the runtime load it anyway. Without the option the runtime still discovers role files from the roots `settingSources` grants. `loopzero-agents` now needs `loopzero-sdk` 0.18.0, and `loopzero` raises its `loopzero-sdk` peer and the version `loopzero start` accepts to match: 0.17.0 ignores the option without a word and reads the files anyway. (#159)

### Patch Changes

- e8efea6: Build and scan errors about an undeclared route or agent policy, and the code `loopzero generate` writes, no longer cite internal decision records that are not published.
- Updated dependencies [e8efea6]
- Updated dependencies [50e0cad]
  - loopzero-agents@0.12.0

## 0.14.1

### Patch Changes

- Updated dependencies [e83b3df]
  - loopzero-agents@0.11.0

## 0.14.0

### Minor Changes

- 4926869: `loopzero` needs `loopzero-sdk` 0.15.0 or later as its peer, the floor of the `loopzero-agents` it depends on. `loopzero migrate layout` takes the state root and the user root from `loopzero-sdk/persistence`, so it finds the folders the installed SDK uses. On a project with an older `loopzero-sdk`, or none, it now stops before changing anything, names the installed version and says to run `npm install loopzero-sdk@^0.15.0`; it no longer moves the build output while leaving the runtime state in `.loopzero/`. An app that pins an older `loopzero-sdk` has to move the pin, or npm reports the peer conflict.

### Patch Changes

- 057e192: `loopzero migrate layout` no longer stops on the agent registry when the project already ran on `loopzero-sdk` 0.15 before it migrated. That SDK rewrites `agents/registry.json` at the state root on every run, so the copy left in `.loopzero/agents/` is older and nothing reads it. When the one at the state root is at least as new, it stays, the project copy moves beside it as `registry.json.stale`, and the command says so. A registry in the project that is newer, and any other file whose destination exists, is still refused. (#152)
- 8b3903d: The client entry turns zod's `jitless` mode on in a module it imports first, `/@loopzero/zod-jitless`, so no module the page imports can make zod probe for `eval`. The call used to sit in the entry's body, which runs after every import, and `loopzero-ui` builds a schema while it is imported, so every page load still filed a `script-src` report under the default CSP. (#88)
- Updated dependencies [4926869]
- Updated dependencies [4926869]
- Updated dependencies [c85e973]
- Updated dependencies [cc333d8]
  - loopzero-agents@0.10.0

## 0.13.0

### Minor Changes

- 5b2c46c: A project's `.loopzero/` now holds only what you write: `LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/`, `hooks.json` and `config.json`. `config.local.json` and `LOOPZERO.local.md` stay personal.

  `loopzero build`, `loopzero types` and `loopzero check` write the build output and the generated declarations to `node_modules/.loopzero/`, the default `distDir`, with a `package.json` there that makes the generated files ES modules. `loopzero start` and the services manifest still read a build left in `.loopzero/` and print one warning that names `loopzero migrate layout`. Agent session transcripts move from `.data/agent-sessions/` to the state root: `LOOPZERO_STATE_DIR` when set, else `~/.loopzero/projects/<encoded project path>/`.

  `loopzero.config.ts` takes `state.dir` and `auth.dir`, which set `LOOPZERO_STATE_DIR` and `LOOPZERO_AUTH_HOME` for the process. A value already in the environment wins over the config.

  New commands:

  - `loopzero migrate layout` prints every move from the old layout to the new one, and `--apply` performs them. It moves the runtime state, deletes only the build files the framework generated, and updates the old template's `.gitignore` lines. With a `loopzero-sdk` older than 0.15.0, which still reads its registry, memory, credential pool, personality and MCP tokens from `.loopzero/`, those stay there and stay ignored; run the command again after upgrading the SDK. It never overwrites a file: a conflict is reported, the other moves still happen, and the command exits 1. A second run says there is nothing to migrate.
  - `loopzero auth login openai` signs in with the device flow. `loopzero auth status` prints the provider and the expiry, never a token, and `loopzero auth logout` removes the stored credential.

  New `create-loopzero` projects start in this layout: `tsconfig.json` includes `node_modules/.loopzero/**/*.d.ts`, and `.gitignore` lists only `.loopzero/*.local.*` for `.loopzero/`.

### Patch Changes

- Updated dependencies [6724327]
  - loopzero-agents@0.9.1

## 0.12.1

### Patch Changes

- 7f81f4e: `loopzero mcp <agent>` now answers a request that reaches stdin while the agent module is still loading. Those lines were dropped, so an MCP client that sends `initialize` as soon as it starts the server waited forever.
- 438a4cf: A POST handler run by the Web executor (`executeWebRequest`, the edge and Worker path) can read the request body with `request.text()` again. The body parser consumed the original stream before the handler ran, so a webhook handler failed with "Body is unusable" and could not verify a signature over the raw payload. The parsers now read a clone.

## 0.12.0

### Minor Changes

- 39ea1ce: `loopzero check` now writes the generated declarations in `.loopzero/` (`client.d.ts`, `actions.d.ts`, `agents.d.ts`, and the services clients when the config declares services) before it runs `tsc`, and reports that as its own `types` step. A fresh checkout no longer fails the typecheck with TS2307 for `@loopzero/client`. If writing them fails, the typecheck still runs, so you see both results.

  The new `loopzero types` command only writes those files and prints their paths, for a CI job or an editor that typechecks without running `dev` or `build`. The default `create-loopzero` template's `typecheck` script runs it before `tsc` ([#149](https://github.com/getloopscale/loopzero/issues/149)).

## 0.11.1

### Patch Changes

- 0371e93: A request's subject resolver now runs once even when an agent's code looks up `subject()` twice at the same time. Concurrent lookups share the pending answer, so the handler keeps its promise of at most one call per request and both lookups see the same caller ([#146](https://github.com/getloopscale/loopzero/issues/146)).
- bef36d4: `startTestServer` no longer mistakes the dev server's own listener for a foreign one on a busy machine. It reads the process's open files one at a time, so a file that closes during the check no longer hides the listening socket, and the boot no longer fails with "port N was taken by another process" ([#148](https://github.com/getloopscale/loopzero/issues/148)).

## 0.11.0

### Minor Changes

- 468c0c3: `defineJob`, `defineWorkflowJob` and `defineWorkflowResumeJob` take an `onFailed` hook that runs once when a job has failed for good: its last attempt threw, it threw `NonRetryableError`, its input did not parse, or the worker of its last attempt died. It gets the job id, the stored input, the attempt, the last error and the reason; a workflow job adds the run id, and a resume job the run id from its input. A failure that will be retried does not call it. `JobDequeueOptions` takes `onExpiredLastLease`, which both bundled backends call for each job they fail on an expired last lease ([#142](https://github.com/getloopscale/loopzero/issues/142)).

### Patch Changes

- fb5aef3: The provider boot line says `source=stored sign-in (oauth_device_code)` for a provider that signs in with OAuth, such as `openai-chatgpt`, in place of "this provider takes no credential" ([#144](https://github.com/getloopscale/loopzero/issues/144)).
- Updated dependencies [e3ae825]
  - loopzero-agents@0.9.0

## 0.10.2

### Patch Changes

- f984d4b: A `LoopZeroError` thrown in a route answers with its own status and code under `loopzero dev`, `loopzero start` and the deploy adapters. Their route pipeline sent every error that was not an auth error as a 500 `INTERNAL_ERROR`; it now shares the mapping the other request pipelines use, so `CONFLICT` answers 409 and `NOT_FOUND` 404. (#140)

## 0.10.1

### Patch Changes

- 92fe057: A `LoopZeroError` thrown in a route keeps its status under `loopzero dev` and `loopzero start`. The CLI server and `loopzero/server/http` hold different copies of the class, so the server treated the error as unknown and answered 500. Every instance now carries a registry symbol that `instanceof LoopZeroError` reads, whichever copy built it. (#140)

## 0.10.0

### Minor Changes

- 623d54e: `defineWorkflowJob` takes a `runId` option that reads the run id from the job input, so a route can pick the id, enqueue the job and answer with it. `defineWorkflowResumeJob` continues a run suspended at an approval gate in a worker: enqueue it with `{ runId, stepId, payload }`, and a redelivery does not apply the decision twice. Both take `onSuspended`, told the step a run stopped at so the app can ask for the decision ([#138](https://github.com/getloopscale/loopzero/issues/138)).

### Patch Changes

- 6751956: The optional `loopzero-ui` peer range accepts `^0.6.0`, so an app on `loopzero-ui` 0.6 installs without a peer conflict.
- 87d3644: A tool called over MCP is aborted when the HTTP client disconnects, for clients of the 2025 revisions and of 2026-07-28. Its handler gets the request's `signal`, which on 2026-07-28 also aborts on `notifications/cancelled`. A tool that the Tasks extension runs as a task keeps running, as before ([#139](https://github.com/getloopscale/loopzero/issues/139)).

## 0.9.3

### Patch Changes

- d175f6e: The `vite` peer range starts at 7.3.8, the first release without GHSA-p4f5-76q4-ffq7, a remote code execution through a network-exposed development server.

## 0.9.2

Never published to npm: the release stopped on a development dependency advisory, and these changes ship in the next version.

### Patch Changes

- 387e6f3: The package loads in an app that does not install its optional peer `loopzero-sdk`. The MCP handler loads the SDK only when plugins ask for a `pre_tool_call` check, and refuses the tool call with a message naming `loopzero-sdk` when it is missing ([#135](https://github.com/getloopscale/loopzero/issues/135)).
- 190440b: The `loopzero-ui` peer range admits 0.5 ([#136](https://github.com/getloopscale/loopzero/issues/136)).
- e1b71cd: On the Node server, a client that disconnects before a route's response finished aborts `request.signal` and cancels the response body stream. Neither happened, so an SSE route that releases its subscription on either one kept it, and every reconnect added another ([#134](https://github.com/getloopscale/loopzero/issues/134)).

## 0.9.1

### Patch Changes

- 94a7ab1: `createLoopZeroHandler` and its types are imported from `loopzero/server/handler`, and the Express, Fastify and Next.js adapters import it from there. On `loopzero/server/agent` the handler put `tsx` and `esbuild` in the bundle of every app that uses the agent building blocks. `loopzero/server` still exports it.
- Updated dependencies [caa0af6]
  - loopzero-agents@0.8.1

## 0.9.0

### Minor Changes

- 6ec2103: People can rate the runs of an agent, and scorers can score a share of them in production (#124). `export const feedback = {}` turns on `POST`, `GET` and `PUT` at `/api/agents/<name>/feedback`, under the agent's policy; its `scorers` take a `sampleRate` from 0 to 1. A run answers with its trace id in `x-loopzero-trace-id`, `HttpTransport.sendFeedback` rates the last run, and `loopzero feedback <agent>` lists what was said. `setFeedbackStore` with `createPostgresFeedbackStore` keeps it in PostgreSQL.

  `AgentEndpoint` gains `feedback`, so a policy that switches over every endpoint of an agent that exports `feedback` has one more case.

- 6ec2103: `createLoopZeroHandler` in `loopzero/server/handler` serves the agents of a directory from a server that already exists (#126): one function from a Web `Request` to a `Response`, with the routes, the CSRF check, the policies and the streaming of `loopzero start`, under a prefix of your choice. `serveNode` does it over `node:http`.
- 6ec2103: The devtools have a tab for the agents kept in `loopzero-agent-store`: it lists their versions and activates them (#128). An agent module may export an agent source, whose definition is looked up for each run. The devtools also open again on the Agents or Actions tab after a reload.
- 40c21d6: `loopzero` needs `loopzero-sdk` 0.8.0 or later as its peer, the floor of the `loopzero-agents` it depends on. An app that pins an older `loopzero-sdk` has to move the pin, or npm reports the peer conflict.
- 80dc3e2: An agent's MCP route can tell an MCP client how to sign in. With `export const mcpOAuth = { authorizationServers: ['https://auth.example'], scopes: ['agents:run'] }` beside `export const mcp = true`, `GET /.well-known/oauth-protected-resource/api/agents/<name>/mcp` answers the protected resource metadata (RFC 9728) to any origin, and an anonymous caller the agent's `policy` refuses gets 401 with `WWW-Authenticate: Bearer resource_metadata="..."` instead of 403. A caller the policy refuses by identity still gets 403, and an agent without `mcpOAuth` answers as before. Checking the token stays with the app's `server/context.ts` (#113).
- 6ec2103: The MCP server answers clients that speak revision `2026-07-28`, over HTTP and stdio (#119). Those clients never send `initialize`; they get the same tools, app resources, approval rule and `pre_tool_call` plugins as the 2025 ones, whose replies do not change. `protocolVersions` of `handleMcpToolsHttp` now has `2026-07-28` in its default; leave it out to serve the older revisions only. The new requests are handled by `@modelcontextprotocol/server` 2.x, a new dependency.
- 6ec2103: An agent can publish skills over MCP (#121). `export const mcpSkills = { dirs, inline }`, or `skills` in the options of `handleMcpToolsHttp` and the other MCP helpers, serves them through the Skills extension to clients of revision `2026-07-28`. Nothing is published without it.
- 6ec2103: The MCP server answers a long `tools/call` with a task (#120). `export const mcpTasks = {}` in an agent, or `tasks` in the options of `handleMcpToolsHttp` and the other MCP helpers, turns on the Tasks extension for clients of revision `2026-07-28` that declare it: the client polls with `tasks/get`, answers with `tasks/update` and cancels with `tasks/cancel`. `askMcpClient` asks the person behind the client from inside a tool. `setMcpTaskStore` with `createPostgresMcpTaskStore` lets every instance answer for a task.

  `createWorkflowTool` takes `whenSuspended`, which continues a run that suspended. Without it such a run now fails the call; it used to answer with no output.

- 80dc3e2: Resume an agent run's stream on another server instance (#112). `setRunEventStore(store)` from `loopzero/server/agent` makes each instance write the runs it streams (start, frames, end) into a shared store, and a reconnect that lands on an instance without the run replays it from `Last-Event-ID` out of that store and follows it until it ends. `setThreadRunStore(store)` does the same for each thread's active run, so a thread subscriber on another instance finds it. Both ship in memory (`createInMemoryRunEventStore`, `createInMemoryThreadRunStore`) and in PostgreSQL (`createPostgresRunEventStore`, `createPostgresThreadRunStore`, over a `pg.Pool`, tables created on first use, ended runs pruned after `retainEndedRunsMs`, default 5 minutes). Without a store nothing changes: an unknown run still answers 404.
- 6ec2103: Jobs and workflows survive a deploy (#117). `defineWorkflowJob(name, { workflow })` in `loopzero/server/jobs` runs a `loopzero-sdk` workflow with the job id as run id: the first attempt starts the run and a later one continues it after the last completed step, on any worker that shares the workflow's store. `defineJob` takes `handOffOnShutdown: true`: when the worker stops, `ctx.signal` aborts with a `JobWorkerStoppingError`, and if the handler then throws, another worker can take the job at once and the attempt is not counted. `JobContext` gains `jobId`, and `JobBackend` an optional `release`, which both first-party backends implement.

  A worker that stops now gives back the jobs it had leased and not started. It used to run all of them before `stop()` resolved.

### Patch Changes

- 6ec2103: Security: an approval is settled only through the path of the agent that raised it (#126). The approve endpoint read the policy of the agent named in the path and never checked that the approval was that agent's, so the person who started a run could approve its gated tool through another agent's path, even when the policy of the agent that asked refused them. Approvals kept in a durable registry already had the check. An approval of an agent in a subdirectory is now judged by that agent's policy too.
- ab938bc: `loopzero` accepts `loopzero-ui` 0.4 as its peer.
- Updated dependencies [6ec2103]
- Updated dependencies [9ca35d9]
- Updated dependencies [40c21d6]
- Updated dependencies [72e625d]
- Updated dependencies [9ca35d9]
- Updated dependencies [9ca35d9]
- Updated dependencies [2cabc09]
- Updated dependencies [9ca35d9]
- Updated dependencies [3bf6157]
- Updated dependencies [9ca35d9]
- Updated dependencies [b292378]
  - loopzero-agents@0.8.0
  - loopzero-http@0.2.0
  - loopzero-presenter@0.2.0

## 0.8.0

### Minor Changes

- 0b83c65: `createACPTool({ persistSession: true })` keeps one coding agent process and one ACP session across the tool's calls, so the agent remembers earlier turns; calls are queued, and the returned tool's new `close()` ends the agent. A failed turn or an agent that exited makes the next call start a new one. Without the option each call still spawns and closes its own agent (#105).
- 73ca86f: An agent that opts into MCP can publish an MCP Server Card: with `export const mcpServerCard = { name, description }` beside `export const mcp = true`, `GET /api/agents/<name>/mcp/server-card` answers `application/mcp-server-card+json` from any origin, with the app's version, the MCP route's address, `Cache-Control` and an ETag. The card skips the agent's `policy` and the MCP route keeps it. `McpServerCardDeclaration` is the declared shape (#104).
- 6496d57: The MCP server answers `initialize` with a real version instead of `"1.0"`: the app's `package.json` version on the routes the dev server, `loopzero start` and `loopzero mcp` serve, and the loopzero version otherwise. `McpToolsOptions.serverInfo` sets the version and a display `title` for a server built from a tool list, and `serveMcpStdio` takes the same options (#101).
- 11db01e: `otlpAdapter({ endpoint, headers })` in `loopzero/server/observability` exports the server's spans to any OpenTelemetry collector as OTLP/HTTP JSON at `<endpoint>/v1/traces`, for `observability.provider`. It refuses an endpoint that is not an http(s) URL. The `loopscale-cloud` adapter now extends the same batching exporter, so its `name` is typed `string` where it was the literal `'loopscale-cloud'`; the value is unchanged (#107).

### Patch Changes

- 4046e09: A tool served over MCP that returns image blocks now answers `tools/call` with MCP `image` parts ([#99](https://github.com/getloopscale/loopzero/issues/99)). The server turned any result that was not a string into JSON text, so an MCP client received the blocks as a string such as `[{"type":"image",...}]` and never saw the image. An array of SDK content blocks (`text` and base64 `image`) now maps part for part; a string or any other value is one `text` part, as before.

## 0.7.6

### Patch Changes

- Updated dependencies [f2e9b48]
  - loopzero-agents@0.7.0

## 0.7.5

### Patch Changes

- ffb35cb: The environment list in the `loopzero-agents` README now names the eleven variables the SSH and OpenShell sandbox backends pass to their local clients (`HOME`, `USER`, `LOGNAME`, `SSH_AUTH_SOCK`, three `XDG_*` and four `OPENSHELL_*`), each with a security verdict, and `PATH` lists its second reader. Doc comments in both packages no longer point at internal program documents that were removed from the repository. No behaviour changes.
- Updated dependencies [9471fe7]
- Updated dependencies [ffb35cb]
- Updated dependencies [34465ae]
- Updated dependencies [d343f07]
  - loopzero-agents@0.6.0

## 0.7.4

### Patch Changes

- 2701354: In development (`NODE_ENV=development`, which `loopzero dev` sets), an agent with no usable provider credential answers with the name of the variable to set, and the `HttpTransport` error carries the server's message, so the chat page shows it. Production keeps the generic text. (#64)
- 2701354: A fresh project starts `npm run dev` without warnings about itself. The scaffold declares its `.claude/` folder in `.loopzero/config.json` with nothing imported into the agent, and the dev server no longer reads the framework's published source maps, whose sources the packages do not ship. (#67)
- 2701354: `loopzero doctor` checks the key of the provider each agent's model names, and fails naming the agent and the variable when it is missing. With only `ANTHROPIC_API_KEY` set it used to pass a scaffold whose agent runs on `openrouter/…`. Its advice no longer mentions `loopzero auth login`, a command the CLI does not have, and an unknown subcommand now exits 1 with a message instead of exiting 0 in silence. (#63, #65)
- Updated dependencies [2701354]
  - loopzero-agents@0.5.2

## 0.7.3

### Patch Changes

- Updated dependencies [a4c467e]
- Updated dependencies [d458fda]
- Updated dependencies [83579e7]
  - loopzero-agents@0.5.0

## 0.7.2

### Patch Changes

- 279beb6: A route on the Node server reads an `application/x-www-form-urlencoded` body instead of answering 415 before its handler runs. `body` holds the form's fields, a repeated name keeping every value as multipart does, and `ctx.request` carries the bytes as they arrived, so a route can verify a Slack signature over a button press.
- 6886aad: `loopzero start` warns at startup when SIGTERM cannot reach it: in a container whose process 1 is npm, npx, pnpm, yarn or a shell-form `CMD`, the signal never arrives, so a deploy killed the job in progress instead of letting it finish, with nothing in the log. The warning names the launcher and both fixes: run `./node_modules/.bin/loopzero start` as process 1, as `loopzero docker` writes it, or start the container with an init (`docker run --init`, `init: true` in compose). (#43)

## 0.7.1

### Patch Changes

- 866f890: The optional `loopzero-ui` peer accepts 0.3, the release that ships the generic primitives (`Button`, `Sidebar`, `DataTable` and the rest) and no longer needs `@getloopscale/ui`. Before, an app on `loopzero-ui` 0.3 failed `npm install` with ERESOLVE.

## 0.7.0

### Minor Changes

- 4c5932a: Durable approvals can live in Postgres and be answered without the approve route (#38). `createPostgresApprovalStore({ pool })` keeps pending approvals in a `loopzero_approvals` table, so they outlive a restart and every instance sees them; `claim` and the new optional `ApprovalStore.claimExpired` delete and return in one statement, so one caller resumes each approval. `settleApproval(store, approvalId, decision, resume)` answers an approval from code, such as a chat button, with the same steps the route takes: an expired record gets its `onTimeout`, a second answer resolves `not_pending`, and a resume that fails puts the record back. `settleExpiredApprovals(store, resume)` settles every approval past its `expiresAt` by its `onTimeout`, for a cron, so an approval nobody answered no longer waits for someone to call the route.
- 5c15e0a: `defineDreamingCron(name, { schedule, agents })` in `loopzero/server/cron` runs the nightly memory consolidation as a framework cron (#38). At each tick it calls each agent's `reflect`, then its dreaming's `run({ trigger: 'schedule' })`, one agent after the other; under the shared cron lock the tick runs once across replicas, which a dreaming's own timer cannot promise. An agent that fails does not stop the others, and the tick then rejects naming each agent that failed.
- f9450bd: A burst of messages to one conversation can be answered as one batch (#38). `settle: { seconds, maxSeconds }` on enqueue, with a `concurrencyKey`, makes the job available `seconds` after it was enqueued and moves the pending jobs of the same name and key, which no worker has leased yet, to that same time. Three messages typed a second apart then reach a `batch` job together once the person stops typing, instead of the first being answered alone and the other two after it. No job waits longer than `maxSeconds` after its own enqueue (four times `seconds` by default), so a chat that never pauses is still answered. `ctx.queue.enqueue` and the `enqueue` mode of `handleChannelWebhook` forward it; there, a message without a `concurrencyKey` is queued at once. `settle` without a `concurrencyKey`, a non-positive `seconds` or a `maxSeconds` below `seconds` throw `InvalidSettleError`. Both `InMemoryJobBackend` and `PostgresJobBackend` support it.

### Patch Changes

- Updated dependencies [2510fab]
  - loopzero-agents@0.4.0

## 0.6.0

### Minor Changes

- 6076242: `loopzero` needs `loopzero-sdk` 0.4.1 or later as its peer, the floor of the `loopzero-agents` it depends on. The peer range was `>=0.1.0 <1.0.0`, so an app on an older SDK satisfied the peer and npm installed a second SDK copy for `loopzero-agents` (#25, #28).

### Patch Changes

- Updated dependencies [6076242]
- Updated dependencies [6076242]
- Updated dependencies [6076242]
- Updated dependencies [ccfd387]
  - loopzero-agents@0.3.0

## 0.5.0

### Minor Changes

- 938d465: `handleChannelWebhook` can accept and enqueue (#38). With `enqueue: { backend, job, eventId, concurrencyKey }` in place of `onMessage`, a delivery whose signature checked out is stored as a job holding the `ChannelMessage`, and the 200 is sent only after that. A process that stops right after answering loses no message, the platform's event id is kept as the idempotency key for a day after the job finished so a redelivery is one job, and the messages of one conversation run one at a time. A delivery that cannot be stored answers 503, which platforms deliver again. `onMessage` is now optional, and a config must pass exactly one of the two.
- 50e1188: A cron can catch up the tick it missed (#38). With `catchUp: 'latest'`, when the scheduler starts it fires the most recent tick that passed while no process ran the cron, such as during a deploy, once across replicas. Older missed ticks are not replayed, and a cron that never fired has nothing to catch up. The cron lock records which ticks fired; `CronLock` gains an optional `lastFired(name)`, which the Postgres lock implements. Without such a lock the scheduler logs a warning and fires nothing extra.
- ab28542: Jobs can now hold, group and keep what an agent answering chat messages needs (#38). Every option is opt-in, and a job that uses none of them behaves as before; both `InMemoryJobBackend` and `PostgresJobBackend` implement them.

  - `runAt` on enqueue makes the job available at that time, for a follow-up set for a given moment.
  - `concurrencyKey` on enqueue runs the jobs of one name that share the key one at a time, oldest first. Pass the conversation id and two messages of one chat are never answered at once. In Postgres a unique index on the running key holds it even when two workers pick a job in the same instant, and a lease that ran out frees the key.
  - `keepKeyForSeconds` on enqueue keeps the idempotency key that long after the job finished, so a webhook the platform delivers again returns the finished job instead of running it a second time.
  - `batch: { max }` on `defineJob` takes the pending jobs that share a leased job's `concurrencyKey` into the same run; the handler reads them in `ctx.inputs`, and `ack` or `nack` finishes all of them.
  - `maxRunSeconds` on `defineJob` makes the runner renew the lease while the handler runs, however short the worker's `lockSeconds`, and abort `ctx.signal` once that time has passed.

  `PostgresJobBackend.migrate()` adds the columns and indexes these need to an existing table.

- c650ad6: A job handler can say when to retry and when not to, without importing loopzero (#38). An error with a finite `retryAfterSeconds` is retried after that wait instead of the backend's backoff, such as a send a platform answered with 429 and a `Retry-After`; `RetryLaterError(message, seconds)` is the ready-made one. An error with `nonRetryable: true` is not retried, like `NonRetryableError`. The structural check is what lets a gateway package throw its own errors and have the runner honor them.
- 8f2b729: `loopzero/testing` exports `createTestJobQueue({ pool, jobs })` for testing an app's jobs against a real Postgres (#38). It runs the same `PostgresJobBackend` and runner as production on a table of its own, so tests in parallel do not see each other's jobs. `drain()` runs every job available now and the jobs those queue, leaving a job held by `runAt` or a retry delay queued, and `close()` drops the table. The pool is yours; the kit adds no driver dependency.

### Patch Changes

- 53dd7fa: `loopzero db` finds drizzle-kit 0.31 again. It looked the tool up through `drizzle-kit/package.json`, which that version leaves out of its `exports`, and reported the installed package as missing. It now reads `node_modules/drizzle-kit/package.json` from the project directory upward, and a lookup that does fail names the resolver's error code (#1).
- 75cf3f5: A job whose lease expired on its last attempt is failed by the next `dequeue` instead of being leased again past `maxAttempts`. A worker that died before `ack` or `nack` (a crash, a heap abort) left the job to run again, so a job that crashed the process restarted the app in a loop. `PostgresJobBackend` records it with `failed_at` and the `last_error` "lease expired on the last attempt"; `InMemoryJobBackend` drops it with a warning. `dequeue` takes `maxAttemptsByName`, the ceilings from the job definitions, which the runner passes, so the definition's `maxAttempts` decides here as it does in `nack` (#11, #24).
- 69a5e96: `loopzero` accepts `loopzero-ui` 0.2 as its optional peer. The range was `^0.1.0`, which under npm's rules for 0.x excludes 0.2.0, so `npm ci` of the latest of both failed with ERESOLVE. It is now `^0.1.0 || ^0.2.0` (#33).
- Updated dependencies [bac3c68]
- Updated dependencies [d66c8d7]
  - loopzero-agents@0.2.3

## 0.4.0

### Minor Changes

- e7fe90e: Run long-lived daemons beside the server. A file under `server/daemons/` exports `defineDaemon(name, { start })` from `loopzero/server/daemon`; `start` opens a connection, such as a bot's WebSocket, and may return a function that closes it. `loopzero build` writes `.loopzero/daemons.json`, and `loopzero start` and `loopzero dev` start every daemon, log a failing `start` with its name and try again after 1 second, then 2, 4 and so on up to 60, and call each stop function on shutdown after the job worker has finished. `ctx.queue.enqueue(name, input, { idempotencyKey })` writes a job to `jobs.backend` at once and rejects with `JobsBackendNotConfiguredError` without one. `loopzero dev --no-daemons` leaves them off.

## 0.3.0

### Minor Changes

- 9ff6374: `handleChannelWebhook` answers the endpoint handshake a platform sends as a signed POST. Give it `challenge: { slack: slackChallenge() }` beside the `slack()` validator: once the signature checks out, Slack's `url_verification` gets its challenge back as `text/plain` and `onMessage` does not run. Before, the seam answered `{ ok: true }` and Slack never subscribed the events URL.

## 0.2.0

### Minor Changes

- `loopzero/server/agent` exports `acpAgentEnv`, an environment to pass as `createACPTool({ env })`. It holds the SDK sandbox allowlist plus `LOGNAME`, `TZ`, `LC_MESSAGES` and the XDG base directories, each copied only when set, and a `PATH` cut to its absolute entries. The model key, channel tokens and every other host variable stay out of what the agent and its children inherit.

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - loopzero-agents@0.2.0

## 0.1.1

### Patch Changes

- `devtools.position` in `loopzero.config.ts` is applied. The schema accepted the option and nothing read it.
- Updated dependencies
  - loopzero-agents@0.1.1

## 0.87.1

### Patch Changes

- 6b21aee: Widen the declared `loopzero-sdk` range to `<16`, so these packages install next to SDK 14 and 15 (15.2.0 is the one tested).
- Updated dependencies [6b21aee]
  - loopzero-agents@17.6.1
  - loopzero-presenter@0.18.3

## 0.87.0

### Minor Changes

- f42eca2: `loopzero/server/http` adds `createHostedChat`, which mounts a hosted chat page from `{route, createRun, auth, assetsDir, maxBodyBytes, sessionScope}`: the shell with a CSP, named assets, a sandboxed widget frame, an auth gate, a body cap, chat id validation, identity scoping and a relay that stops the run on cancel. LoopClaw's WebChat routes now call it.

### Patch Changes

- 0c21fb4: The declared `loopzero-sdk` range now admits 12.x, which adds log export to `registerTelemetry`.
- e600f00: Widen the declared `loopzero-sdk` range to `<14`, so SDK 12 and 13 are admitted (#2861).
- 71e1ff0: `hashedSessionScope` from `loopzero/server/http` hashes with Web Crypto and returns a promise, and `createHostedChat` awaits a `sessionScope` that returns one, so `loopzero/server` no longer imports `node:crypto`.
- 3cf41ee: The `loopzero-sdk` peer range is widened to `<13`, so `loopzero-sdk@12.0.0` is supported. The capability map is measured against it, and LoopClaw flushes its output mask through the `flush` of the `wrapStreams` handle that 12.0.0 adds.
- 8198202: An offsite download validates the manifest and each file's size and checksum before writing it, and `mountAgent` answers a failed credential resolution with a fixed message and code instead of the resolver's text.
- a5df6cd: `loopzero-agents/commands` exports `sessionsGcCommand`, `parseSessionsGcArgs`, `formatGcPlan` and `formatGcJson`: the `sessions gc` command with a dry-run default, `--apply`, age and keep bounds, and a JSON or human report. `loopzero agent sessions gc` now uses it.
- b219263: The served agent routes resolve a `skills` resolver through `resolveSkillsSettings`, so a resolver that returns an SDK `SkillsSettings` object no longer throws.
- Updated dependencies [174ffe1]
- Updated dependencies [4240677]
- Updated dependencies [aee048d]
- Updated dependencies [3da4848]
- Updated dependencies [a27c849]
- Updated dependencies [14c8455]
- Updated dependencies [4b6d720]
- Updated dependencies [ceea125]
- Updated dependencies [6b96f5b]
- Updated dependencies [0c21fb4]
- Updated dependencies [e600f00]
- Updated dependencies [62fccae]
- Updated dependencies [b219263]
- Updated dependencies [8dc87ef]
- Updated dependencies [eb5ac75]
- Updated dependencies [f38afcb]
- Updated dependencies [e446a52]
- Updated dependencies [60fc3f6]
- Updated dependencies [f28828e]
- Updated dependencies [a39c1b8]
- Updated dependencies [9634360]
- Updated dependencies [2a43faa]
- Updated dependencies [ec8af29]
- Updated dependencies [a4e3120]
- Updated dependencies [a8a868b]
- Updated dependencies [ea092d6]
- Updated dependencies [3d82459]
- Updated dependencies [4cc5b0e]
- Updated dependencies [638e3aa]
- Updated dependencies [71e1ff0]
- Updated dependencies [1077038]
- Updated dependencies [299d837]
- Updated dependencies [3cf41ee]
- Updated dependencies [0a85dfa]
- Updated dependencies [999c6cc]
- Updated dependencies [3d21f1d]
- Updated dependencies [6cf27f7]
- Updated dependencies [a5df6cd]
- Updated dependencies [eac2131]
- Updated dependencies [6d9bc5a]
- Updated dependencies [894aa62]
- Updated dependencies [049512b]
- Updated dependencies [f95f007]
  - loopzero-agents@17.5.0
  - loopzero-presenter@0.18.2

## 0.86.1

### Patch Changes

- 194e124: Widen the `loopzero-sdk` range to `<12` so projects on SDK 10 and 11 install without `--force`.
- Updated dependencies [17bb676]
- Updated dependencies [194e124]
  - loopzero-agents@17.4.1
  - loopzero-presenter@0.18.1

## 0.86.0

### Minor Changes

- 69eb280: Admit `loopzero-sdk` 6 through 9: the ranges are now `>=5.32.0 <10`, so npm installs these packages next to the current SDK without `--legacy-peer-deps`. The boot-time SDK compatibility check reads the bounded range, accepting 9 and refusing 10.

### Patch Changes

- 1722630: `handleMcpToolsHttp` and `serveMcpToolsStdio` accept `plugins` (and `hookContext`), so a plugin's `pre_tool_call` guard also applies to `tools/call` over MCP.
- Updated dependencies [2ed0a6c]
- Updated dependencies [8113c1d]
- Updated dependencies [41bf88d]
- Updated dependencies [5a3cc72]
- Updated dependencies [8b414d6]
- Updated dependencies [9847db2]
- Updated dependencies [1ccf50d]
- Updated dependencies [944c129]
- Updated dependencies [d7fbd1e]
- Updated dependencies [acc7d33]
- Updated dependencies [f964142]
- Updated dependencies [dfefae4]
- Updated dependencies [b659aff]
- Updated dependencies [216a77b]
- Updated dependencies [b3fb684]
- Updated dependencies [f403351]
- Updated dependencies [8cbfd07]
- Updated dependencies [07529d9]
- Updated dependencies [6bcd578]
- Updated dependencies [69eb280]
- Updated dependencies [50aa29d]
- Updated dependencies [2bf24a3]
- Updated dependencies [69eb280]
  - loopzero-agents@17.4.0
  - loopzero-http@2.10.0

## 0.85.2

### Patch Changes

- Updated dependencies [88d3d87]
  - loopzero-presenter@0.18.0
  - loopzero-agents@17.3.1

## 0.85.1

### Patch Changes

- 1af4cdc: `PostgresJobBackend.dequeue` leases at most `batchSize` jobs again. When the table statistics said it held one row, Postgres planned the claim as a nested loop that ran the `FOR UPDATE SKIP LOCKED` pick once per row, so a dequeue of one could lease every due job and keep the extra ones locked with no worker on them until their lock expired.

## 0.85.0

### Minor Changes

- 5e2d8c1: Pending `@HumanInTheLoop` approvals can now survive a restart and be answered from another instance. `createFileApprovalStore(dir)`, `createDurableApprovalRegistry(store)` and `configureApprovalRegistry(registry)` are exported from `loopzero/server/agent`; with a durable registry a gated call is recorded and the run ends deferred, and `POST /api/agents/<name>/approve/<id>` resumes the session with the decision (an expired record is settled by its `onTimeout`, an unknown `schemaVersion` answers 409). The in-process registry stays the default. `loopzero-agents`: `streamAgentUIMessages` accepts `hitl.onDefer` and `toolDecisions`, and the HITL plugin does not gate a call a person already approved on resume.
- 1ce4f22: `handleMcpToolsJsonRpc`, `handleMcpJsonRpc` and `handleMcpStdioLine` take an optional `McpToolsOptions` (`plugins`, `hookContext`). The `pre_tool_call` hooks of those plugins run before each MCP `tools/call`; a block or a throwing hook answers with `isError: true` and the tool does not run. `tools/list` is unchanged.

### Patch Changes

- 58b577e: Require `loopzero-sdk` ^5.32.0, which exports `runPreToolCall`.
- e562c5f: Generated Deno cron entries encode names, schedules and paths as string literals, and the foreign-surface reader checks and reads one open descriptor.
- 1e069ee: Raise the `loopzero-sdk` floor to 5.32.0, the release the HITL defer veto ships in (#1959).
- Updated dependencies [58b577e]
- Updated dependencies [e562c5f]
- Updated dependencies [5e2d8c1]
- Updated dependencies [1e069ee]
- Updated dependencies [8c164e6]
  - loopzero-agents@17.1.0

## 0.84.0

### Breaking Changes

- ba10ee8: `vite`, `@vitejs/plugin-react`, `typescript` and `tsx` are now optional peer dependencies of `loopzero`, so apps that only use `loopzero/server/*` no longer install them. Apps that run the CLI must list them in `devDependencies`; `loopzero dev`, `build` and `preview` exit with a message naming the missing package and the install command. `create-loopzero` templates now list them. `loopzero start` needs `tsx` too and names it if missing; the CLI no longer loads `tsx` at startup, only after this check.

### Minor Changes

- a005b6c: `createACPTool` resolves the agent command on absolute `PATH` entries only, and `loopzero/server/agent` exports `resolveAgentCommand`. A relative command or one that is not found closes the transport with `AcpTransportClosedError` before anything is spawned, and the agent's `PATH` keeps only its absolute entries. Windows keeps its previous behaviour.
- 61578b9: Add i18n to `loopzero/client`: `defineI18n` (a missing key in any locale is a type error), `I18nProvider`, `useI18n().t`, `negotiateLocale` (stored preference, then browser), and locale-aware `formatDate`, `formatNumber` and `formatRelativeTime`.
- 8500380: `PostgresJobBackend` has `defer`, `restore` and `reschedule` to hold, release and bring forward pending jobs in the caller's transaction, skipping leased jobs.

  `defer` and `reschedule` clear an expired lease on the jobs they move, so a late `ack` or `nack` cannot overwrite the new time. `reschedule` takes `ahead: { name, where }` to place a job one second before the earliest of the other pending jobs. It locks those jobs (skipping leased ones) in the caller's transaction, then updates the job, so a dequeue in between cannot lease them.

- 8c90284: `loopzero/server/agent` exports `handleMcpToolsHttp`, which handles a whole MCP HTTP request (405, `-32700`, batch `-32600`, 202 for notifications). The shared MCP dispatcher now negotiates `protocolVersion` on `initialize`, answers `ping`, sends no reply to a message without `id` (202 over HTTP, no line over stdio) and sets `isError: false` on a successful `tools/call`.
- 7eb19f7: Add `objectToFormData` and `FormDataEncodingError` to `loopzero/client`: the encoder that round-trips through the server's `formDataToObject`, so a client can post files to a server action. An array of objects throws `FormDataEncodingError` instead of encoding something the decoder reads back as `[]`.

### Patch Changes

- 62177a8: The generated Deno cron entry imports the jobs runtime through an `npm:` specifier and gives each handler `ctx.queue`, wired to the `jobs.backend` of the effective config (base `loopzero.config.ts`, with the `loopzero.config.<NODE_ENV>.ts` override winning). Jobs a handler enqueues flush after it succeeds, are discarded when it throws, and carry the run's trace. Packages a config reaches through a literal `import("pkg")` are mapped too, and an environment override is ignored when `loopzero.config.ts` is absent, as `loadConfig` does.
- a39007d: `JobContext` and `CronContext` now have `queue`, so a job or cron handler can enqueue jobs. Jobs buffered with `ctx.queue.enqueue` go out after the handler returns and are dropped if it throws; `enqueueInTransaction` writes through your own transaction. A cron without `jobs.backend` gets a `queue` whose calls reject.

  The generated Deno cron entry loads the `jobs.backend` of `loopzero.config.ts` (and the `loopzero.config.<NODE_ENV>.ts` override selected at run time), so `ctx.queue` works in Deno crons.

- 134aaff: `loopzero sessions gc` awaits the now-async `planTranscriptGC`.
- e500a45: Put `loopzero` under the public-surface gate with a committed `public-surface-baseline.json`: a `0.Y` package needs a `minor` changeset to remove or change a stable export. `SqliteUsageStorage`, `ChannelManager` and the `loopzero/boot` handler types are tagged `@experimental`, and the README Status section lists experimental exports by entry.
- 2238e9d: `startTestServer` now accepts a server as ready only when this attempt's child answers (a per-attempt token), binds the requested dev port strictly, reports bind conflicts as port substitution so they retry, and on Windows terminates and confirms the whole process tree in `close()`.
- Updated dependencies [ce037a8]
- Updated dependencies [3cd7f4c]
- Updated dependencies [d9ed271]
- Updated dependencies [74fe8d3]
- Updated dependencies [1015eae]
- Updated dependencies [07135e7]
- Updated dependencies [62177a8]
- Updated dependencies [8f2a882]
- Updated dependencies [70bf073]
- Updated dependencies [f478270]
- Updated dependencies [2b8c4f0]
- Updated dependencies [adbc836]
- Updated dependencies [0aa7583]
- Updated dependencies [8193477]
- Updated dependencies [260bd0d]
- Updated dependencies [539d27a]
- Updated dependencies [789a453]
- Updated dependencies [c2d84b5]
- Updated dependencies [e1daf45]
- Updated dependencies [31f7697]
- Updated dependencies [df1beb2]
- Updated dependencies [869d1ab]
- Updated dependencies [459cfc7]
- Updated dependencies [3ae5df4]
- Updated dependencies [134aaff]
- Updated dependencies [bfefc06]
- Updated dependencies [8af3269]
- Updated dependencies [690ec8d]
- Updated dependencies [6d79a82]
- Updated dependencies [6853572]
- Updated dependencies [8e257c4]
- Updated dependencies [4ecaab5]
- Updated dependencies [d040fd1]
- Updated dependencies [dd923ed]
- Updated dependencies [efead22]
- Updated dependencies [08a149c]
- Updated dependencies [e142476]
- Updated dependencies [4022962]
- Updated dependencies [57a44ea]
- Updated dependencies [b6443f4]
- Updated dependencies [5eecde7]
- Updated dependencies [75105ca]
- Updated dependencies [6228390]
- Updated dependencies [0ce1fcf]
- Updated dependencies [f0654a1]
- Updated dependencies [2fd4868]
- Updated dependencies [af91f47]
- Updated dependencies [4a234f3]
- Updated dependencies [c5e3952]
- Updated dependencies [e28f5b8]
- Updated dependencies [ef547c3]
- Updated dependencies [7df99e5]
- Updated dependencies [45600f9]
- Updated dependencies [caf098d]
- Updated dependencies [892eba7]
- Updated dependencies [45f7995]
- Updated dependencies [5a98849]
- Updated dependencies [b8935bf]
  - loopzero-agents@17.0.0
  - loopzero-http@2.8.0
  - loopzero-presenter@0.17.0

## 0.83.1

### Patch Changes

- dbb67ba: Fix `loopzero build` failing with `Identifier "Page__id_" has already been declared` when two pages share a dynamic folder name under different parents (`tasks/[id]`, `plans/[id]`). The route manifest now suffixes a colliding component identifier.
- Updated dependencies [c476d68]
- Updated dependencies [64e2c77]
- Updated dependencies [3159920]
- Updated dependencies [5e016b1]
- Updated dependencies [1c93a6d]
- Updated dependencies [72370bb]
- Updated dependencies [6e1791d]
  - loopzero-agents@16.13.0
  - loopzero-http@2.7.0
  - loopzero-presenter@0.16.0

## 0.83.0

### Minor Changes

- 3a7bfbe: `handleChannelWebhook` now also accepts `{ agent, platform }` as its second argument, for apps that serve the webhook on their own route. A string path works as before.
- 379accc: Add an optional `JobBackend.cancelInTransaction(client, { name, idempotencyKey })` and `ctx.queue.cancelInTransaction`. They remove a queued job inside the caller's transaction while no worker ever leased it, and answer whether one was removed. `PostgresJobBackend` implements it.
- 3555fcd: `discoverOidcProvider` now checks every endpoint it returns (`authorization_endpoint`, `token_endpoint`, and `userinfo_endpoint`, `jwks_uri`, `end_session_endpoint` when present) and throws the new `OidcInsecureEndpointError` unless the URL is https or loopback (`localhost`, `[::1]`, `127.0.0.0/8`, never `0.0.0.0`). `isSafeOidcUrl` is exported too.
- 6163d3a: `loopzero/server/webhook` now exports `verifyHmacSha256`, `decodeBase64Signature` and `decodeHexSignature` (and the `DecodeSignature` and `DecodeResult` types), so a webhook source the package does not ship can reuse the framework's constant-time, rotation-aware HMAC check. The `loopzero-gateways` scaffold skill shows a custom verifier built on it.

### Patch Changes

- Updated dependencies [5b6e883]
- Updated dependencies [8854467]
- Updated dependencies [5f102db]
- Updated dependencies [c46c058]
- Updated dependencies [8d53eb9]
- Updated dependencies [8f1f165]
  - loopzero-agents@16.10.0
  - loopzero-http@2.6.0
  - loopzero-presenter@0.15.0

## 0.82.0

### Minor Changes

- 8d830b1: Breaking: remove the test-only reset helpers from every published entry. They stay in their source modules for this repository's tests.

  - `loopzero/server`: `_resetMiddlewareCacheForTests`, `_resetUninvocableWarningsForTests`, `_resetRouteScanCacheForTests`, `_resetKeyCacheForTests`, `_resetWarnOnceForTests`, `_resetCacheEngine`, `_resetEnvCache`
  - `loopzero/server/auth`: `_resetKeyCacheForTests`
  - `loopzero/server/http`: `_resetMiddlewareCacheForTests`, `_resetUninvocableWarningsForTests`
  - `loopzero/server/observability`: `_resetWarnOnceForTests`
  - `loopzero/server/scan`: `_resetRouteScanCacheForTests`

- 0b31263: Add `loopzero/testing` with `startTestServer`, which boots the app's own `loopzero dev` or `loopzero start` on a free port for an app's end-to-end tests, and `TestServerBootError`.

### Patch Changes

- Updated dependencies [4e4d1fa]
- Updated dependencies [36444c2]
- Updated dependencies [3811739]
- Updated dependencies [8d43d6a]
  - loopzero-agents@16.9.0
  - loopzero-presenter@0.14.0

## 0.81.0

### Minor Changes

- 0c9c6dc: `loopzero db` gains `studio` (with `--host`/`--port`), `check`, and `reset --force`, which runs `<serverDir>/db/reset.ts` with the same storage preload as `seed`.

### Patch Changes

- Updated dependencies [27de3e9]
  - loopzero-presenter@0.13.0
  - loopzero-agents@16.8.1

## 0.80.2

### Patch Changes

- ee2cf60: `SUPPORTED_SDK_RANGE` now mirrors the `^5.17.0` peer floor, so `loopzero start` refuses `loopzero-sdk` 4.x and 5.0 to 5.15.2 at boot instead of failing on the first agent request.
- Updated dependencies [8742832]
- Updated dependencies [5d55198]
- Updated dependencies [82e9aa1]
- Updated dependencies [7ff03d4]
- Updated dependencies [bf0d475]
- Updated dependencies [f24d02c]
- Updated dependencies [2aacc53]
- Updated dependencies [5d55198]
  - loopzero-agents@16.6.0
  - loopzero-http@2.5.0
  - loopzero-presenter@0.12.0

## 0.80.1

### Patch Changes

- 90e7844: The `loopzero-sdk` peer floor is now `^5.17.0`, matching `loopzero-agents`, which needs the SDK's E2B exports.
- Updated dependencies [24f9a0e]
  - loopzero-agents@16.5.1

## 0.80.0

### Minor Changes

- 1aea7a2: `jobs.worker.shutdownTimeoutMs` sets how long `loopzero start` waits on `SIGTERM` for the job in progress to finish before it closes storage and exits. It was fixed at 20 seconds, so a restart cut any longer job. The default stays 20 seconds. (#1292)

### Patch Changes

- 42b14d3: `loopzero-agents` adds three things an agent uses inside its own turn. `loopzero-agents/code-mode` exports `createCodeMode`, moved from `loopzero`. A script that calls tools as `api.<name>(input)` returns only its result to the model, and every call still passes the required permission gate. `loopzero-agents/code-mode-quickjs` exports `createQuickJsSandbox`, which runs each script in a fresh QuickJS-WASM runtime with nothing of the host visible (no `require`, `process`, `fetch` or timers). A run is bounded at 10 s wall clock (host calls included), 32 MiB of memory and 16 api calls. Every failure is a typed `CodeModeSandboxError` whose `code` is `script_error`, `timeout`, `memory_limit`, `call_limit` `unserialisable_result` or `cancelled`. A run ends with `cancelled` when the `signal` passed to `Sandbox.run(code, api, { signal })` aborts, and each host call receives a signal of its own that aborts when the run ends for any reason, so a tool still in flight after a timeout is told to stop. `createCodeMode`'s tool forwards the run's `ctx.signal` to the sandbox and to each tool a script calls. Its two VM packages, `quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync` at 0.32.0, are optional peers, and no other entry point loads them. `loopzero-agents/tools` adds `createDelegateAllTool`, `delegate_all`: 1 to 4 delegations started together and answered together in input order. A refused task comes back as `{ agent, ok: false, error, message }` beside the others, and the same `defaults` apply to each task, so a `budget` bounds each task, not the call. It hands the run's `ctx.signal` to each `DelegationPort`, whose `run(message, { signal })` takes it as an optional second argument. (B-386)

  `loopzero/server/agent` keeps every export name. Its `code-mode` module now re-exports `loopzero-agents/code-mode`, so `createCodeMode` takes the SDK's `CustomTool` (a loopzero tool is still accepted). Its `tool.handler` still resolves to a `string` (the new `CodeModeTool` type). `CodeModePermissionDeniedError` now extends `LoopZeroAgentError`, with `code: 'CODE_MODE_PERMISSION_DENIED'` and `isRetryable: false`. Its name and message are unchanged.

- a08d373: The `loopzero-sdk` floor is now 5.14.0, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. LoopClaw's plugin install (`installPlugin`, B-391) needs the SDK to import a trusted manifest entry, which 5.14.0 added; the bottom-of-range install now agrees with the root override.
- dee3337: The `loopzero-sdk` floor is now 5.15.1, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.1 recovers several Gemini `<ctrl42>call` calls under one marker and keeps that text out of `text_delta` while streaming. `loopzero-agents/persistence` now re-exports `SqliteSessionStore` and `SqliteSessionStoreOptions`, and `loopzero-agents/sandbox` re-exports `DockerSandbox`, `DockerRunner`, `DockerRunResult` and `DockerSandboxConfig`, which the SDK added in 5.15.0.
- ef05872: The `loopzero-sdk` floor is now 5.15.3, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.3 bounds the wait for a model response's headers (30 s by default), so a request whose response never starts fails with a retryable `NetworkError` and is retried, instead of holding the turn for up to 300 s.
- Updated dependencies [be2ce10]
- Updated dependencies [42b14d3]
- Updated dependencies [ef5a02e]
- Updated dependencies [7e0f84c]
- Updated dependencies [3ad5b56]
- Updated dependencies [bbe27df]
- Updated dependencies [93cf651]
- Updated dependencies [2fbeb17]
- Updated dependencies [1c3553b]
- Updated dependencies [1c3553b]
- Updated dependencies [a08d373]
- Updated dependencies [dee3337]
- Updated dependencies [ef05872]
  - loopzero-agents@16.4.0
  - loopzero-http@2.4.0
  - loopzero-presenter@0.11.0

## 0.79.0

### Minor Changes

- 19bbeec: `jobs.worker.shutdownTimeoutMs` sets how long `loopzero start` waits on `SIGTERM` for the job in progress to finish before it closes storage and exits. It was fixed at 20 seconds, so a restart cut any longer job. The default stays 20 seconds. (#1292)

## 0.78.1

### Patch Changes

- dee6684: `loopzero` requires `loopzero-sdk` ^5.13.0, the floor its `loopzero-agents` now declares for the sandbox surface (`shellEscapePosix`, `SandboxBackend.dispose` and `networkPolicy`) (#1130, #1131).
- Updated dependencies [dee6684]
  - loopzero-agents@16.2.0

## 0.78.0

### Minor Changes

- c090f80: A job handler can extend its lease with `ctx.extendLease(seconds)`. `lockSeconds` is one value for the whole worker, so a job that may run for 30 minutes forced a one-hour lock on every job, and a worker that crashed left its job unavailable for that hour. A handler that is still making progress now keeps the job, and the deadline of `ctx.signal` moves with the lease. The call rejects with `JobLeaseLostError` (and aborts the signal) when another worker holds the job. `JobBackend` gains an optional `extendLease`, implemented by `PostgresJobBackend` (fenced by the lease token, on the database clock) and `InMemoryJobBackend`; without it the call rejects with `JobLeaseExtensionUnsupportedError` (#1132).

### Patch Changes

- af27d6f: `loopzero dev` reads `PORT`, with the same precedence `loopzero start` has: `--port`, then `PORT`, then `port` in `loopzero.config.ts`. It listened on `config.port` whatever `PORT` said, so a script or container that set `PORT` for both commands got it from only one of them. Both commands now resolve the port through one function (#1134).
- 6d0b8b1: `PostgresJobBackend.fromStorageManager` can be called in `loopzero.config.ts`, where `jobs.backend` is declared. The framework applies the config's `storage` block only after the module has been evaluated, so the call resolved the pool too early and the config failed to load with `Database "main" not configured`. When the manager has no configuration yet, the pool is now resolved on the first query, which `loopzero start` and `loopzero dev` make when they create the table at boot, and the same errors surface there. A configured manager still resolves it at once. `StorageManager` gains `isConfigured()` (#1133).

## 0.77.4

### Patch Changes

- 292cbee: `loopzero build --target netlify` places its `/api/*` redirect ahead of a `/*` catch-all already in the project's `netlify.toml`, and a rebuild moves one an earlier build appended after it. Netlify applies the first rule that matches, so with a project catch-all no route reached the function (#1123).

## 0.77.3

### Patch Changes

- 4926609: A server action gets `ctx.queue` when `jobs.backend` is set, under `loopzero start` and `loopzero dev`, and the handler `ctx` of `action()` and `defineAction` is typed `RouteContext`, like a route's. Jobs an action enqueues reach the backend after a successful response and are discarded when the action fails. Before, `ctx` was `unknown` and `ctx.queue` was `undefined` (#1096).
- 1cc434a: The entries the `vercel`, `netlify`, `cloudflare`, `bun`, `deno-deploy` and `aws-lambda` targets emit answer `GET /__loopzero/health` and `GET /__loopzero/ready` like `loopzero start`, and the Vercel and Netlify routing sends both paths to the function. Both used to answer `200 text/html` from the SPA. A `ready` probe in `loopzero.config.ts` cannot be carried to these targets, so `loopzero build` names it as not applied and `/__loopzero/ready` answers 503 there instead of claiming ready (#1097).

## 0.77.2

### Patch Changes

- 956d287: `loadConfig` reads `loopzero.config.ts` in a package without `"type": "module"` on a Node that cannot strip types (below 22.18). tsx loads it as CommonJS there and the default export arrives wrapped, so the config was replaced by the defaults without a message and every command ran on `server/`, `app/` and the default port. The wrapper is now unwrapped, and a default export with a `default` key beside other keys, or a non-object default in `loopzero.config.<NODE_ENV>.ts`, fails with `LoopZeroConfigError` naming the file instead of being ignored. (#1100)

## 0.77.1

### Patch Changes

- e2dc4e5: `loopzero build` no longer deletes the agent context in `.loopzero/`. It emptied the whole directory before writing its output there, so the first build of a fresh scaffold removed `LOOPZERO.md`, `rules/` and `personalities/`. The build now keeps `LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/` and `hooks.json`, plus local agent state such as `memory/`, `LOOPZERO.local.md` and `mcp-tokens.json`. (#1079)
- ef7574b: The Dockerfile `loopzero docker` writes builds and runs a create-loopzero scaffold. It ran `npx loopzero build`, which installed and ran the unrelated npm package `loopzero` and failed the image build; it now calls `./node_modules/.bin/loopzero` for `build` and `start`. The runner stage copies the top-level directory of the configured `serverDir` and `agentsDir` (`src` in the scaffold) instead of a hardcoded `server/`, copies `pnpm-workspace.yaml` for pnpm projects, and sets `HOST=0.0.0.0` so the server answers outside the container. The generated `.dockerignore` sends the agent context in `.loopzero/` to the build and keeps local agent state and old build output out. (#1069)
- 9bd0f95: `loopzero add` installs the first-party plugins, by scoped name (`loopzero add loopzero-plugin-db-drizzle`) or short name (`loopzero add plugin-db-drizzle`): canvas, copilot, db-drizzle, email, forms, payments, realtime and voice. The help text and the Plugins page documented `loopzero add loopzero-plugin-payments`, but the whitelist held only the five bundled build targets and the name check refused every scoped name. Other scopes are still refused. (#1076)
- Updated dependencies [0ea22e5]
  - loopzero-http@2.3.1

## 0.77.0

### Minor Changes

- 6b47e66: `ctx.queue.enqueueInTransaction(client, name, input, opts)` writes a job through `client`, a connection inside a transaction the caller opened, so the job commits or rolls back with the caller's own rows. `PostgresJobBackend.enqueueInTransaction(client, input)` is the backend form, and `JobBackend` gains it as an optional method. The per-request outbox hands jobs over after the response on another connection, so a route could commit a row and lose its job; with this, a committed row always has its job. A backend without the method rejects with `TransactionalEnqueueUnsupportedError` (`code: "TRANSACTIONAL_ENQUEUE_UNSUPPORTED"`). (#1077)
- 86f4b49: `GET /__loopzero/ready` answers 503 when the app's dependencies are down. Under `loopzero start` and `loopzero dev` it pings the configured `jobs.backend` when the backend has `ping()` (`PostgresJobBackend` runs `SELECT 1`; `JobBackend` gains `ping` as an optional method) and calls the `ready` probe an app declares in `loopzero.config.ts`, a function resolving to a boolean. Before, `start` registered only the liveness route, so readiness answered 200 with Postgres stopped and nothing could register a probe. `loopzero dev` now serves `/__loopzero/health` and `/__loopzero/ready` too; both used to return the SPA's HTML. (#1071)

### Patch Changes

- 61fc101: `loopzero generate sandbox` writes a tool that asks for bubblewrap confinement through `createSandboxBackend({ mode: 'workspace-write' })` and checks `resolveSandboxPosture` before every command. Where bubblewrap is missing or cannot run, the tool throws `SandboxNotAvailableError` instead of running the command on the host; setting `LOOPZERO_SANDBOX_ALLOW_UNCONFINED=1` opts into unconfined execution. The template used `LocalSandbox`, which the SDK documents as not an isolation boundary, while its tool description told the model the sandbox was isolated and its comment told the developer it was safe: a generated tool wrote into the app directory, read `/etc/passwd` and resolved DNS. The generated text now says what confinement covers and that the command can still read what the user can read. Files generated before this release keep the old code; regenerate them or switch them to `createSandboxBackend` by hand. (#1070)
- 465bab8: A `route()` handler's `ctx` is typed `RouteContext`, exported from `loopzero/server/define`. It was `unknown`, so the documented `ctx.queue.enqueue(...)` failed with TS18046 and apps had to cast `ctx`. `RouteContext` is open to declaration merging: an app that sets `jobs.backend` declares `queue: import('loopzero/server/jobs').QueueClient` on it once, and keys nobody declared read as `unknown`. `RouteConfig`'s default context type is `RouteContext` as well, and `callProcedure` hands the handler an empty context when the caller supplies none, as the HTTP path does. The `JobRegistry` JSDoc now shows the augmentation on `loopzero/server/jobs`. (#1073, #1074)
- da9a796: `loopzero start` and `loopzero dev` call `migrate()` on the configured `jobs.backend` once at boot, before serving a request or starting the worker. A `PostgresJobBackend` set up as the README shows now creates its `loopzero_jobs` table by itself; before, the worker logged `relation "loopzero_jobs" does not exist` on every tick and each enqueued job was dropped after the route answered 2xx. If `migrate()` rejects, the boot fails with `JOB_BACKEND_SETUP_FAILED` and names the cause. Remove any `await backend.migrate()` from `loopzero.config.ts`: `loopzero build` loads that file too and needed a database because of it. `migrate()` also retries when another replica creates the table at the same moment. (#1072)

## 0.76.3

### Patch Changes

- 952e4c2: `loopzero generate controller` names every package a controller build needs that the project's `package.json` does not declare: `loopzero-http` and `reflect-metadata`, plus `@swc/core` as a dev dependency. It prints the install command for the project's package manager, read from its lockfile. It used to check whether `loopzero-http` resolved, and in an npm-installed scaffold it always does because `loopzero` depends on it, so the notice never appeared and `loopzero build` failed on the missing `@swc/core`. (#986)

## 0.76.2

### Patch Changes

- a71ab34: `loopzero generate ws` writes a handler built with `websocket()` from `loopzero/server/define`. The old file imported `defineWebSocket` from `loopzero/server`, which no public entry point exports, so it failed to load and the socket closed on connect. `loopzero generate controller` writes a controller that `loopzero build` accepts: `@Controller()` serves it at `/api/<name>`, and a generated guard refuses every request with 403 until you replace it with your own guard or `@Public()`. The old `@Controller('<name>')` with no access decision failed the build twice, once for a prefix the runtime never routes to and once for an undeclared access decision. When the project does not depend on `loopzero-http`, which the scaffold does not install, `generate controller` says so and prints the install command. The route, action, agent, toolbox and sandbox templates import from `loopzero/server/define` instead of the deprecated `loopzero/server` entry. (#986)
- Updated dependencies [cbb431c]
  - loopzero-agents@16.1.1

## 0.76.1

### Patch Changes

- dcb732b: `defineCachedRoute` now runs the handler once per cache key when requests for that key arrive together, within one process and one `defineCachedRoute` call. Before, 10 concurrent misses of one key ran the handler 10 times, and 10 concurrent stale hits started 10 background revalidations. Requests that arrive while a key's handler is running wait for it and each build their own `Response` from the cached value (`X-LoopZero-Cache: MISS`). When the response is not cacheable (it carries `Set-Cookie`, streams, has an uncached error status, or `cacheable` refuses it), it stays with its own request, and each waiting request runs the handler itself. When the handler throws, every waiting request rejects with the same error, unless the first request's own client aborted. That exception needs a request signal, so it does not apply to a Node `IncomingMessage`. A stale key starts one background revalidation at a time, and the key is freed when the run settles. A background revalidation that fails keeps the stale entry and is now reported once per route with `console.warn`, naming the method and path but not the cache key (which carries the query string and varied header values), where before it was swallowed. (B-667)
- 377b9ba: `loopzero generate resource` refuses a project without `<serverDir>/db/index.ts` (or `.tsx`/`.js`) before writing anything. The routes it writes import `db` from that file, and the command neither created nor checked it, so it reported `Created resource` and the next `loopzero build` failed with `Could not resolve "../../db/index.js"`. The refusal names the file and prints a minimal `export const db` for the project's dialect (Drizzle over `better-sqlite3` for SQLite, `node-postgres` for PostgreSQL). (#1038)
- b7291d0: `loopzero generate` writes route, action, page, ws, controller, agent, toolbox, workflow, eval, sandbox and memory files under the directories `loopzero.config.ts` declares (`serverDir`, `appDir`, `agentsDir`). They were hardcoded to `server/`, `app/` and `agents/`, so in the `create-loopzero` scaffold (`src/server`, `src/app`) the file landed where no scanner looks and the CLI reported success. `generate agent` now writes `<agentsDir>/<name>.ts`, the file served at `/api/agents/<name>` as its comment says, and the agent carries a placeholder `policy` that refuses every caller until you declare one; the old `server/agents/<name>.agent.ts` was never served. A `loopzero.config.ts` that cannot be loaded is refused by name. (#1031)
- b3aa155: `useDatabase(name, postgresql({ url }))` no longer exits the process when Postgres drops its connection. db0's Postgres connector opens one `pg.Client` with no `error` listener, so a restart, a failover or `pg_terminate_backend` took the process down. For a `postgresql` database `useDatabase` now opens the client and attaches a listener that logs a structured warning (`component: "loopzero:storage"`, the database name, the Postgres error code). db0 keeps the closed client, so later queries on that database still fail until restart; use `usePostgres` for a pool that reconnects. (#1051)
- 5d5a338: A `pg.Pool` passed to `new PostgresJobBackend({ pool })` or `createPostgresCronLock(pool)` no longer exits the process when Postgres drops one of its idle connections. Neither attached an `error` listener, so with the job worker polling the pool since 0.76.0 a Postgres restart, a failover or `pg_terminate_backend` took `loopzero start` down. When the pool has no `error` listener, both now attach one that logs a structured warning (`component: "loopzero:jobs"` or `"loopzero:cron"`, the table, the Postgres error code), and the next query reconnects. A listener you attached first stays the only one. (#1037)

## 0.76.0

### Minor Changes

- 2814a75: Crons fire once per tick across replicas when the processes share a lock. `loopzero start` used to schedule every cron in every process, so two replicas ran each tick twice. The new `cron.lock` config takes a `CronLock`, and `createPostgresCronLock(pool)` from `loopzero/server/cron` provides one backed by a `loopzero_cron_runs` table. When `jobs.backend` is a `PostgresJobBackend` and `cron.lock` is unset, `start` uses a lock on the backend's pool; `cron.lock: false` opts out. A tick whose lock cannot be acquired is skipped and logged instead of firing unguarded. A single process without a shared backend behaves as before, and the boot log now says whether the crons are guarded. (#1016)
- f273c44: **Behavior change:** `loopzero db migrate` now runs `drizzle-kit migrate`, which applies the SQL files `loopzero db generate` writes and records them in `drizzle.__drizzle_migrations`. It used to run `drizzle-kit push`, which diffs the schema straight into the database, ignores the generated files and keeps no journal. A script that relied on `db migrate` to push the schema without migration files should call the new `loopzero db push`, which runs `drizzle-kit push` as before. `loopzero db seed` runs `<serverDir>/db/seed.ts` instead of a hardcoded `server/db/seed.ts`, so it finds the seed file in the scaffold's `src/server` layout. (#1021)
- d3bbbaa: `loopzero dev --crons` schedules the crons declared under `<serverDir>/crons/` and `<agentsDir>/schedules/` in the dev server. Without the flag, `dev` now prints how many crons are declared and that they are not scheduled, instead of saying nothing. Scheduling stays opt-in so a cron with a side effect does not fire on every dev boot. Cron files load once at boot; an edit applies after a restart. (#1017)
- ac8f0f6: A worker whose job lease expired can no longer ack or nack the job after another worker leased it again. `ack` and `nack` filtered on the job id alone, so a slow handler that outlived `lockSeconds` deleted the job when it acked while the second worker was still running it, and the second worker's outcome was lost. Every `JobLease` from `PostgresJobBackend` and `InMemoryJobBackend` now carries a `leaseToken`; `ack(jobId, { leaseToken })` and `nack(jobId, { error, leaseToken })` reject with the new `JobLeaseLostError` (exported from `loopzero/server/jobs`, code `JOB_LEASE_LOST`) and leave the job alone when that lease no longer holds it. `createJobRunner` passes the token and logs a lost lease as a structured warning instead of failing the tick. A call without a token behaves as before. `PostgresJobBackend.migrate()` adds the `lease_token` column to a table created by an earlier version. (#1012)
- 920900f: `PostgresJobBackend` keeps a job that failed for good instead of deleting it, and waits before a retry. A job whose attempts were exhausted, or whose handler threw `NonRetryableError`, was deleted with its input and its error, so an operator could not see what failed, why, or replay it; and a retry ran on the next tick, three attempts in 18 ms. Now every `nack` writes the error to the new `last_error` column; a final failure sets the new `failed_at` column and `dequeue` never returns that job again; and a retried job becomes available after `retryDelaySeconds(attempts)` seconds, a new `PostgresJobBackend` option defaulting to `min(2^attempts, 3600)`. List failed jobs with `SELECT * FROM loopzero_jobs WHERE failed_at IS NOT NULL`. Nothing deletes failed rows, so purge them yourself. A failed job keeps its idempotency key, so enqueueing the same key again returns the failed job's id. `migrate()` adds both columns to a table created by an earlier version. `InMemoryJobBackend` still drops a failed job and retries at once, and now logs a warning naming the job and its last error. (#1014)
- 4f6932b: `loopzero start` and `loopzero dev` run the jobs declared under `<serverDir>/jobs/`. A job worker starts in the same process when jobs are declared and `jobs.backend` is set: it polls the backend, runs each job, and backs off while the backend is unreachable. On `SIGTERM`, `start` stops polling and waits up to 20 seconds for the job in progress before closing storage. The new `jobs.worker` config block tunes it (`pollIntervalMs`, `batchSize`, `lockSeconds`) and `enabled: false` turns it off, for a process that should only serve requests. The boot log says what happens to the declared jobs, including when no backend is set. `createJobWorker` is exported from `loopzero/server/jobs` for a worker process of your own. Until now nothing on the serving side read `.loopzero/jobs.json`, so enqueued jobs were never run. (#1010)
- d131621: **Behavior change:** an unknown key under `storage` in `loopzero.config.ts` now fails config loading with an `unrecognized_keys` error naming the key. It used to be dropped without a word, so a typo such as `databasees`, or a `postgres: [{ url }]` block, left the app with no storage and the first `usePostgres` failed with `Database "main" not configured`. (#1023)

### Patch Changes

- 85b92aa: `loopzero dev` applies the `storage` block of `loopzero.config.ts`, as `loopzero start` already did. In development every `getStorageManager().usePostgres('main', ...)` threw `Database "main" not configured`, so a Postgres-backed route could only be run after a production build. (#1020)
- 06cbafe: `loopzero generate resource` writes under the `serverDir` from `loopzero.config.ts` (the scaffold's `src/server`) instead of a hardcoded `server/`. When it refuses, the CLI prints the real reason, such as `src/server/db/schema.ts not found`, where it used to print "Not a LoopZero project" next to an existing `loopzero.config.ts`. The generated code follows the project's dialect, read from `dialect` in `drizzle.config.ts` or from the core module `schema.ts` already imports: PostgreSQL gets `pgTable`, `serial`, `boolean` and `timestamp` columns and handlers that await the query (the Postgres drivers have no `.all()`, `.get()` or `.run()`), SQLite keeps the previous output. The table builders are now imported into `schema.ts` (they were appended without an import), and a dialect the generator cannot write for, such as MySQL, is refused by name with nothing written. (#1022)
- d4bd42c: A job declared with `defineJob(name, { maxAttempts })` is retried up to that many times when it was enqueued through the queue client (`ctx.queue` or `createQueueClient`). The client has no access to the job definitions, so the job was stored with the backend default of one attempt and its first failure was final, with no warning. `createJobRunner` now passes the definition's `maxAttempts` to `nack`, which takes precedence over the stored value; the new `JobNackOptions` type (exported from `loopzero/server/jobs`) documents the field. (#1013)
- 9098fef: `jobs: { backend }` in `loopzero.config.ts` now reaches route handlers: under `loopzero start` and `loopzero dev`, every file route gets `ctx.queue`, and `ctx.queue.enqueue(name, input)` hands the job to the configured backend when the response succeeds. The setting used to be parsed and then read by nothing, so `ctx.queue` was undefined and the template's `ctx.queue.enqueue(...)` threw. The schema now refuses a `jobs.backend` without `enqueue`, `dequeue`, `ack` and `nack` methods, and `loopzero build` for a deploy target other than `node` lists `jobs.backend` among the settings that target does not apply, since a constructed backend cannot travel into a deployed function. (#1009)
- 0e36a82: Concurrent `PostgresJobBackend.enqueue` calls with the same `idempotencyKey` all resolve to the one job instead of throwing. The key was checked with a SELECT before a plain INSERT, so racing callers both passed the check and the loser got a raw Postgres `23505` unique violation; through the queue client `enqueueWithId` rejected and the outbox logged a flush error for an enqueue that had worked. The INSERT now uses `ON CONFLICT DO NOTHING` and the loser reads the winner's id. `idempotency(key, ttlSeconds, name)` takes an optional job `name` and, given one, matches only that job type, as the `(name, idempotency_key)` unique index does; without it, two job types sharing a key could return each other's id. `InMemoryJobBackend` now also deduplicates on the job name and the key, as Postgres does, where it used to merge two job types that shared a key. (#1015)
- 4df2361: `PostgresJobBackend.dequeue` leases each job to one worker. It claimed rows with `SELECT ... FOR UPDATE SKIP LOCKED` and marked them in a second statement, and as two autocommit queries the row lock ended before the lease was written, so concurrent workers leased the same job: with 20 workers over 200 jobs, 162 to 178 jobs ran more than once, and each double claim also spent one of the job's attempts. The claim and the lease are now one `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING` statement. (#1011)
- daabc80: A Postgres pool from `getStorageManager().usePostgres(...)` no longer exits the process when Postgres drops an idle connection. `pg.Pool` emits `error` for an idle client the server disconnects (a restart, a failover, `pg_terminate_backend`, a proxy's idle timeout), and Node exits on an `error` event with no listener, so one terminated connection took `loopzero start` down with every request in flight. When the pool the factory returns has no `error` listener, `usePostgres` now attaches one that logs a structured warning (`component: "loopzero:storage"`, the database name, the Postgres error code and message), and the next query opens a new connection. A listener the factory attached is left as the only one. The `loopzero` README documents the factory pattern. (#1019)
- 58df180: A Redis client from `getStorageManager().useRedis(...)` no longer exits the process on a socket error. node-redis re-emits a dropped connection as an `error` event, and Node exits on an `error` event with no listener, so one ECONNRESET took `loopzero start` down. When the client the factory returns has no `error` listener, `useRedis` now attaches one that logs a structured warning (`component: "loopzero:storage"`, the server name, the error code and message). A listener the factory attached is left as the only one. (#1029)
- 3cb9f35: Doc comments in the storage, jobs, cron, webhook, cost and security modules no longer cite ADR numbers whose documents are about something else. They carried numbers from an older ADR series that the current `docs/adr/` reused for unrelated decisions, and the comments ship in the published `.d.ts`, so editor tooltips sent readers to the wrong document. Each citation is replaced by the statement it was meant to support. (#1025)
- d839e5b: The `storage` and `cache` blocks of `loopzero.config.ts` reach route code under `loopzero start`. The CLI build and the library build each carried their own copy of the storage manager and the cache engine, so `start` configured one copy and routes read the other: `getStorageManager().usePostgres('main', ...)` threw `Database "main" not configured` and `revalidateTag` threw `Cache engine not initialized` with `cache.enabled: true`. Both are now held once per process, whatever chunk a caller imports them from. (#1018)
- e8e1113: The `defineWebhook` example in its docblock (shown in editor tooltips) imports `defineWebhook` and `stripe` from `loopzero/server/webhook`. It imported `stripe` from `loopzero/server/webhook/providers`, which is not in `package.json#exports` and fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, and `defineWebhook` from the deprecated `loopzero/server` umbrella. (#1024)

## 0.75.1

### Patch Changes

- 003baec: The OpenAPI emitter writes a union of plain primitives (`z.union([z.string(), z.number()])`) as `oneOf: [{ type: 'string' }, { type: 'number' }]` again, with `nullable: true` when the union is nullable. From zod 4.6, `z.toJSONSchema` returns such a union as a type array (`type: ['string', 'number']`), which OpenAPI 3.0 does not accept, and the emitter passed it through unchanged.
- edd5673: `loopzero` declares `loopzero-sdk` `^5.11.0` as its optional peer, the floor its dependency `loopzero-agents` already requires. The peer read `^5.9.2`, so an app on SDK 5.9 or 5.10 satisfied it and npm installed a second SDK copy under `loopzero-agents`. An app on SDK 5.9 or 5.10 now gets a peer warning and must upgrade to 5.11.0. (B-412)
- a2d97e3: `loopzero` requires vite `^7.3.7`, the first 7.x release with GHSA-587h-7wmj-h5pm fixed (vite 7.0.0 to 7.3.6 bundles a launch-editor with a high-severity advisory). The range read `^7.0.0`, so an app could install a vulnerable vite; an app on vite 7.0 to 7.3.6 now gets 7.3.7 on install. (B-560)
- Updated dependencies [159d559]
- Updated dependencies [8617aa5]
- Updated dependencies [72cff7f]
- Updated dependencies [0e692a2]
  - loopzero-agents@16.1.0

## 0.75.0

### Minor Changes

- 98571e6: An ACP tool call rejects a turn the agent did not finish, and `AcpClient` answers a request with a string id. The tool returned by `createACPTool` dropped the `session/prompt` result, so a turn the agent ended with `stopReason` `max_tokens`, `max_turn_requests`, `refusal` or `cancelled` came back as a finished answer. Only `end_turn` resolves now. Any other stop reason rejects with the new `AcpTurnStoppedError` (exported from `loopzero/server/agent`), which carries `stopReason` and the text streamed before the stop as `partialText`; a result with no string `stopReason` rejects naming `session/prompt` (ADR 0025). `AcpClient` failed every request in flight when the agent sent a JSON-RPC request whose id is a string, which JSON-RPC 2.0 allows; it now answers that request with the same id. (B-408)

### Patch Changes

- f20c4e1: `loopzero generate schedule` now writes the schedule to `<agentsDir>/schedules/`, the directory `loopzero build` scans, and the schedule it writes runs your `chat` agent. (B-411)

  In an app scaffolded by `create-loopzero` (`agentsDir('src/server/agents')`) the generator used to write `agents/schedules/<name>.ts`, which the build never discovered, and the handler it wrote only logged a line. The generated handler now runs `chat` in-process at each fire under the `auto-reject` approval posture, so a gated tool such as `send_notification` does not run unattended, and it logs one line per fire with the schedule name, the trace id and the outcome. A failed fire still rejects, and the next tick runs. Each fire is a model run, so it needs the provider key in the environment of `loopzero start`.

  The generator now refuses instead of guessing: `loopzero.config.ts` that cannot be loaded, a project with no `chat` agent (found by the rule the build serves agents by: `chat.{ts,tsx,js,jsx}` or `chat/index.{ts,tsx,js,jsx}` in `agentsDir`), and an `agentsDir` that resolves outside the project each return a named error, and nothing is written.

  **Migration:** a schedule generated earlier into a stray `agents/schedules/` directory is not moved for you. Move it to `<agentsDir>/schedules/`, or regenerate it.

- 0614614: An ACP agent started through a launcher no longer outlives the call. `NodeAcpTransport` signalled only the process it spawned, so when the configured command was a launcher (`npx`, `pnpm dlx`, a shell script), closing ended the launcher and left the real agent running, orphaned, after the call returned. On Linux and macOS the agent now runs in its own process group, and closing sends SIGTERM and then SIGKILL to the whole group and waits until every process in it has exited. On Windows the transport still signals only the spawned process. (B-408)
- 03fb5f9: An ACP tool call survives an agent that misbehaves on its channel, and it no longer returns while its agent is still running. A line on the agent's stdout that is not JSON, such as a startup banner or a log line, used to throw out of the stream listener as an uncaught exception that ended the host process; it now rejects the call with `AcpProtocolError` from `loopzero-agents` (code `ACP_PROTOCOL_ERROR`, carrying the offending `line`) and the agent is stopped. Stdout is decoded with a streaming UTF-8 decoder, so a multibyte character split across two chunks reaches the reply intact instead of as two U+FFFD characters. `NodeAcpTransport.close()` now returns a promise: it sends SIGTERM, waits up to 2 seconds for the process to exit, then sends SIGKILL and waits for that exit, and the tool call awaits it, so an agent that ignores SIGTERM is gone when the call returns. `AcpToolTransport.close` may return `void` or a promise; a transport whose `close` returns `void` still works. (B-408)
- aeb4aba: `AcpTransport` gains an optional `onClose(listener)`, through which a transport reports a channel that closed on its own (the agent process exited or failed). `AcpClient` registers on it: when it fires, every request in flight rejects with the new `AcpConnectionClosedError`, whose message names the cause and whose `cause` is the error the transport reported, and every later request rejects with the same error without being sent. A transport without `onClose` behaves as before. In `loopzero`, `AcpToolTransport` now inherits that `onClose` instead of redeclaring it, so its listener receives an `Error`; `NodeAcpTransport` still reports an `AcpTransportClosedError`, and a plain `AcpTransport` still fits where an `AcpToolTransport` is expected. (B-434)
- f285321: An ACP tool call whose agent writes a stdout line that is JSON but not a JSON-RPC message (a scalar such as `42`, or an object that is neither a response, a request nor a notification) now rejects with `AcpProtocolError` from `loopzero-agents` (code `ACP_PROTOCOL_ERROR`, carrying the offending `line`) and ends the agent, as a non-JSON line already did. A scalar used to reach the caller as a plain `Error` reading "the agent refused initialize", and a wrong-shaped object was dropped.
- 166d8ea: An ACP tool call opens a session before prompting. The tool returned by `createACPTool` sent a single `session/prompt` and read `result.text`, so an ACP agent that enforces the protocol refused the call, and even a tolerant one gave back an empty string, because ACP streams the reply as `session/update` notifications. Each call now sends `initialize`, `session/new` and `session/prompt`, and returns the text of the `agent_message_chunk` updates for its session. A step the agent refuses rejects with an error that names the method, and nothing after it is sent. A `session/request_permission` request is still decided by `onPermissionRequest`, but the reply on the wire is now an ACP `outcome` (`selected` with the option chosen by kind, or `cancelled`) instead of `{ granted }`. `AcpClient` gains `onNotification(method, handler)`, which delivers JSON-RPC notifications to a registered handler.
- 1ff0434: An ACP tool call releases the agent process it spawned, and a failing agent rejects the call instead of crashing the host or hanging it. The tool returned by `createACPTool` started a coding-agent process on every call and never ended it, so each call left one more process running. It now closes its transport when the call ends, on a reply, a refused step or an error. `NodeAcpTransport` listens for the process failing, its stdin breaking and the process exiting, so a command that does not exist rejects the call with `AcpTransportClosedError` naming the command, where it used to throw an uncaught `ENOENT` that took the host down, and an agent that exits mid-turn rejects with the same error and its exit code instead of leaving the call pending forever. Each request of the turn now has a timeout, `timeoutMs` in `AcpToolConfig` (default `DEFAULT_ACP_TIMEOUT_MS`, ten minutes); an agent that does not answer within it rejects the call with `AcpRequestTimeoutError`, naming the method. A `timeoutMs` that is not a positive finite number is refused when the tool is created. `AcpToolTransport` types a factory transport that can be closed and can report closing; a plain `AcpTransport` still works.
- b2e3fc8: An ACP tool call stops when its run is cancelled. The handler of the tool `createACPTool` returns ignored the run's `AbortSignal` (`ctx.signal`), so a cancelled run left the call pending and the coding agent running until the request timeout, ten minutes by default. The call now rejects with the signal's abort reason as soon as the run is cancelled and closes the agent process the same way it does after a reply or an error, and a run already cancelled when the tool is called starts no agent. (B-408)
- a5faa50: `loopzero generate schedule` refuses a name whose schedule `loopzero build` would reject or never register, instead of reporting it created. The generated file declares `defineCron('<last segment of the name>')`, and that segment is now checked with `defineCron`'s own rule (1 to 64 characters, lowercase letters, digits and hyphens, starting with a letter or digit) and with the cron scanner's own discovery. `nightly/` used to write `schedules/nightly/.ts`, a dotfile the build skips; `team/-x` and a last segment over 64 characters used to write a cron that fails the build on import; and `b/report` after `a/report`, or `report` beside `server/crons/report.ts`, used to write a second cron named `report` that fails the build with a duplicate-name error. Each now returns `invalid_name` with the reason, names the clashing file where there is one, and writes nothing. (B-411)
- 4ddca47: `loopzero generate schedule` refuses an `agentsDir` outside the project as path traversal even when that directory holds no `chat` agent. The generator looked for the chat agent before it checked containment, so such a project was told `No "chat" agent in <directory outside the project>` and asked to create the agent there. It now answers `Path traversal denied: ... is outside the project root ...` and writes nothing. (B-411)
- 4ee9167: Loading several TypeScript files that Node cannot load directly (`loopzero.config.ts`, a cron, a job) in one process no longer stalls on Node 22.12. (#971)

  When Node could not import such a file itself, loopzero fell back to tsx's `tsImport()`, which registers another loader hook on every call and never removes it. On Node 22.12, the floor `engines.node` declares, the fourth or fifth load in the same process waited forever. loopzero now registers one tsx namespace on first use and reuses it, so a file already loaded comes from the module cache, as it does on the native `import()` path.

- d949a74: `loopzero generate` now prints the reason it refused a name. A schedule whose `agentsDir` resolves outside the project prints `Path traversal denied: "<path>" is outside the project root <root>.`, and a reserved name such as `constructor` prints the `Reserved name` message; both used to print `Invalid name "<name>". Use kebab-case ...` for a name that was valid kebab-case. A name that is not kebab-case still prints that message. (B-411)
- Updated dependencies [8e0e657]
- Updated dependencies [0f1664b]
- Updated dependencies [232e464]
- Updated dependencies [223ef38]
- Updated dependencies [ad383eb]
- Updated dependencies [ddc8eb1]
- Updated dependencies [f8e6c5b]
- Updated dependencies [e15b79b]
- Updated dependencies [19a9e25]
- Updated dependencies [876af25]
- Updated dependencies [accb29e]
- Updated dependencies [51bd671]
- Updated dependencies [aeb4aba]
- Updated dependencies [166d8ea]
- Updated dependencies [98571e6]
- Updated dependencies [b8cb6c4]
- Updated dependencies [c8e7f87]
- Updated dependencies [cd10c2a]
  - loopzero-agents@16.0.0

## 0.74.5

### Patch Changes

- 5c4a01c: The client entry turns on zod's `jitless` mode before the app renders

  zod v4 probes for `eval` with `new Function("")` the first time it parses an object schema. The
  default CSP refuses it, zod falls back to its jitless path, and the browser still files a
  `script-src` violation report on every page load, burying real violations in `/__loopzero/csp-report`.
  The generated client entry now calls `config({ jitless: true })` from `zod`, a required peer, so
  the page chunk's zod never probes. An app that allows `'unsafe-eval'` in its own CSP loses zod's
  compiled object parsing in the browser; the server is unaffected. (#937)

- Updated dependencies [1eb358e]
  - loopzero-agents@15.1.0

## 0.74.4

### Patch Changes

- 87dc545: `loopzero build --target deno-deploy` copies the client build to `loopzero-deploy/client`, and the emitted `loopzero-deploy/server.ts` serves it: the file when it exists, `index.html` for a client route, a 404 for a missing asset, with `..` refused. A dynamic Deno Deploy app answered 404 for `/` and every page, because the entry left them to a static handler the platform does not have for that app type, and the upload skips `.loopzero/` through the scaffold's `.gitignore`. The document now also carries the security headers. (#951)
- 19ed36e: `loopzero build --target netlify` adds an SPA fallback to `netlify.toml` (`/*` to `/index.html`, status 200, after the `/api/*` rule and unforced), so a client-routed page opened directly or reloaded on Netlify gets the document instead of a 404. A project's own `/*` rule is left as it is. (#949)

## 0.74.3

### Patch Changes

- f5473c6: A deployed agent whose provider key is missing answers `500` with the JSON `INTERNAL` error naming the variable, instead of letting the error escape the generated entry. On AWS Lambda that escape surfaced as a bare `502 Internal Server Error` with the reason only in CloudWatch (#941).
- b06e0bb: `loopzero build --target bun` prints the command that starts its output, and the emitted entry names that command when `NODE_ENV` is not `production` (#936). The `services.json` v1 warning prints only for `--target loopscale-cloud` and no longer names a sunset version that passed long ago (#935).

## 0.74.2

### Patch Changes

- ce62c57: The `useUnstorage` docblock cites the release that announced the helper (the `0.2.2` section of `CHANGELOG.md`) instead of a changelog line number, which had drifted onto a blank line.

## 0.74.1

### Patch Changes

- 771eee2: A scaffolded app deploys to Cloudflare, boots without an unresolvable dependency, and `loopscale-cloud` builds what it says it built

  Three defects found by exercising all nine `VALID_TARGETS` from one `create-loopzero` scaffold installed from npm. None was reachable by the test suite: two needed a scaffold rather than this repository, and one needed the platform.

  **Cloudflare could not bundle a scaffold at all.** `loopzero-sdk` reaches its optional storage backends through `overrides?.betterSqlite3?.() ?? import('better-sqlite3')`. The override seam is correct and the fallback is statically resolvable, so wrangler's esbuild resolved it at BUILD time and a project that never installed the package failed before a request existed — `Could not resolve "better-sqlite3"`. `my-test` in this repository deployed throughout because it resolves those names through the workspace.

  The generated `wrangler.toml` now carries an `[alias]` table DERIVED from every direct dependency's `peerDependenciesMeta.<name>.optional`, each absent one pointing at a stub that throws and names the remedy. Derived rather than listed: the first attempt hardcoded the three names a grep produced and was already incomplete, since the SDK declares seven optional peers and `@lancedb/lancedb` was not among them. An installed optional peer is left alone, so the table shrinks by itself when a consumer adds one.

  **Every `loopzero dev` boot warned about a dependency it could not resolve.** The Vite plugin pushed the bare specifier `devalue` into `optimizeDeps.include`, under a comment that already said why that cannot work — the package lives in loopzero's subtree and Vite resolves those entries from its root, which is the consumer. Now `loopzero > devalue`, Vite's documented form for a dependency reached through another one.

  **`loopscale-cloud` reported `Bundle ready for upload` and built nothing.** After it, the dist directory held four manifests and no application; because a build empties its output first, running the target destroyed whatever the previous build left. The thinness is the documented design and is unchanged — LoopZero does not emit a proprietary platform's orchestration format — but two documents in this repository declared that it hands over a bundle. It now delegates to the node build and leaves exactly what the `node` target leaves.

- faa9827: The `devalue` floor moves to the first release without the three high-severity advisories

  `devalue` serializes every server action result, and versions up to 5.9.2 carry three high-severity advisories: `stringify` serializing shared memory (GHSA-j22f-vq7h-c4qm), quadratic expansion in `uneval` (GHSA-mcm9-63f2-9j32), and an unhandled rejection from `stringifyAsync` (GHSA-x5rw-q4pp-hg5g). The declared range was `^5.8.1`, so an install could still resolve a vulnerable version. The floor is now `^5.9.3`, the first patched release, and the same major line is kept.

- 92f80ed: The emitted Deno deploy command excludes the manifest, which is what blocked the revision

  Isolated on the real platform by changing one thing at a time in one directory:

      entry + deno.json + src/ + client/ + loopzero.config.ts     exit 0, `/api/health` 200, agent deltas "P" + "ONG"
      the same directory, plus `package.json`                  exit 1, revision failed
      the same directory, with `--ignore package.json`         exit 0, and serving again

  `package.json` is what Deno resolves `npm:` specifiers against, so its version ranges bring the minimum-dependency-age policy with them — Deno refuses a version published inside a 24-hour window and says `Could not find npm package <name> matching <range>`, naming the package rather than the policy. The emitted entry reaches the framework through `npm:` specifiers that carry no range and resolve at latest, which is why excluding the manifest is a correction rather than a workaround.

  Setting `minimumDependencyAge` in the generated config does NOT substitute for this; it was tried and the revision still failed, because the manifest is what resolution consults. Nothing here sets that value: lowering it withdraws a supply-chain protection, and that belongs to whoever owns the project.

- bda5a4c: The Deno entry names the dependency-age policy that can block its own deploy

  Deno refuses an npm version published inside a 24-hour window — a supply-chain protection it applies at resolution time — and the error it raises names the PACKAGE rather than the policy:

      Could not find npm package 'loopzero-agents' matching '^15.0.2'.

  The range comes from the project's own `package.json`, which the upload carries, so a consumer who scaffolds right after a LoopZero release meets this and has no reason to read it as temporary. The emitted entry now names the policy and the flag that overrides it.

  It does not set `minimumDependencyAge`. Lowering it withdraws a protection, which is the project owner's decision and not a code generator's — a default of 0 shipped here would remove it from every consumer silently.

- 07004c2: The `deno-deploy` target produces output the platform can actually run

  Four defects, each measured against the real Deno Deploy platform with a control, and none of them reachable by the test suite or by a build that checks its own output. The build reported success in every case.

  **The entry was written where the upload cannot see it.** A dot directory is never carried: deploying `./.loopzero/deno/probe.ts` failed the revision while the byte-identical file at `./visible/probe.ts` served HTTP 200. The entry now lands at `loopzero-deploy/server.ts` — one directory deep, so the upload root stays the project root, which the entry needs because it scans `<cwd>/src/server` for the project's own route modules. Rooted anywhere else it finds no routes and answers 404 on every path.

  **No import map was emitted, so every route failed at import time.** The generated entry reaches the framework through `npm:loopzero/...`; a project's own modules import the bare `loopzero/server/define`. A prefix mapping cannot bridge them — Deno refuses `"loopzero/": "npm:loopzero/"` because the portion after the prefix is not URL-joinable onto an `npm:` URL — so each specifier is now mapped exactly. The list is derived from what the project's own sources import rather than from its manifest: a declared dependency nobody imports needs no entry, and a subpath appears in no manifest at all.

  **`sloppy-imports` was absent**, and the default template needs it: its agent modules carry six relative imports written with a `.js` extension against files on disk ending `.ts`. Deno refuses that pairing by design.

  **The emitted deploy instruction named `deployctl`**, which talks to the previous Deno Deploy platform and answers 401 against a current token. It now names `deno deploy`, and says to exclude `node_modules` — pnpm's is a symlink farm the upload cannot carry, and an entry reaching the framework through `npm:` specifiers needs none of it.

  The config is written at the project root because that is the only place the platform reads it: moving it one directory down failed the revision.

## 0.74.0

### Minor Changes

- cd5967f: `ssrStreaming: true` now reaches the build, so a declared streaming config actually streams

  A project declaring `ssrStreaming: true` in `loopzero.config.ts` was served the fully buffered document:
  nothing reached the browser until the render finished, so the shell could not paint early and TTFB
  tracked the slowest Suspense boundary in the page.

  The flag was accepted by the schema and dropped one layer down. `AdapterBuildContext.makeVitePlugins`
  declared its options as `{ root, ssr }` with no field for streaming, so the node adapter could not
  pass it, and the Vite plugin evaluated `options.ssrStreaming === true` on an `undefined` — emitting
  the buffering server entry. That entry exports no streaming renderer, so the production server found
  no streaming path to take and used the synchronous one on every request.

  Measured on a released build, reading the raw TCP socket on a route with a Suspense boundary that
  resolves after 800ms:

  |                    | before             | after                    |
  | ------------------ | ------------------ | ------------------------ |
  | socket arrivals    | 1                  | 3                        |
  | time to first byte | 815ms              | 12ms                     |
  | first arrival      | the whole document | the shell, with `<head>` |

  **Behaviour changes for apps that already declared the flag**, which is why this is a minor rather
  than a patch: the response now arrives in several chunks instead of one, and the hydration script is
  written after the streamed body rather than inside a single buffered write. An app that declared
  `ssrStreaming: true` and asserted on a whole-document snapshot will see a different shape — the shape
  the flag always promised.

  Apps that do not declare the flag are unaffected: the buffering entry remains the default, and a
  build that streams when nobody asked is refused by the same tests that cover this fix.

- 60c4dab: The Vercel target renders the document, so an SSR project stops being served an empty shell

  `renderVercelConfigJson` emitted, in order: a header rule on `/(.*)` with `continue: true`;
  `/api/(.*) -> /api`; `{ handle: 'filesystem' }`; `/(.*) -> /index.html`. Nothing routed a page request to
  the function, so `/` was Vercel's static host serving `index.html` — an empty `<div id="root">` —
  whatever the project declared, while the build printed `✓ Build complete → vercel (SSR)`.

  The function could not have answered if it had been asked: `renderStreamingWeb`, `htmlHead` and
  `injectModulePreloads` each appeared ZERO times in the Vercel adapter, against six, five and one in the
  Cloudflare one.

  Three things changed. The fallback route reaches the function when the project renders (`{ handle:
'filesystem' }` still precedes it, so every real file is still served by the platform). The emitted entry
  grew a document branch that calls the app's own SSR entry — the same module the Cloudflare worker imports,
  inlined by the function bundler. And the build now reads the client shell and passes it, which is the step
  `B-185`, `B-235`, `B-312` and `B-315` each had to fix one target at a time: the option existing and no
  build passing it.

  The branch is scoped OUTSIDE `/api/`: a path under that prefix which matches no route is a routing miss
  and owes a JSON 404, not a document. A static project emits no branch at all and keeps the shell.

  Measured by executing the built function, before and after: `/` went from `404, 9 bytes, text/plain` to
  `200, 14827 bytes, text/html` with `<head>`, `<div id="root">` and the CSP; `/dashboard` likewise;
  `/api/health` unchanged.

- 809f023: The generated `wrangler.toml` carries no compensation for a dependency's defect; the requirement is declared instead

  From 2026-09-26 the config carried `[define] "import.meta.url" = "\"file:///worker\""`. Cloudflare executes
  the top-level module during validation, so a dependency that resolves a path at load time refused the whole
  upload — every deploy of a project declaring an agent was rejected with code 10021, because the transitive
  `loopzero-sdk` did exactly that in `internal/providers/catalog-loader.ts`.

  It was never a hidden lie: the emitted comment said what it was and what it was not. What it WAS is
  unconditional, permanent, and a substitution — so the NEXT dependency with the same vice would be covered
  here in silence, and its symptom would be a wrong path rather than a refusal.

  The cause is fixed upstream and published as `loopzero-sdk@5.9.2`. Measured on the published tarball: 254
  executable files in `dist`, and ZERO resolve a path at module scope — the five remaining textual hits are
  two source maps and three `.d.ts` declarations, none executed.

  So the `peerDependencies` floor moves to `^5.9.2`, and the `create-loopzero` template pin with it. **That is
  the trade**: a declared dependency is the honest form of "this needs a fixed SDK"; a `define` that makes a
  broken one appear to work is the form that hides it. A consumer resolving below 5.9.2 now fails at install
  with a range it can read, rather than at deploy with `code 10021`.

  `loopzero-agents` and `loopzero-presenter` keep `^5.3.0` deliberately. `agents` carries its own guard
  forbidding a raise past 5.4, with a measured reason — the features beyond it already throw a typed error
  naming the version, so raising would strand consumers to duplicate a refusal that announces itself. It does
  not weaken the guarantee: a real install must satisfy BOTH ranges, and `^5.9.2 ∩ ^5.3.0` is `^5.9.2`.

  Validated end to end on workerd with the published package and no compensation: the worker loads, `/`
  returns a 14889-byte document, and an agent turn streams a real reply in 1.6s and terminates.

### Patch Changes

- 721157c: The Bun entry's rate-limit import is preceded by a newline, so a project that declares a limit builds

  `renderBunEntry` emits three imports where it used to emit one, and the third is conditional on the
  project declaring `rateLimit`. That fragment sat in a nested double-quoted string inside a template
  literal, where an escaped backslash is a backslash — so the import was joined to the one before it by
  two characters, a backslash and an `n`, instead of by a line break. Bun refused the entry:

      SyntaxError: Invalid or unexpected token

  Every entry in the parse test, and the scaffold used to verify deploys, declare no rate limit, so the
  whole conditional family had never been handed to a parser. The existing unit test renders the
  fragment and asserts on the STRING, which a module carrying a literal backslash-n satisfies perfectly.

  `tests/unit/adapter-entry-parses.test.ts` now parses a rate-limit variant for all six targets rather
  than for the one that broke. The fragment has the same shape everywhere, and covering the instance
  would leave the class open — which is how this arrived, one target at a time.

- 1306d64: A deployed agent answers on AWS Lambda, instead of 502

  The generated agents fragment emitted the literal `baseUrl: url.origin` — an unwritten contract that
  the host declares a `URL` object named `url` in the scope the fragment lands in. `vercel` and
  `netlify` satisfy it; `aws-lambda` failed it twice over: its `url` is a STRING built from the event
  headers, and it lives in `eventV2ToRequest` while the fragment lands in `routeRequest`.

  Measured on a real Function URL: `/api/health` answered 200 while `/api/agents/chat` answered 502,
  CloudWatch naming `ReferenceError: url is not defined at routeRequest (handler.mjs:45990:16)`. After
  the fix, the same URL streams — `delta:"P"` then `delta:"ONG"` — in 2.16s.

  The base-URL expression is now a parameter of the fragment, the way the request path already was, so
  a host states what it has instead of being assumed to have it. A target whose entry does not declare
  a `URL` named `url` passes its own expression; nothing changes for the two that did.

- cab8d8b: A route whose last segment contains a dot is rendered, not handed to the asset handler

  The Cloudflare worker owns `/` — `run_worker_first` is what stops the asset handler answering the
  document — so it also receives `/robots.txt` and `/logo.png`, and rendering SSR for those would answer
  a text file with HTML. The discriminator was an extension on the last segment, and that DECIDED: a dot
  meant "static file".

  It is a guess about paths, and it is wrong for real routes. `/users/john.doe`, `/v1.2/docs` and
  `/reports/2026.q3` were each handed to a handler that does not have them, and with
  `not_found_handling = "none"` that is a 404 for a page the app renders.

  The extension is now a pre-filter rather than the decision: a miss falls through to SSR, so a wrong
  guess costs one local binding lookup instead of the response. Keeping the pre-filter is what keeps that
  lookup off every ordinary page request — `/dashboard` never touches the binding, which a
  "always ask first" version would have changed.

  Still uncovered, and stated rather than implied: a static file with no extension, such as a
  `public/CNAME`. The pre-filter never asks for it, so it renders as a document. That is the
  pre-existing behaviour and the rarer of the two directions.

  The test stub for the `ASSETS` binding now answers 404 for a path it does not have, which is what the
  real one does under `not_found_handling = "none"`. A stub that answered 200 for everything could not
  tell a served asset from a fallthrough.

- 5314c92: An ordinary project stops being warned that every agent route will 404

  A nested-layout project with no agents — the layout `create-loopzero` scaffolds — was told, on every dev
  start and every build that reached this path:

                                                                                                                                                                                            [loopzero] agentsDir "agents" resolves to "<root>/src/agents", which is not a directory, so NO agents
                                                                                                                                                                                            were found and every /api/agents/* route will 404.

  About routes it does not have, and a directory it never configured. Two defects in one line.

  `generateManifest` defaulted `projectRoot` to `dirname(serverDir)` and `agentsDir` to `'agents'`. The pair
  is correct exactly when the layout is flat, so the guess was `<root>/src` and wrong by one level — and the
  default value made `scanAgents` believe a directory HAD been configured. That layer reports a configured
  directory resolving to nothing and stays silent when nothing was configured; its docblock says why in its
  own words, that "a default erases the difference between 'nobody configured this' and 'somebody configured
  agents'". This erased it. A parameter default also applies to an explicit `undefined`, so passing the
  absence through was impossible while the default existed.

  Both parameters are now supplied by every caller: `projectRoot` is required, and `agentsDir` is optional
  WITHOUT a default so the absence reaches the layer that decided to stay quiet.

  `loadManifest` in the same file had the same default, and it is the one loopzero#871 was about — `Cannot
find module '<root>/src/src/server/agents/chat.ts'`, a 500 on every agent route of a freshly scaffolded
  app. That was fixed by passing the root at its one production call site and the default stayed behind, so
  any caller omitting it re-created the bug. It is required now too; its production caller was already
  correct, so nothing else changed.

  Neither function is public API — neither appears in any `.d.ts` this package publishes — so no consumer
  signature moved.

- 108579a: A build that refuses no longer empties the output first.

  `cleanOutDir` ran at the top of `buildCommand`, above even the check that the target exists. Measured on
  a real project: a successful build leaves 302 files in `.loopzero/client/assets`, and

      loopzero build --target not-a-target
      ✗ Invalid build target "not-a-target". Available targets: node, vercel, cloudflare, …

  left 0. One mistyped character cost a working build, and nothing in the error said anything was destroyed.

  The same order defeated two refusals that are decidable from the target and the config alone: the
  `aws-lambda` streaming refusal, and `assertRateLimitEnforceable` — whose own comment claimed the
  combination was "refused by name, BEFORE the build writes anything" while being reached a hundred lines
  after the clean. Three instances of one cause, and the cause was the order rather than any of the checks.

  Both messages survive unchanged. The `aws-lambda` refusal still explains that the Lambda v2 result object
  carries the body as a string and that `awslambda.streamifyResponse` plus a Function URL in
  RESPONSE_STREAM invoke mode would be needed — the adapter declares that detail now, so the check could
  move without the guidance moving with it. The list of streaming alternatives is derived from the registry
  rather than written into the sentence.

- fe3e10c: The Bun target renders the document it was already announcing, and the build stops claiming what the
  target cannot do.

  A project with `ssr: true` built for Bun was answered `.loopzero/client/index.html` — an empty
  `<div id="root">` — while the build printed `✓ Build complete → bun (SSR)`. Measured on Bun 1.3.14: 531
  bytes before, 14732 after, 3546 of them rendered markup with the hydration data inside the root.

  Three things were wrong and they are one shape — the build asserting what a target does instead of
  deriving it:

  - The whole implementation of `ssrStreaming` in the Bun adapter was which comment landed on line 4 of
    the emitted file. The renderer it needed was already built and shipped for this target
    (`.loopzero/server/entry-server.js`, 95513 bytes, its own header naming Bun) and nothing imported it.
  - The streaming SSR bundle could not be loaded on any Web runtime. It imported `renderToPipeableStream`
    and `renderToReadableStream` from `react-dom/server` by name, and Bun resolves that specifier to
    `server.bun.js`, which exports the second and not the first — a named import of a missing export is a
    link-time error. Deno and workerd are affected by the same mechanism.
  - `(SSR)` came from `config.ssr` alone, so `netlify`, `aws-lambda` and `deno-deploy` were announced as
    server-rendering while their own emitted comments say they delegate the document to a static host. And
    the Vercel build told the operator no nonce is minted while its function mints one — advice to work
    around a restriction the deployment did not have.

  Found because a backlog item claimed every deploy target needed credentials nobody had. Bun is a local
  server and never needed an account: one build and one request found a defect in four targets.

- 7cafca4: The Deno entry imports sub-paths instead of the umbrella the framework schedules for removal.

  `deno-deploy.ts` emitted `from 'npm:loopzero/server'` twice, and `server/index.ts` warns on that import in
  the framework's own words: deprecated, "Removal scheduled for 0.x+2". A warning is a nuisance; a scheduled
  removal is a dated failure — the entry stops loading on that release, before a request exists, which is
  the same shape as a named import of an export a runtime does not have.

  It was the only adapter still on the umbrella. Four siblings already use `loopzero/server/scan`,
  `loopzero/server/http` and `loopzero/server/rate-limit`, so the mapping was already written down and proven
  by a Bun entry that runs.

  Verified on Deno 2.9.5 by running the emitted entry: the deprecation warning printed on every start before
  and prints zero times now; `GET /api/health` answers 200 with `x-request-id` and `x-trace-id` echoed, and
  `GET /` answers 404, which is correct because this adapter delegates the document to the platform's static
  handler.

  A sweep test now covers every adapter, with the `npm:` prefix included in the pattern — a search written
  without it matched nothing while the string was present in six files.

- 9a8a9fa: An agent stream on Cloudflare Workers terminates, so a client stops waiting after the reply arrives

  Two defects, one visible symptom: every chunk of a turn arrived — `finish` included — and the request
  then never ended. A browser rendered the reply and the turn never completed, because a client keys its
  terminal state on the `[DONE]` frame.

  **The trigger.** `RunEventCache.end()` called `buf.evictTimer.unref()` unconditionally. `unref` is
  Node-only, and the result is the opposite of the intuition: probed with two workers differing only in one
  line of `wrangler.toml`, workerd WITHOUT `compatibility_flags` returns a Timeout whose `unref` works, and
  with `["nodejs_compat"]` — exactly what this framework's Cloudflare adapter emits — `setTimeout` returns a
  NUMBER and the call throws `TypeError: buf.evictTimer.unref is not a function`. The Node-compat flag is
  what removed the Node API. It is feature-detected now, so a runtime that has `unref` still gets it.

  **What made a one-line trigger cost the whole stream.** `durableUiMessageStreamResponse`'s `finish()` set
  its idempotence flag FIRST, then called `cache.end(runId)`, then enqueued the terminator and closed. The
  throw skipped both terminal operations, `pull`'s own `catch { finish(controller) }` found the flag already
  set and returned, and the flag that exists to prevent a SECOND terminator prevented the ONLY one. The
  bookkeeping is isolated now and reported rather than swallowed: what its failure costs is a reconnect
  replay that may be stale, which a reader of the log can act on, while a stream that never ends gives them
  nothing. `cancel` had the same exposure, where it would have cost the release of the turn.

  Measured end to end against a real turn on workerd: before, `curl --max-time 25` exited 28 with no
  `[DONE]`; after, it exits 0 in 3.5s with the reply and the terminator. The regression test reproduces the
  hang as a hang — the three cases time out at 30s without the fix.

- Updated dependencies [2efbaa0]
- Updated dependencies [74e5db8]
  - loopzero-agents@15.0.2

## 0.73.0

### Minor Changes

- 6a03209: `useNonce()` — an application component can read the request's CSP nonce

  The node SSR target mints a nonce per request and stamps it onto the scripts the framework emits.
  Anything an application inlined carried none, so the browser refused it. `useNonce()` is the seam:
  the SSR entry wraps the app tree in a `NonceProvider` carrying `options.nonce`, and the hook reads it.

  The value is deliberately absent from the hydration payload — a nonce readable from the page is a
  nonce an attacker can copy onto an injected tag — so it is a string on the server and `undefined` on
  the client. Consumers must put `suppressHydrationWarning` on the element; `docs/surfaces/csp-nonce.md`
  documents that as mandatory and names the react-dom range it was measured on.

### Patch Changes

- Updated dependencies [80509ca]
  - loopzero-agents@15.0.1

## 0.72.1

### Patch Changes

- bc63e85: A middleware the file-scan runner cannot invoke names itself instead of vanishing.

  `middleware()` is a fluent builder: `middleware('name').handle(fn).build()`. Called the plausible
  other way — `middleware({ name, handler })` — it returns the **un-built** builder, an object
  `{ handle, build }`. The runner reads `typeof mw !== 'function'` and skipped it in total silence: the
  file was found, the module was evaluated, the handler was never called, and the request succeeded
  without it. Measured: a `globalThis` array a fixture creates at module scope DOES exist afterwards
  and is EMPTY — evaluation happened, invocation did not.

  It now warns with the file path and what is missing, from one function reached by both load sites.

  **A warning and not a refusal**, deliberately. `refuseIncompatibleShape` shipped in `095c786d1` and
  was removed the next day by `ab56b3888`, recording that refusing was "the right interim answer and
  never the end state" because the README pointed users at a path that did not work. That removal was
  right about the README and it also removed the diagnostic. This is the diagnostic without the refusal.

  **Once per file per process**, not per request. The directory scan is cached, but `loadModule` runs
  per file per request — so an unlatched warning would emit one line per request, which is how a
  diagnostic becomes noise and then becomes filtered, at which point the defect is silent again.

  Found by making the mistake while writing an unrelated regression test, with the source open, and
  spending two rounds measuring the runner before doubting the call. A consumer has neither the source
  nor the suspicion.

## 0.72.0

### Minor Changes

- dfbc8ee: A rate limit can now be backed by a store that survives an invocation.

  `createDurableRateLimiterWeb`, new on `loopzero/server/rate-limit`, accepts any `RateLimitStore` and
  awaits it — where the existing `createRateLimiterWeb` refuses anything but the in-memory default,
  because its closure returns synchronously and cannot await. On a per-invocation runtime an in-process
  counter does not survive between requests, so a limiter built on one forgets, and a limit that forgets
  is a limit that does not limit.

  **Your existing code is untouched.** `createRateLimiterWeb` keeps its signature, its guard and its
  error. Nothing that works today changes; the durable path is reached by naming it.

  **The framework still ships no store.** Bring a Redis client, a Cloudflare KV binding, or anything
  else satisfying the `RateLimitStore` contract — a framework that shipped one would be choosing every
  deployment's datastore. See `docs/adr/0018`.

  **A generated deploy entry uses it when your config names a store.** Cloudflare, Deno Deploy,
  Netlify, Vercel and AWS Lambda build and enforce; without a store `loopzero build` still refuses
  them by name, for the reason it always has — the counter would not survive.

  **Four refusals guard the config**, all at build time, because the generated entry is where a bad
  value becomes a deploy that does not parse.

  - `store.factory` must be a plain identifier AND a bindable one. It is written as
    `import { <factory> }`, where no escape applies and `import { default }` is a SyntaxError — so
    `factory: 'default'`, which `export default createStore` invites, is refused by name rather than
    emitted. `defaultStore` stays legal.
  - `store.options` must be strings, numbers and booleans. A function was previously accepted and then
    silently dropped by `JSON.stringify`, so the store was constructed without an option nobody was
    told about.
  - `store.module` must be a specifier.
  - Silencing the build's unapplied-config warning no longer switches off the refusal: the two read
    separate declarations.

  **A store declared for deploy no longer stops `loopzero start`.** The same `store` key carries a
  build-time declaration and, programmatically, a live store object; the dev server received the first
  and refused to boot citing async middleware. It now tells them apart and keeps limiting in process,
  which is why `node` and `bun` enforce without a store at all.

  **A store outage is visible to an operator, not only to the caller.** The 503 already named the
  store; the failure's cause now reaches `console.warn`, so a timeout, an auth failure and a DNS error
  stop looking identical during the incident that caused them.

  **An unreachable store refuses the request rather than serving it**, with a header naming the store
  so an outage does not read as every caller hitting their quota. See `docs/adr/0019`.

- ae03d1f: A rate limit is no longer doubled at its window boundary.

  Measured before the fix: `windowMs: 400, max: 5` admitted **10 requests in ~405ms**. Both limiters were
  fixed-window counters, so a caller that filled a window just before it expired and filled the next one
  just after spent two budgets inside one window's worth of time.

  **Both limiters, and that word is load-bearing.** `createRateLimiterWeb` and
  `createDurableRateLimiterWeb` now read the same sliding count from the same function, so the guarantee
  does not depend on which one your deployment uses.

  `max` now means what it says: at most `max` in any `windowMs`.

  **What changed in the contract, and why it is additive.** `RateLimitState` carries an optional
  `previousCount` — how many requests the window before this one admitted. The limiter charges the
  current window plus however much of the previous one has not yet slid out.

  **A store you wrote yourself keeps working.** If your `RateLimitStore` returns only
  `{ count, resetAt }`, nothing breaks: the limiter charges the current window only, which is exactly
  the behaviour you have today, boundary burst included. To get the fix on your own store, return
  `previousCount` from `incr` — the count of the window that just expired.

  **Headers are unchanged.** `X-RateLimit-Remaining` still reports the current window, because it
  answers "how many more may I send" and a weighted total is not a number of requests. What moved is the
  threshold at which a request is refused.

  **Waiting still works, and the first version of this broke it.** The weighting needs to know how long
  the previous window has been closed. It opened each new window at the moment of the request instead,
  so the previous count weighed 100% no matter how much time had passed — and a caller that spent its
  budget and then waited out four whole windows was refused on the first request it made on returning.
  A self-inflicted denial of service wearing the costume of a rate limit.

  A window is now anchored to the end of the one before it while they still overlap, and a window
  closed for a full `windowMs` has slid out of view and counts for nothing. Zeroing the carry
  unconditionally would have been the other wrong answer: that reintroduces the 2x burst. Both halves
  are held by tests.

  This was found by the full suite, not by the item's own tests — every one of those measures a burst
  ACROSS a boundary, which is the case where the previous window genuinely should count. None of them
  waits.

### Patch Changes

- 3fe7e60: A generated deploy entry now calls one limiter builder, and awaits it unconditionally.

  `buildRateLimiter(config, store)` is new on `loopzero/server/rate-limit`. It takes a store or nothing
  and is always async, so the entry a build emits no longer changes shape with your config.

  **Nothing you wrote changes.** `createRateLimiterWeb` and `createDurableRateLimiterWeb` keep their
  signatures and their behaviour; this sits above them.

  **What it fixes, for a deployment that declares a store.** The emitted entry used to decide, per
  config, whether to `await` the limiter — because one of the two limiters returned a value and the
  other a Promise. A call site whose shape depends on configuration is a call site that can be wrong
  for one configuration and right for another, and that is the class of defect that shipped a limit
  which never limited. There is no decision left to get wrong.

  **A null store no longer refuses every caller.** Passing `null` where a store was expected used to
  fall through to the durable path, throw inside it, and be caught by the unreachable-store handling —
  so every request was refused with a header blaming the store, for what was an argument mistake.
  `null` now takes the in-process limiter, which is what an absent store means.

- 5aaebbf: Both rate limiters now answer with the same header names.

  `createRateLimiterWeb` emits `X-RateLimit-Reset` alongside `-Limit`, `-Remaining` and `Retry-After`,
  which is what `createDurableRateLimiterWeb` already emitted.

  **What this fixes for you.** A client reading `X-RateLimit-Reset` worked against a deployment backed
  by a durable store and not against `loopzero start` — so the header contract depended on which runtime
  you had picked, which is not something a client can know. It now reads the same names either way.

  The VALUES still differ between the two, deliberately: one counts in your process and the other in
  your store, so identical numbers would be wrong the moment two instances disagree — which is the case
  the durable limiter exists for. What is now identical is the set of names.

## 0.71.0

### Minor Changes

- 799d406: Every deploy target's generated entry now resolves the caller's address from a source its own
  runtime controls, or refuses that request by name — and a WebSocket upgrade no longer walks past
  the limit (B-027).

  **`minor` rather than `patch`** because `loopzero/server/rate-limit` publishes API it did not have:
  `resolveClientIpFromRequest`, which the generated entries import.

  ## What each entry reads

  | target        | address source                                                            |
  | ------------- | ------------------------------------------------------------------------- |
  | `cloudflare`  | `cf-connecting-ip` — written by the runtime, unforgeable through the edge |
  | `vercel`      | the `Request` it already builds                                           |
  | `netlify`     | its handler `context`                                                     |
  | `deno-deploy` | the `Deno.serve` info it was always handed and discarded                  |
  | `aws-lambda`  | its event's `sourceIp`                                                    |
  | `bun`         | `server.requestIP(request)` — the peer address, no proxy header involved  |

  Where none resolves, the entry answers **503 naming the target** rather than sharing one bucket.
  `security.rateLimit.trustProxy` reaches the generated entry for the first time, so a forwarded
  header is read only where the deployment says a proxy writes it.

  ## The upgrade no longer skips the limiter

  On `cloudflare` and `deno-deploy` the WebSocket upgrade was answered **above** the rate-limit
  check, so the cheapest way past a declared budget was to ask for the most expensive thing the entry
  hands out — a long-lived socket. The branch now sits below the check.

  The comment that justified the old order is the reasoning error worth naming: _a 101 carries no
  document and no script, so the security baseline does not apply to it_. True of the security
  **headers**, a document concern. False of the limiter, a resource concern. One sentence was
  carrying both claims.

  ## Exercised, not asserted

  Each emitted handler is loaded and **driven**: six targets, three calling conventions, three
  response shapes, two requests against a `max: 1` budget and one with no address anywhere.

  The upgrade fix was proved by mutation — reverting it failed **exactly 2 of 30** cases and left 28
  green, and the restoration was verified byte-identical rather than by an exit code. All-fail would
  have meant it did not compile; all-pass, that it never applied.

  Measured cost on the path this puts in front of every request: **about 0.9 µs**, and the address
  resolution is the larger half at roughly 4× the limiter it feeds.

  ## What a consumer does NOT get yet

  `loopzero build` still **exits 1** for a declared `security.rateLimit` on `cloudflare`, `vercel`,
  `netlify`, `deno-deploy` and `aws-lambda`: the counter does not survive between invocations there,
  and a limit that forgets is a limit that does not limit (B-257). The refusal names the target and
  says the config _"reads as protection the deploy will not have"_.

  `bun` is the one target that both resolves and enforces — for **one process**. Two processes hold
  two counters, and `BakeableRateLimit` carries no `store`, so the distributed adapter that
  `rate-limit-store.ts` documents cannot be declared from a generated entry.

## 0.70.2

### Patch Changes

- 44f6f4a: `scripts/probe-hydration.mjs` — an oracle for hydration errors that anyone can run.

  A hydration mismatch is the server's markup disagreeing with the client's first render, so both
  halves have to actually run, in a browser, against a built app. jsdom does not hydrate the way React
  hydrates, and asserting on a console string is not the same as asserting that nothing was thrown.

  It drives Chrome over the DevTools Protocol using Node's built-in `WebSocket` — no browser driver is
  declared anywhere in this monorepo, and adding one for a single script is the rung of the parsimony
  ladder this stops at.

  ```
  node scripts/probe-hydration.mjs --url http://127.0.0.1:3000
  ```

  Exit 0 clean · 1 the page threw or logged an error, each printed with its stack · **2 could not
  measure**. The third is the point: a probe that reports an unreachable URL as clean is worse than no
  probe, and this one did exactly that until a navigation guard was added — Chrome renders its own
  connection-error document and fires `load` over it.

- ab8295d: Scroll restoration now puts the container back where the user left it, instead of at 0
  (getloopscale/loopzero#421).

  Measured against `loopzero@0.70.1` scaffolded from npm with `.ssr(true)`, driving a real Chrome: a
  container scrolled to 2400, a client-side navigation, `history.back()` — and the offset read 0. Read
  straight out of `sessionStorage` on leaving the route:

  ```
  {"loopzero:scroll:default":"{\"main\":0}"}
  ```

  It stored **0**, not 2400. Nothing was lost in transit; the wrong number was written.
  `ElementScrollRestoration` saved the outgoing route's offsets from inside a `useLayoutEffect`, and
  React runs that AFTER committing the incoming route's DOM — so every element it queried was the new
  page's, sitting at the top.

  The restorer gained `record()`, which snapshots offsets while the route that owns them is still on
  screen, and the shell now calls it on every scroll (capture phase, because `scroll` does not bubble
  from an element; passive, because it never calls `preventDefault`). `save()` persists the recorded
  snapshot, falling back to reading the live targets when there is none — a route restored from a
  previous visit and never scrolled still has exactly one correct offset, and that is it.

  The decision lives in `scroll-restoration.ts` rather than the React shell, which is the split that
  file already argued for: this package's test environment is `node`, so the testable half is where
  the branches belong.

  Same journey after the fix: **2400 → navigate → back → 2400**.

## 0.70.1

### Patch Changes

- a4ead23: Every agent route of a freshly scaffolded, production-built app answered 500. Fixed
  (getloopscale/loopzero#871).

  Measured against the published 0.70.0, from nothing, with the three documented commands and no file
  modified:

  ```
  npm create loopzero@latest clean-app -- --yes
  npx loopzero build        # exit 0
  npx loopzero start

  GET /api/agents/chat/approvals
    -> 500  Cannot find module '<root>/src/src/server/agents/chat.ts'
  ```

  `src` was doubled. The asymmetry lived in one file: `generateManifest` is TOLD the project root and
  encodes agent paths as `relative(projectRoot, …)`, while `loadManifest` was not told and GUESSED it
  as `dirname(serverDir)`. The guess is right for `<root>/server` and wrong by exactly one level for
  `<root>/src/server` — which is what `create-loopzero` scaffolds, so the wrong case was the default
  case.

  The reader is now told the root, symmetric with the writer; `loopzero start` passes the `cwd` it
  already held. The parameter defaults to the old derivation, so a caller that genuinely has only a
  server dir is unchanged.

  After the fix, on the same scaffolded app: `GET /api/agents/chat/approvals` answers 200, and
  `POST /api/agents/chat` answers 403 from the CSRF gate — the route is reached and its policy runs,
  where before the 500 happened before any policy was consulted.

## 0.70.0

### Minor Changes

- 25d29fc: `server/context` and `server/middleware` are now found as `.ts`, `.tsx`, `.js` or `.jsx` — the same extensions an agent may carry. They were resolved as `.ts` only.

  The consequence for a JavaScript project was silent and pointed the wrong way: its agents were found, because `scanAgents` already accepted four extensions, while its `server/context.js` was not. `createServerContext` returned `{}`, every policy saw `subject: null`, and that is indistinguishable from a caller who sent no credential — so a project whose identity resolution simply was not being loaded looked like a project whose callers were all anonymous.

  `.ts` is tried first, so a project holding both keeps resolving exactly what it resolved before.

- 6416ddd: An identity resolution that throws now answers `500 IDENTITY_UNAVAILABLE` instead of escaping the deploy entry. Previously a `createContext` that threw in `server/context.ts` propagated out of the handler, so what a caller received was whatever the runtime made of an unhandled rejection rather than the error envelope this framework produces everywhere else.

  The new code exists so an operator can tell two things apart that used to look identical: **a caller who sent no credential** (`403 FORBIDDEN`, the policy refusing `subject: null`) and **the thing that reads credentials being broken** (`500 IDENTITY_UNAVAILABLE`). Absorbing the failure would have produced the first for the second, which is the worse of the two errors — a broken identity source reading, in a log, as a routine refusal.

  Only the application's own resolution is shaped this way. A policy that throws, or a `policy` export of the wrong type, still surfaces as it did: those are a developer's mistake rather than a runtime outage, and one code for two problems helps nobody.

### Patch Changes

- 021d11f: A configured `agentsDir` that resolves to nothing now says so instead of finding zero agents in
  silence. The result was byte-identical to "this app declares no agents" — `[]`, and no output — so
  a deployed `/api/agents/<name>` answered 404 with an empty server log and an operator had no reason
  to suspect configuration rather than the agent file.

  The value is a path relative to the project root, so an absolute one is joined onto it and cannot
  resolve; that is the loudest way in, and the warning names it. A typo, a missing nesting level and
  a directory a build did not copy reach the same branch and get the same line.

  A project that configures nothing stays silent — having no agents is the ordinary case, and a
  warning that fires on ordinary work is a warning people learn to ignore. The report is emitted at
  most once per resolved path, because the scan runs per request on a scanned deploy target.

## 0.69.0

### Minor Changes

- fb3ebe7: `GET /api/agents/<name>/approvals` now answers `{ approvals: [...], scope: 'instance' }`. The
  `scope` field is new and present on every response.

  It matters because the registry behind that listing is a process singleton, and every deploy target
  the endpoint became reachable on is multi-instance by construction — a Worker is isolates, a Lambda
  is concurrent invocations. An owner whose run paused on another instance was answered
  `200 {approvals: []}`, which is indistinguishable from "nothing is pending". A pending approval that
  reads as absent is worse than an error: the operator stops looking.

  The declaration rides on every response and not only the empty one, because the empty case is the
  half that is obvious and not the whole of it — a listing of two from one instance can be two of
  five, and a caveat present only when the list is empty would vanish exactly when a caller starts
  trusting the numbers.

  The value is read from the registry rather than written into the handler. That interface is
  injectable so a durable store can replace the in-process one, and a constant in the handler would
  become false the day somebody wires that up. A registry that declares nothing is read as
  `'instance'`: silence takes the narrow claim, because a registry that cannot say how far it reaches
  must not be reported as speaking for a deployment. Nothing shared ships today; `'shared'` exists so
  that adding one later does not mean editing the listing.

  The decision behind the single-process contract is recorded in `docs/adr/0017`, which four
  production files had been citing as a document that did not exist.

- fb3ebe7: Three of the six Web deploy targets carried no agents at all. `vercel`, `netlify` and `aws-lambda`
  emitted an entry that never asked the agent aux dispatcher, so `GET /api/agents/<name>/approvals`
  fell through to the run handler and answered `BAD_REQUEST` for want of a message — on a target the
  framework advertises as supported, with no diagnostic anywhere. All six now carry the fragment.

  The reason the three had been skipped did not survive re-measurement, and it is worth recording
  because it is the kind of mistake that looks like evidence. The three were counted by how many
  `new Request` occurrences each entry contained — vercel 2, netlify 0, aws-lambda 1 — and the
  conclusion drawn was that a Web-`Request`-shaped branch could not reach them. That measures how
  each entry OBTAINS a request, which is a different question from whether it has one: netlify's
  handler is `(request, context)` and already receives a Web `Request`; aws-lambda already builds one
  with `eventV2ToRequest(event)` for its CORS matcher; vercel already builds one and hands it to
  `createWebShim`. All three had the shape the branch needs, so all three now use the ONE fragment
  rather than getting a near-copy each.

  Two behaviour changes come with it, named rather than left to be discovered. On `vercel` the
  Node-to-Web conversion is hoisted above the agents branch, so an unmatched `POST` now has its body
  drained where it did not — the safer direction, since an unconsumed Node request socket is what
  holds a connection open. And on all three the build now passes the project's configured
  `agentsDir`, which the option accepted and no build supplied: a project that had configured one was
  silently getting the default `agents`.

  Every emitted entry is now also run through the compiler as part of the suite. These adapters build
  JavaScript out of template literals, and an assertion that a string contains the right words cannot
  see an unbalanced brace.

### Patch Changes

- Updated dependencies [e5c4b19]
  - loopzero-http@2.3.0

## 0.68.0

### Minor Changes

- 2642c4d: A server-rendered route now declares the chunks it needs, so the browser is told up front instead of
  discovering them when the entry executes. It holds on all three paths a document can be produced on:
  the synchronous SSR document, the streaming one, and the Cloudflare worker — which has no filesystem
  and therefore bakes the map in at build time.

  The streaming path is worth naming separately, because it was the one the first revision missed. The
  injector was wired into `buildSsrHtml`, which serves the synchronous branch only, while a request
  with `ssrStreaming: true` is dispatched before it ever gets there — so the feature was off for
  exactly the configuration a production app is most likely to run. The exclusion argued beside that
  code is about metadata hoisting, which needs the rendered body; a `modulepreload` link needs nothing
  from it, so the argument never reached this case.

  Also in this release, for a consumer:

  - A scaffolded app hydrates again with SSR on. Two module instances of the router reached one
    bundle, so the provider that was filled was not the one `useLocation()` read; `resolve.dedupe` now
    collapses them.
  - A route served behind a proxy gets its preloads. The lookup matched the route against the raw
    request target, which a proxy rewrites.
  - `loopzero/server/http` exports `injectModulePreloads`. It was first added to the `loopzero/server`
    umbrella alone, which is deprecated and has no migration path off it.

### Patch Changes

- Updated dependencies [2642c4d]
  - loopzero-http@2.2.0

## 0.67.0

### Minor Changes

- 1e9e336: Add the preview marker — a signed, expiring credential that marks a request as a preview,
  and the response headers that keep a preview out of indexes and caches.

  The expiry travels **inside the signed payload**, not beside it. A cookie's own `Max-Age`
  is advisory: a client that keeps sending an expired cookie is not misbehaving, it is
  merely a client, so the server has to be the one that refuses. `isPreview` reads the `exp`
  the signature covers and compares it against now.

  A preview response carries `X-Robots-Tag: noindex, nofollow` and `Cache-Control: private,
no-store`. The prerender exemption that applies to the nonce deliberately does **not**
  apply here: a prerendered preview is still a preview, and a shared cache holding one is
  the failure this closes.

### Patch Changes

- 1e9e336: Scope the HITL approvals listing to the caller. `GET /api/agents/{name}/approvals`
  returned every pending approval in the process to any admitted caller, so one tenant
  could read another tenant's approval ids, tool names and arguments — and, holding an
  id, act on a decision that was never theirs to make.

  The listing now filters by the subject the request resolved to. An approval whose owner
  the registry does not know stays visible, because withholding it would break a
  single-tenant application that never declared a policy; an approval with a known owner
  is visible only to that owner.

  The subject is resolved **once**, during admission, and reused. Resolving it again in the
  listing branch would have run an application's `createContext` for urls the dispatcher
  declines, which is the contract `resolveSubject` already had and the reason the admission
  path returns the subject instead of recomputing it.

## 0.66.1

### Patch Changes

- Updated dependencies [c3d677d]
- Updated dependencies [4aa6602]
- Updated dependencies [fb80f7d]
- Updated dependencies [54d87cf]
- Updated dependencies [b81957c]
- Updated dependencies [d4c00bb]
- Updated dependencies [f6a5526]
- Updated dependencies [3d73fd2]
  - loopzero-agents@15.0.0
  - loopzero-presenter@0.10.0

## 0.66.0

### Minor Changes

- ef049e1: The declared `loopzero-sdk` range no longer admits a floor that delivers zero parity.

  `packages/agents` declared `^4.52.1 || ^5.0.0` and `packages/loopzero` peer-declared the same. Measured
  by unpacking the published tarballs, against a control of `AgentOptions` (83-86 files in every one):

  | surface                          | 4.52.1 | 5.0.0 | 5.3.0 | 5.4.0 |
  | -------------------------------- | ------ | ----- | ----- | ----- |
  | `CompatSurface`                  | 0      | 10    | 10    | 10    |
  | `.claude/rules/*` discovery spec | 0      | 4     | 4     | 4     |
  | `settings.local.json`            | 0      | 4     | 4     | 4     |
  | `CLAUDE_PROJECT_DIR`             | 0      | 14    | 14    | 14    |

  The boundary is the 4→5 major exactly, and the lower half of the declared range delivered **zero**
  parity. Not one missing surface — every surface at once, invisibly, because the package resolves,
  compiles and runs. This repository's own lockfile resolved 4.52.1, so its green suite was green
  against an SDK where `compatSources` does not exist as an option.

  **Why the range rather than a fourth runtime guard.** Three version guards already exist
  (`HOOK_GATE_SINCE`, `COMPAT_IMPORT_SINCE`, and the `compatSources` warning), and every one is on a
  path where this layer PASSES AN OPTION to the SDK. The surfaces above are not like that: nothing is
  passed, the SDK reads a file or it does not, so there is no call site to guard. A fourth check could
  not have been written. The reason the floor stayed low is recorded in the code and has expired —
  _"Until this package's floor can name a stable 5.x"_; `loopzero-sdk@5.5.0` is `latest`, and stable
  5.x has existed since 5.3.0.

  **The floor is `^5.3.0`, and the first attempt at `^5.0.0` was wrong for an instructive reason.**
  Verifying that the four parity surfaces exist at 5.0.0 — they do — was necessary and not sufficient.
  The persistence barrel is GENERATED from the resolved copy, so it also ships whatever that copy
  exports, and six of those names do not exist at 5.0.0. The DTS build fails against the bottom of the
  range, which a consumer meets as a build error rather than as a typed refusal.

  Caught by `dep-check / suite at the bottom of every declared range`, the job that skips on a pull
  request into `develop` and runs on one into `main` — it fired exactly where it was designed to.

  Measured with controls at each version (positive `transcriptPath` = 1, invented name = 0): 5.0.0
  carries **1 of the 7**; 5.3.0, 5.4.0 and 5.5.0 carry **7 of 7**. So 5.3.0 is the lowest version
  _proven_ to work, not necessarily the first — the two releases between them are not in the measured
  set, and a declared floor that was proven beats one that was inferred.

  **Why not 5.4.0.** `local.hooks` and the narrowed `compatSources[].import` landed in
  5.4.0, which is inside the new range — and that is deliberate. Both already throw a typed error
  naming the version they need. Raising the floor to 5.4.0 would strand every 5.0-5.3 consumer who
  uses neither, in order to duplicate a refusal that already announces itself. The invariant is that
  every version the range admits either works or fails with a typed error naming what it needs; none
  fails in silence. A silent gap is closed by the range, a named one is not.

  **What the narrowing exposed, which is the item's real value.** The workspace itself resolved
  4.52.1, so raising the floor moved it to 5.5.0 and five test files went red with no production line
  changed. Each was something never verified:

  - `packages/agents/persistence` gained **7 exports** it had never been able to carry —
    `LiveTranscriptError`, `legacyTranscriptPath`, `listSessions`, `sessionUuidFor`,
    `ListSessionsOptions`, `SessionIdSource`, `SessionListing`. None were withheld; they were
    unreachable. The barrel is generated from the resolved copy, and a barrel generated against the
    bottom of a range ships the bottom of the range. `LiveTranscriptError` carried a note ending
    _"revisit when the floor moves past 4.x"_ — this is that revisit.
  - `assembleM8CreateOptions`'s `deps.sdkVersion`, documented "Injectable for tests", reached the hook
    gate and **not** the narrowed-import gate. So that gate could only ever read the ambient
    installation, and its test passed because the machine happened to resolve 4.52.1. The seam now
    reaches both, and the refusal is pinned with a version on each side rather than one.
  - `effectiveToolNames` entered the root bar in 5.x and was invisible here. Recorded `out` with
    measured evidence (0 callers in this repo, 0 in the downstream product, against probe controls of
    3 and 90) rather than by taste.

  **Why `loopzero` takes a minor and not a major.** Narrowing a dependency range IS breaking, and under
  semver 0.x the breaking slot is the MINOR — `major` on a 0.x package means declaring 1.0.0, which is a
  statement about stability, not about this change. `loopzero` is at 0.65.0 and has never taken a major:
  its own CHANGELOG carries entries labelled "BREAKING for hand-built compiled options" that shipped as
  minors. `public-copy.md § 3` refuses the production-ready claim until there is sustained measured
  evidence, and a 1.0.0 cut is that claim in the one place every consumer reads it. `loopzero-agents`
  (13.4.0) and `create-loopzero` (2.0.0) are past 1.0, so their majors are the ordinary encoding.

  **Breaking:** a consumer pinned to `loopzero-sdk@4.x` can no longer install these packages. That
  consumer was already receiving none of the `.claude` compatibility the packages advertise, and
  `HookGateUnsupportedError` was already refusing them outright if they declared a hook gate. `loopzero`
  moves with `agents` because it depends on it: a peer range advertising a major its own dependency
  rejects is unsatisfiable at install time and says nothing until then.

### Patch Changes

- Updated dependencies [f28ebd5]
- Updated dependencies [6c1a602]
- Updated dependencies [24e1fab]
- Updated dependencies [ef049e1]
- Updated dependencies [914e177]
  - loopzero-agents@14.0.0

## 0.65.0

### Minor Changes

- 4709eec: **`escapeHtml` is exported, and says which context it is safe in** (#611).

  The framework had the function, kept it private inside the OpenAPI docs renderer, and an adopter
  building an HTML e-mail body wrote it again — same four characters, same order, same omission of
  `'`. Neither escaped the apostrophe, and neither had to: both call sites interpolate into text
  content, where four characters are enough. They were right by luck rather than by having been told,
  and the caveat is the part that does not survive being re-derived.

  `loopzero/server/security` now exports two functions with two names, so the decision is visible where
  the interpolation happens:

  ```ts
  import { escapeHtml, escapeHtmlAttribute } from 'loopzero/server/security'
  ;`<title>${escapeHtml(title)}</title>` // text content
  `<a href='${escapeHtmlAttribute(url)}'>` // quoted attribute — escapes ' and ` too
  ```

  Both run as a single character-class pass, which also removes the ordering hazard the chained
  `.replace()` idiom carries: run the ampersand last and `<` has already become `&lt;`, which the
  ampersand pass then turns into `&amp;lt;`. The docs renderer consumes them instead of carrying its
  own copy.

  Same shape as #574 (`@Public()`, `Authenticated()`): the framework owns the primitive, so it owns
  the caveat with it.

- 8333525: **A `@Controller` route runs the plugin lifecycle** (#607).

  `dispatchControllerRequest` had no parameter for a plugin runner, so neither of its two callers
  could pass one. A controller route therefore ran no hook at all under `loopzero start` — not
  `onRequest`, not `preHandler`, not `onResponse`, not `onError` — and under `loopzero dev` only the
  `onRequest` the middleware happened to fire before matching, which reached controllers by accident
  rather than by design.

  Measured against a real adopter: its identity plugin had never run, so `ctx.subject` was never
  populated, while the boot log reported the plugin registered. Nobody noticed because the app's
  guards read the session from the `Request` directly. An app using `.policy(({ subject }) => …)` on
  a controller route would have been refusing every caller instead. The same app then added rate
  limiting to three routes that bill a third party per call, wrote it as a `preHandler`, and it
  enforced nothing while reading exactly like protection.

  **`onRequest` fires once per request in `loopzero dev`, not twice** (#609).

  The dev middleware called `runOnRequest` before matching a route, and `executeRoute` called it
  again for the route it matched. Nothing deduped them, so every matched file route fired `onRequest`
  twice in dev and once under `loopzero start`. Anything a hook counted, billed, audited or traced was
  doubled on the surface nobody instruments and correct on the one that ships.

  The pre-match call still exists, and still does the job it was added for — letting a plugin serve a
  path no route owns, such as `loopzero-plugin-openapi` on `/api/docs`. It has moved to the end of
  that arm, so it runs only when neither a file route nor a controller owns the request.

  Both defects had one cause: the dev middleware had a second, uncoordinated entry into the
  lifecycle, and the controller path had none. Fixing either alone makes the other worse, which is
  why they ship together.

  **What this changes for an existing app.** A `preHandler` that short-circuits now applies to
  controller routes, where it previously did not. If a hook was written expecting to govern only file
  routes, it now governs both — which is the contract as documented, and may refuse traffic the app
  was serving. A hook whose side effect was tuned around the doubled dev count will now see half as
  many in dev, matching what production always reported.

  Hooks still cannot reach a controller handler's arguments: a controller method receives its inputs
  through parameter decorators, so a decoration written onto the plugin `ctx` has no seam to arrive
  through. Only file routes read `ctx`. That limit is unchanged by this fix and is not what either
  issue reported.

- 9b5da86: **A controller route can name a rate limit, and a guard can refuse with 429** (#612).

  `loopzero/server/rate-limit` exported a complete limiter and nothing a `@Controller` route could use,
  so every app wrote the adapter — the third instance of a pattern whose first two shipped as
  `@Public()` and `Authenticated()` (#574). The hand-written adapter could not be correct, for two
  reasons that were not the author's fault:

  - **A guard could not answer 429.** `canActivate` returns a boolean, so a refused caller received
    `403 Forbidden resource` and the `X-RateLimit-*` the limiter had just computed were discarded —
    a guard owns no response to attach them to. "You are not allowed" and "you are allowed, later"
    read identically, and a well-behaved client had nothing to back off on.
  - **The intuitive alternative was silently inert.** A `preHandler` plugin enforced nothing on
    controller routes (#607, fixed in the same line of work) while reading exactly like protection.

  **`loopzero/server/rate-limit` now exports `RateLimited`:**

  ```ts
  @Post('stt')
  @UseGuards(Authenticated(sessions), RateLimited({ max: 20, windowMs: 60_000 }))
  transcribe() { ... }
  ```

  A refused caller gets `429` with `Retry-After`, `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
  `scope: 'shared'` pools several routes into one budget, which is what an app capping endpoints that
  bill a third party per call actually wants. The constructor **throws** on a configuration that
  cannot tell callers apart — `keyBy: 'ip'` with no `trustProxy` and no `identify` — because a Web
  `Request` has no socket address, and accepting it would put every visitor in one bucket: a limiter
  that refuses the whole internet after N requests while reading as protection until it does. It does
  not attach `X-RateLimit-*` to allowed responses, and says so in its docblock rather than shipping a
  header that appears under one dispatcher and vanishes under another.

  **`loopzero-http`:**

  - `HttpException` accepts and carries `headers`, and every dispatcher renders them through one
    `httpExceptionToResponse` instead of four hand-built `new Response(...)` calls. `429` without
    `Retry-After`, `401` without `WWW-Authenticate` and `405` without `Allow` are all half an answer.
  - The guard pipeline is one `runGuards` shared by `LoopZeroApp`, `createDecoratorHandler` and the
    LoopZero plugin, instead of four copies — the arrangement #576 already paid for once. A guard
    throwing an `HttpException` now reaches the client with its status and headers on all three, agent
    routes included, where the exception previously escaped the dispatcher entirely.
  - The published types say these exceptions are `Error`s again. `tsup` had been erasing the
    inheritance into an anonymous structural type, so an app writing `throw new UnauthorizedException()`
    tripped `@typescript-eslint/only-throw-error` against the framework's own exceptions — and the
    lint was right about what the `.d.ts` claimed.

- d2b5413: **A session secret that looks like a placeholder no longer boots in production** (#610).

  `assertProductionSecret` reached both session constructors already (#429's half of the fix) and
  still admitted every placeholder an adopter actually writes. Its whole vocabulary was
  `/CHANGE_ME|demo[-_]|placeholder/i`, so the 32-character floor was the only condition that ever
  fired — and a placeholder long enough to clear that floor is exactly what a developer produces when
  the error message asks for 32 characters. Measured against `loopzero@0.64.0` with
  `NODE_ENV=production`, all five of these started a server:

  ```
  ACCEPTED  "dev-only-session-secret-32-chars-min-xxxx"   ← a real app's fallback
  ACCEPTED  "changemexxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"    ← the pattern wants CHANGE_ME, not changeme
  ACCEPTED  "devxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  ACCEPTED  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"    ← forty identical characters
  ACCEPTED  "test-secret00000000000000000000000000000"
  ```

  An app that falls back to a literal when its env var is unset then signs production cookies with a
  value published in its own source. Reading the repository is the whole attack: forge the cookie,
  and the server accepts any identity. The adopter that surfaced this had two such fallbacks, the
  second written because the first one was a pattern.

  The rules now live in `loopzero/server/auth`'s new `inspectSecret`, exported so the same question can
  be asked of a webhook secret or a signing key: a vocabulary of words that appear in strings people
  type and not in generated output, a floor on distinct characters that refuses `aaaa…`, and a
  repeated-block check. The distinct-character floor is 8 rather than 12 on purpose — a real
  `openssl rand -hex 32` carries about 14 with a tail below 12, and a guard that refuses correct input
  is a guard somebody disables.

  **Two behaviour changes to know about:**

  - A production boot with a weak secret now throws where it previously proceeded. That is the point
    of the change, and the message names which rule fired.
  - The error no longer echoes the first 16 characters of the secret. An error message reaches stdout,
    the crash reporter, and everything that aggregates them; the index and the reason identify which
    secret is wrong without publishing half of it.

- cfe7f4c: **`loopzero-sdk@5.x` is now supported, alongside 4.x**
  ([#654](https://github.com/getloopscale/loopzero/issues/654)).

  The declared range becomes `^4.52.1 || ^5.0.0` (`^4.49.0 || ^5.0.0` for `loopzero-presenter`), and
  the full suite passes on both halves: 7533 tests against `4.52.1` and 7533 against `5.0.1`.

  This unblocks plugins whose open-ended `loopzero-sdk` peer resolves to 5.x. Until now `loopzero` was
  the package that **refused** that resolution — the ERESOLVE named the plugin, but the bound that
  could not be satisfied was this one.

  **What had to change, and why it was not a version bump.** SDK 5.x writes a transcript to
  `${sessionUuidFor(sessionId)}.jsonl` where 4.x wrote `${safeSessionId(sessionId)}.jsonl` — a
  SHA-256 over a namespace, so the filename stopped being the session id and the mapping does not
  invert. `listSessions` derived ids from filenames, so listing, protection, GC and deletion all
  returned UUIDs where callers passed ids. One defect, twenty-nine failing tests.

  The id is now read from the transcript **record**, which the SDK writes on both majors and which is
  authoritative where the name was only a convention. The filename stem remains the fallback, so a
  truncated transcript still appears in a listing rather than dropping out of GC's sight.

  `LiveTranscriptError` — 5.x's new name for `LiveSessionError` — deliberately does not cross the
  `loopzero-agents` layer: it does not exist on the 4.x half, and 5.x keeps the old name working and
  deprecated, so the name that crosses is the one both majors have.

### Patch Changes

- 59d6dcc: A transcript nobody can read is listed without an id, and keeps its protection

  `listSessions` fell back to the filename stem whenever the first record could not be read. Under
  `loopzero-sdk` 5.x that stem is a one-way hash of the id, so the fallback did not return a degraded
  id — it returned an identifier belonging to no session. Session GC keyed protection on it, so a
  session someone had DECLARED protected lost its protection and was planned for deletion, while the
  registry removal was called with the hash and left the real entry behind.

  Protection now runs in the direction that has a function. `transcriptPath(root, cwd, id)` is total on
  both majors and its inverse is not, so protection is keyed by transcript PATH and caller-supplied ids
  are mapped forward onto paths. Whether a transcript can be read stops mattering to whether it is
  protected.

  Breaking, inside the unreleased 13.0.0 line:

  - `SessionSummary.id` is `string | undefined`, alongside a new `idSource: 'transcript' | 'unavailable'`.
    It is never derived from the filename.
  - **`protectedTranscripts` is RENAMED to `protectedTranscriptPaths`, and the rename is the fix.** Its
    keys changed from session ids to transcript paths while the signature stayed `Map<string, string>`,
    so a consumer that mapped the keys forward through `transcriptPath` — correct when they were ids —
    kept compiling and started double-mapping, leaving its protection array matching nothing. Measured
    on a real consumer against this build: `deleteSession` collected a session holding a LIVE writer
    lease. The old name is gone rather than aliased; a silent break that loses data is worse than a
    loud one, and an alias would have preserved the silence. `transcriptOf(id, cwd, root)` maps forward
    for callers that hold an id.
  - `GCCandidate.id`, `GCKept.id` and `GCError.id` admit `undefined` for the same reason.
  - `RunTranscriptGCResult` gains `orphaned` — transcripts collected whose session id could not be
    read, by path. A separate list rather than a second meaning inside `removed`, which answers "which
    sessions did I collect"; `loopzero sessions gc` reports both, and never prints a filename where an id
    belongs.

  Closes getloopscale/loopzero#668.

- 777258c: **`loopzero-studio` is no longer declared as an optional peer dependency.**

  Nothing changes at runtime. `/_studio` still mounts when Studio is installed, still no-ops when it
  is not, and still warns when an installed copy does not export `loopzeroStudio()`.

  What changes is that this package no longer pins a compatible range for a package it does not
  install. The declaration bought one thing — `npm install` refusing an incompatible pair up front —
  and charged the release train for it:

  > `loopzero-agents@13.0.0-next.0` could not publish. npm resolved this optional peer to the
  > published `loopzero-studio@0.3.0`, whose own peer read `loopzero-agents ">=11.0.0 <13"`, and the
  > install failed `ERESOLVE`.

  The 13 was not even a break. Changesets promotes a peer-dependent to major when a peer takes a minor
  bump, and that changelog carries Minor and Patch sections only. So a dev-only route, in a package
  this repository never installs, held four packages' release hostage to a second repository's release
  cycle.

  The runtime already covers what the declaration promised (`integrate-studio.ts`):

  - **absent** → no `/_studio`, silently, which is the normal case for an app that never asked for it
  - **installed but skewed** → `console.warn` naming the package and telling the reader to check the
    installed version

  That is the same information the peer range carried, delivered at the moment it matters, to the
  person who actually installed Studio.

  **Genuinely lost:** `npm install` no longer refuses an incompatible pair before anything runs.
  Anyone pinning both should read that warning as the contract. The docblock in
  `integrate-studio.ts` records this so the declaration is not re-added without the trade being
  re-made.

- c59abf6: The dev-server integration tests wait until the server accepts

  Two release pull requests failed on `TypeError: fetch failed` in one day. `startDevServer` resolving
  assigns the address; it does not make the listener accept, and the tests read `.address().port` the
  instant the promise settled and connected. `port: 0` sharpens it — the address cannot be pre-checked.

  "Resolved is not ready" is the same sentence this package wrote about a different promise when
  `Agent.delete` resolved having removed nothing.

  `waitForServer` polls until one connection succeeds, and on exhaustion FAILS naming the port and the
  elapsed time, so a genuine boot failure stays distinguishable from a slow one. Not a fixed sleep: a
  sleep turns a race into a slower race and hides it on fast machines.

  Closes getloopscale/loopzero#699.

- ecda4ae: The agent-module parameter names what it accepts, so a wrong shape fails at compile time

  `streamAgentTurnInProcess` and `compileAgentModule` took `mod: unknown`, so the contract lived only
  in the runtime guard. A consumer whose producer became `async` handed a `Promise` straight through
  and shipped two releases in which no turn could run — with typecheck, 1213 tests, lint and twelve CI
  checks green. The runtime was never wrong: it refused the Promise and threw a typed error. What
  failed was the moment.

  Both now take `AgentModule`, exported alongside them and re-exported from `loopzero/server/agent`.
  The type mirrors the runtime guard rather than the fuller `CompiledAgentOptions` — an array under
  `tools`, an object under `agents` — so it refuses nothing that compiled before.

  `loopzero-tauri/sidecar`'s `runTurnToJsonl` is narrowed too: a desktop sidecar imports its agent
  module statically, which is exactly where a type catches the mistake.

  Entry points that receive a module from a path discovered at runtime keep taking `unknown`, and now
  say so by calling the new `compileLoadedAgentModule`. Their `unknown` has a reason; before this, the
  boundary that had one was indistinguishable from the one that did not.

  Closes getloopscale/loopzero#663.

- 5e3e770: **The release guard no longer reports a published package as unpublished**
  ([#652](https://github.com/getloopscale/loopzero/issues/652)).

  npm registers a version minutes after `publish` returns — measured 5m04s for
  `loopzero-sdk-cache@1.0.2` on 2026-09-04. `verify-release-published.mjs` read the registry with a
  30s budget, so on any release with several packages it exhausted the budget and printed
  `✗ <pkg>@<version> was NOT published` for packages that had published fine.

  Raising the budget is the wrong knob: one large enough to be correct makes the gate mostly sleep,
  and a six-minute gate is one people cancel.

  **The two failures are distinguishable on the write path, not the read path.** `#366` — the
  credential gone — is `E404 … PUT`, reported by the publish itself, immediately. Registration lag is
  a successful PUT whose GET has not caught up. So `pnpm release` now records what `changeset publish`
  said, and the guard reads it: a package the publish errored on fails the release naming that cause;
  a package the publish wrote and the registry has not shown yet is reported as pending, not as a
  failure; a package the publish never attempted is still the `#366` empty green and still fails.

  Absence of a log never becomes success — it is reported as unconfirmed.

- a2d5cd3: **The root release record now names every version that was cut, including releases nobody wrote
  prose for** ([#656](https://github.com/getloopscale/loopzero/issues/656)).

  `record-root-changelog.mjs` returned early whenever `## [Unreleased]` was empty, so a second
  `changeset version` run — one whose prose the previous cut had already drained — bumped packages
  and left the root record silent about them. `check-changelog-current.mjs` then failed, hours later,
  attached to whichever unrelated pull request happened to run CI next.

  The two scripts disagreed about what silence means: one treated an empty `[Unreleased]` as nothing
  to do, the other treats an unnamed release as a defect. The heading settles it — the gate matches
  on the heading naming the version and never on the body.

  **The rule that prose is moved and never invented is unchanged.** A heading is a fact about what
  was cut and when; a change description is a claim about what changed, and stays the human's to
  write. A release with no entry gets its heading plus a pointer to the per-package changelogs, not a
  generated `### Added`.

- Updated dependencies [1202e86]
- Updated dependencies [c59abf6]
- Updated dependencies [bb0f451]
- Updated dependencies [9725bf1]
- Updated dependencies [dcb461f]
- Updated dependencies [ca44ee7]
- Updated dependencies [dcb461f]
- Updated dependencies [6b07960]
- Updated dependencies [a7e35bb]
- Updated dependencies [dcb461f]
- Updated dependencies [9725bf1]
- Updated dependencies [dcb461f]
- Updated dependencies [5211721]
- Updated dependencies [dcb461f]
- Updated dependencies [dcb461f]
- Updated dependencies [ac29eff]
- Updated dependencies [1202e86]
- Updated dependencies [1202e86]
- Updated dependencies [1202e86]
- Updated dependencies [1202e86]
- Updated dependencies [1202e86]
- Updated dependencies [1202e86]
- Updated dependencies [98b2565]
- Updated dependencies [9725bf1]
- Updated dependencies [59d6dcc]
- Updated dependencies [feb5781]
- Updated dependencies [e7a4d65]
- Updated dependencies [fe8a0c6]
- Updated dependencies [2bc5d84]
- Updated dependencies [2bc27d3]
- Updated dependencies [dcb461f]
- Updated dependencies [eaac7b0]
- Updated dependencies [1202e86]
- Updated dependencies [ec899f4]
- Updated dependencies [dcb461f]
- Updated dependencies [019f828]
- Updated dependencies [9b5da86]
- Updated dependencies [dcb461f]
- Updated dependencies [e4f2e78]
- Updated dependencies [6ca2f50]
- Updated dependencies [a7f4d3d]
- Updated dependencies [1202e86]
- Updated dependencies [dcb461f]
- Updated dependencies [0ed0d96]
- Updated dependencies [dcb461f]
- Updated dependencies [a2b0a59]
- Updated dependencies [462bb62]
- Updated dependencies [ecda4ae]
- Updated dependencies [9915c19]
- Updated dependencies [5451233]
- Updated dependencies [cfe7f4c]
- Updated dependencies [0731584]
  - loopzero-agents@13.0.0
  - loopzero-http@2.1.0
  - loopzero-presenter@0.9.0

## 0.65.0-next.5

### Patch Changes

- c59abf6: The dev-server integration tests wait until the server accepts

  Two release pull requests failed on `TypeError: fetch failed` in one day. `startDevServer` resolving
  assigns the address; it does not make the listener accept, and the tests read `.address().port` the
  instant the promise settled and connected. `port: 0` sharpens it — the address cannot be pre-checked.

  "Resolved is not ready" is the same sentence this package wrote about a different promise when
  `Agent.delete` resolved having removed nothing.

  `waitForServer` polls until one connection succeeds, and on exhaustion FAILS naming the port and the
  elapsed time, so a genuine boot failure stays distinguishable from a slow one. Not a fixed sleep: a
  sleep turns a race into a slower race and hides it on fast machines.

  Closes getloopscale/loopzero#699.

- Updated dependencies [c59abf6]
  - loopzero-agents@13.0.0-next.9

## 0.65.0-next.4

### Patch Changes

- 59d6dcc: A transcript nobody can read is listed without an id, and keeps its protection

  `listSessions` fell back to the filename stem whenever the first record could not be read. Under
  `loopzero-sdk` 5.x that stem is a one-way hash of the id, so the fallback did not return a degraded
  id — it returned an identifier belonging to no session. Session GC keyed protection on it, so a
  session someone had DECLARED protected lost its protection and was planned for deletion, while the
  registry removal was called with the hash and left the real entry behind.

  Protection now runs in the direction that has a function. `transcriptPath(root, cwd, id)` is total on
  both majors and its inverse is not, so protection is keyed by transcript PATH and caller-supplied ids
  are mapped forward onto paths. Whether a transcript can be read stops mattering to whether it is
  protected.

  Breaking, inside the unreleased 13.0.0 line:

  - `SessionSummary.id` is `string | undefined`, alongside a new `idSource: 'transcript' | 'unavailable'`.
    It is never derived from the filename.
  - **`protectedTranscripts` is RENAMED to `protectedTranscriptPaths`, and the rename is the fix.** Its
    keys changed from session ids to transcript paths while the signature stayed `Map<string, string>`,
    so a consumer that mapped the keys forward through `transcriptPath` — correct when they were ids —
    kept compiling and started double-mapping, leaving its protection array matching nothing. Measured
    on a real consumer against this build: `deleteSession` collected a session holding a LIVE writer
    lease. The old name is gone rather than aliased; a silent break that loses data is worse than a
    loud one, and an alias would have preserved the silence. `transcriptOf(id, cwd, root)` maps forward
    for callers that hold an id.
  - `GCCandidate.id`, `GCKept.id` and `GCError.id` admit `undefined` for the same reason.
  - `RunTranscriptGCResult` gains `orphaned` — transcripts collected whose session id could not be
    read, by path. A separate list rather than a second meaning inside `removed`, which answers "which
    sessions did I collect"; `loopzero sessions gc` reports both, and never prints a filename where an id
    belongs.

  Closes getloopscale/loopzero#668.

- Updated dependencies [59d6dcc]
  - loopzero-agents@13.0.0-next.3

## 0.65.0-next.3

### Patch Changes

- ecda4ae: The agent-module parameter names what it accepts, so a wrong shape fails at compile time

  `streamAgentTurnInProcess` and `compileAgentModule` took `mod: unknown`, so the contract lived only
  in the runtime guard. A consumer whose producer became `async` handed a `Promise` straight through
  and shipped two releases in which no turn could run — with typecheck, 1213 tests, lint and twelve CI
  checks green. The runtime was never wrong: it refused the Promise and threw a typed error. What
  failed was the moment.

  Both now take `AgentModule`, exported alongside them and re-exported from `loopzero/server/agent`.
  The type mirrors the runtime guard rather than the fuller `CompiledAgentOptions` — an array under
  `tools`, an object under `agents` — so it refuses nothing that compiled before.

  `loopzero-tauri/sidecar`'s `runTurnToJsonl` is narrowed too: a desktop sidecar imports its agent
  module statically, which is exactly where a type catches the mistake.

  Entry points that receive a module from a path discovered at runtime keep taking `unknown`, and now
  say so by calling the new `compileLoadedAgentModule`. Their `unknown` has a reason; before this, the
  boundary that had one was indistinguishable from the one that did not.

  Closes getloopscale/loopzero#663.

- Updated dependencies [ecda4ae]
  - loopzero-agents@13.0.0-next.2

## 0.65.0-next.2

### Minor Changes

- cfe7f4c: **`loopzero-sdk@5.x` is now supported, alongside 4.x**
  ([#654](https://github.com/getloopscale/loopzero/issues/654)).

  The declared range becomes `^4.52.1 || ^5.0.0` (`^4.49.0 || ^5.0.0` for `loopzero-presenter`), and
  the full suite passes on both halves: 7533 tests against `4.52.1` and 7533 against `5.0.1`.

  This unblocks plugins whose open-ended `loopzero-sdk` peer resolves to 5.x. Until now `loopzero` was
  the package that **refused** that resolution — the ERESOLVE named the plugin, but the bound that
  could not be satisfied was this one.

  **What had to change, and why it was not a version bump.** SDK 5.x writes a transcript to
  `${sessionUuidFor(sessionId)}.jsonl` where 4.x wrote `${safeSessionId(sessionId)}.jsonl` — a
  SHA-256 over a namespace, so the filename stopped being the session id and the mapping does not
  invert. `listSessions` derived ids from filenames, so listing, protection, GC and deletion all
  returned UUIDs where callers passed ids. One defect, twenty-nine failing tests.

  The id is now read from the transcript **record**, which the SDK writes on both majors and which is
  authoritative where the name was only a convention. The filename stem remains the fallback, so a
  truncated transcript still appears in a listing rather than dropping out of GC's sight.

  `LiveTranscriptError` — 5.x's new name for `LiveSessionError` — deliberately does not cross the
  `loopzero-agents` layer: it does not exist on the 4.x half, and 5.x keeps the old name working and
  deprecated, so the name that crosses is the one both majors have.

### Patch Changes

- 5e3e770: **The release guard no longer reports a published package as unpublished**
  ([#652](https://github.com/getloopscale/loopzero/issues/652)).

  npm registers a version minutes after `publish` returns — measured 5m04s for
  `loopzero-sdk-cache@1.0.2` on 2026-09-04. `verify-release-published.mjs` read the registry with a
  30s budget, so on any release with several packages it exhausted the budget and printed
  `✗ <pkg>@<version> was NOT published` for packages that had published fine.

  Raising the budget is the wrong knob: one large enough to be correct makes the gate mostly sleep,
  and a six-minute gate is one people cancel.

  **The two failures are distinguishable on the write path, not the read path.** `#366` — the
  credential gone — is `E404 … PUT`, reported by the publish itself, immediately. Registration lag is
  a successful PUT whose GET has not caught up. So `pnpm release` now records what `changeset publish`
  said, and the guard reads it: a package the publish errored on fails the release naming that cause;
  a package the publish wrote and the registry has not shown yet is reported as pending, not as a
  failure; a package the publish never attempted is still the `#366` empty green and still fails.

  Absence of a log never becomes success — it is reported as unconfirmed.

- a2d5cd3: **The root release record now names every version that was cut, including releases nobody wrote
  prose for** ([#656](https://github.com/getloopscale/loopzero/issues/656)).

  `record-root-changelog.mjs` returned early whenever `## [Unreleased]` was empty, so a second
  `changeset version` run — one whose prose the previous cut had already drained — bumped packages
  and left the root record silent about them. `check-changelog-current.mjs` then failed, hours later,
  attached to whichever unrelated pull request happened to run CI next.

  The two scripts disagreed about what silence means: one treated an empty `[Unreleased]` as nothing
  to do, the other treats an unnamed release as a defect. The heading settles it — the gate matches
  on the heading naming the version and never on the body.

  **The rule that prose is moved and never invented is unchanged.** A heading is a fact about what
  was cut and when; a change description is a claim about what changed, and stays the human's to
  write. A release with no entry gets its heading plus a pointer to the per-package changelogs, not a
  generated `### Added`.

- Updated dependencies [e7a4d65]
- Updated dependencies [cfe7f4c]
  - loopzero-agents@13.0.0-next.1
  - loopzero-presenter@0.9.0-next.0

## 0.65.0-next.1

### Minor Changes

- 4709eec: **`escapeHtml` is exported, and says which context it is safe in** (#611).

  The framework had the function, kept it private inside the OpenAPI docs renderer, and an adopter
  building an HTML e-mail body wrote it again — same four characters, same order, same omission of
  `'`. Neither escaped the apostrophe, and neither had to: both call sites interpolate into text
  content, where four characters are enough. They were right by luck rather than by having been told,
  and the caveat is the part that does not survive being re-derived.

  `loopzero/server/security` now exports two functions with two names, so the decision is visible where
  the interpolation happens:

  ```ts
  import { escapeHtml, escapeHtmlAttribute } from 'loopzero/server/security'
  ;`<title>${escapeHtml(title)}</title>` // text content
  `<a href='${escapeHtmlAttribute(url)}'>` // quoted attribute — escapes ' and ` too
  ```

  Both run as a single character-class pass, which also removes the ordering hazard the chained
  `.replace()` idiom carries: run the ampersand last and `<` has already become `&lt;`, which the
  ampersand pass then turns into `&amp;lt;`. The docs renderer consumes them instead of carrying its
  own copy.

  Same shape as #574 (`@Public()`, `Authenticated()`): the framework owns the primitive, so it owns
  the caveat with it.

- 9b5da86: **A controller route can name a rate limit, and a guard can refuse with 429** (#612).

  `loopzero/server/rate-limit` exported a complete limiter and nothing a `@Controller` route could use,
  so every app wrote the adapter — the third instance of a pattern whose first two shipped as
  `@Public()` and `Authenticated()` (#574). The hand-written adapter could not be correct, for two
  reasons that were not the author's fault:

  - **A guard could not answer 429.** `canActivate` returns a boolean, so a refused caller received
    `403 Forbidden resource` and the `X-RateLimit-*` the limiter had just computed were discarded —
    a guard owns no response to attach them to. "You are not allowed" and "you are allowed, later"
    read identically, and a well-behaved client had nothing to back off on.
  - **The intuitive alternative was silently inert.** A `preHandler` plugin enforced nothing on
    controller routes (#607, fixed in the same line of work) while reading exactly like protection.

  **`loopzero/server/rate-limit` now exports `RateLimited`:**

  ```ts
  @Post('stt')
  @UseGuards(Authenticated(sessions), RateLimited({ max: 20, windowMs: 60_000 }))
  transcribe() { ... }
  ```

  A refused caller gets `429` with `Retry-After`, `X-RateLimit-Limit` and `X-RateLimit-Remaining`.
  `scope: 'shared'` pools several routes into one budget, which is what an app capping endpoints that
  bill a third party per call actually wants. The constructor **throws** on a configuration that
  cannot tell callers apart — `keyBy: 'ip'` with no `trustProxy` and no `identify` — because a Web
  `Request` has no socket address, and accepting it would put every visitor in one bucket: a limiter
  that refuses the whole internet after N requests while reading as protection until it does. It does
  not attach `X-RateLimit-*` to allowed responses, and says so in its docblock rather than shipping a
  header that appears under one dispatcher and vanishes under another.

  **`loopzero-http`:**

  - `HttpException` accepts and carries `headers`, and every dispatcher renders them through one
    `httpExceptionToResponse` instead of four hand-built `new Response(...)` calls. `429` without
    `Retry-After`, `401` without `WWW-Authenticate` and `405` without `Allow` are all half an answer.
  - The guard pipeline is one `runGuards` shared by `LoopZeroApp`, `createDecoratorHandler` and the
    LoopZero plugin, instead of four copies — the arrangement #576 already paid for once. A guard
    throwing an `HttpException` now reaches the client with its status and headers on all three, agent
    routes included, where the exception previously escaped the dispatcher entirely.
  - The published types say these exceptions are `Error`s again. `tsup` had been erasing the
    inheritance into an anonymous structural type, so an app writing `throw new UnauthorizedException()`
    tripped `@typescript-eslint/only-throw-error` against the framework's own exceptions — and the
    lint was right about what the `.d.ts` claimed.

- d2b5413: **A session secret that looks like a placeholder no longer boots in production** (#610).

  `assertProductionSecret` reached both session constructors already (#429's half of the fix) and
  still admitted every placeholder an adopter actually writes. Its whole vocabulary was
  `/CHANGE_ME|demo[-_]|placeholder/i`, so the 32-character floor was the only condition that ever
  fired — and a placeholder long enough to clear that floor is exactly what a developer produces when
  the error message asks for 32 characters. Measured against `loopzero@0.64.0` with
  `NODE_ENV=production`, all five of these started a server:

  ```
  ACCEPTED  "dev-only-session-secret-32-chars-min-xxxx"   ← a real app's fallback
  ACCEPTED  "changemexxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"    ← the pattern wants CHANGE_ME, not changeme
  ACCEPTED  "devxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  ACCEPTED  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"    ← forty identical characters
  ACCEPTED  "test-secret00000000000000000000000000000"
  ```

  An app that falls back to a literal when its env var is unset then signs production cookies with a
  value published in its own source. Reading the repository is the whole attack: forge the cookie,
  and the server accepts any identity. The adopter that surfaced this had two such fallbacks, the
  second written because the first one was a pattern.

  The rules now live in `loopzero/server/auth`'s new `inspectSecret`, exported so the same question can
  be asked of a webhook secret or a signing key: a vocabulary of words that appear in strings people
  type and not in generated output, a floor on distinct characters that refuses `aaaa…`, and a
  repeated-block check. The distinct-character floor is 8 rather than 12 on purpose — a real
  `openssl rand -hex 32` carries about 14 with a tail below 12, and a guard that refuses correct input
  is a guard somebody disables.

  **Two behaviour changes to know about:**

  - A production boot with a weak secret now throws where it previously proceeded. That is the point
    of the change, and the message names which rule fired.
  - The error no longer echoes the first 16 characters of the secret. An error message reaches stdout,
    the crash reporter, and everything that aggregates them; the index and the reason identify which
    secret is wrong without publishing half of it.

### Patch Changes

- 777258c: **`loopzero-studio` is no longer declared as an optional peer dependency.**

  Nothing changes at runtime. `/_studio` still mounts when Studio is installed, still no-ops when it
  is not, and still warns when an installed copy does not export `loopzeroStudio()`.

  What changes is that this package no longer pins a compatible range for a package it does not
  install. The declaration bought one thing — `npm install` refusing an incompatible pair up front —
  and charged the release train for it:

  > `loopzero-agents@13.0.0-next.0` could not publish. npm resolved this optional peer to the
  > published `loopzero-studio@0.3.0`, whose own peer read `loopzero-agents ">=11.0.0 <13"`, and the
  > install failed `ERESOLVE`.

  The 13 was not even a break. Changesets promotes a peer-dependent to major when a peer takes a minor
  bump, and that changelog carries Minor and Patch sections only. So a dev-only route, in a package
  this repository never installs, held four packages' release hostage to a second repository's release
  cycle.

  The runtime already covers what the declaration promised (`integrate-studio.ts`):

  - **absent** → no `/_studio`, silently, which is the normal case for an app that never asked for it
  - **installed but skewed** → `console.warn` naming the package and telling the reader to check the
    installed version

  That is the same information the peer range carried, delivered at the moment it matters, to the
  person who actually installed Studio.

  **Genuinely lost:** `npm install` no longer refuses an incompatible pair before anything runs.
  Anyone pinning both should read that warning as the contract. The docblock in
  `integrate-studio.ts` records this so the declaration is not re-added without the trade being
  re-made.

- Updated dependencies [fe8a0c6]
- Updated dependencies [9b5da86]
  - loopzero-agents@13.0.0-next.0
  - loopzero-http@2.1.0-next.0

## 0.65.0-next.0

### Minor Changes

- 8333525: **A `@Controller` route runs the plugin lifecycle** (#607).

  `dispatchControllerRequest` had no parameter for a plugin runner, so neither of its two callers
  could pass one. A controller route therefore ran no hook at all under `loopzero start` — not
  `onRequest`, not `preHandler`, not `onResponse`, not `onError` — and under `loopzero dev` only the
  `onRequest` the middleware happened to fire before matching, which reached controllers by accident
  rather than by design.

  Measured against a real adopter: its identity plugin had never run, so `ctx.subject` was never
  populated, while the boot log reported the plugin registered. Nobody noticed because the app's
  guards read the session from the `Request` directly. An app using `.policy(({ subject }) => …)` on
  a controller route would have been refusing every caller instead. The same app then added rate
  limiting to three routes that bill a third party per call, wrote it as a `preHandler`, and it
  enforced nothing while reading exactly like protection.

  **`onRequest` fires once per request in `loopzero dev`, not twice** (#609).

  The dev middleware called `runOnRequest` before matching a route, and `executeRoute` called it
  again for the route it matched. Nothing deduped them, so every matched file route fired `onRequest`
  twice in dev and once under `loopzero start`. Anything a hook counted, billed, audited or traced was
  doubled on the surface nobody instruments and correct on the one that ships.

  The pre-match call still exists, and still does the job it was added for — letting a plugin serve a
  path no route owns, such as `loopzero-plugin-openapi` on `/api/docs`. It has moved to the end of
  that arm, so it runs only when neither a file route nor a controller owns the request.

  Both defects had one cause: the dev middleware had a second, uncoordinated entry into the
  lifecycle, and the controller path had none. Fixing either alone makes the other worse, which is
  why they ship together.

  **What this changes for an existing app.** A `preHandler` that short-circuits now applies to
  controller routes, where it previously did not. If a hook was written expecting to govern only file
  routes, it now governs both — which is the contract as documented, and may refuse traffic the app
  was serving. A hook whose side effect was tuned around the doubled dev count will now see half as
  many in dev, matching what production always reported.

  Hooks still cannot reach a controller handler's arguments: a controller method receives its inputs
  through parameter decorators, so a decoration written onto the plugin `ctx` has no seam to arrive
  through. Only file routes read `ctx`. That limit is unchanged by this fix and is not what either
  issue reported.

## 0.64.0

### Minor Changes

- 0d8bfee: **An undeclared route is refused instead of served, in every dispatcher** (#576).

  A controller or agent route that declares neither a guard nor an explicit "open on purpose" now
  answers 403. `undeclaredRoutes` defaulted to `'warn'` in `loopzero-http@1.2.0`, which served the
  request and logged a line promising this change; a safe default an app has to switch on protects
  only the apps that were already reading their logs.

  The check also reached one dispatcher out of three. `loopzero-http` ships `LoopZeroApp`,
  `createDecoratorHandler` and `httpDecoratorsPlugin` over the same route metadata, and the framework's
  own controller dispatch — `loopzero dev`, `loopzero start` — reuses `createDecoratorHandler`, which
  looked at the question nowhere. The decision is computed once now, on the metadata walk
  (`WalkResult.access`), so a fourth dispatcher cannot ship without it.

  `@UseGuards()` with no arguments no longer counts as a declaration, at dispatch or at build. It
  named nobody who decides while reading as guarded, and the two gates disagreed about it: the build
  passed and the request was served unguarded.

  Migration: `@Public()` for a route anyone may call, `@UseGuards(...)` for one someone decides,
  `access: 'public'` / `guards: [...]` on an agent entry. `undeclaredRoutes: 'warn'` restores the
  previous behaviour per app while you migrate. Full guide in `MIGRATION.md`.

  **`Authenticated(sessions)` — the guard every app was writing by hand** (#574).

  `loopzero/server/auth` now exports the controller equivalent of
  `.policy(({ subject }) => subject !== null)`. Measured in the first real adopter: 8 controllers, 6
  copies of a 22-line `AuthGuard`, and the first version of that class read the subject off the guard's
  `ExecutionContext` — which carries no subject — so it denied everyone and passed the only test aimed
  at it, because that test asserted an unauthenticated request is refused.

### Patch Changes

- Updated dependencies [0d8bfee]
  - loopzero-http@2.0.0

## 0.63.1

### Patch Changes

- bcfbf8e: Deploy adapters emit the project's configured `serverDir` instead of the literal `server`.

  `bun`, `cloudflare`, `vercel` and `aws-lambda` each generated an entrypoint containing
  `resolve(cwd, 'server')` while receiving the full config as an argument — the value was in hand and
  unused. Any project that set `serverDir` (the entire point of the option) got a bundle resolving a
  directory that is not there, and only found out after deploy: the build succeeds, the artifact is
  written, and routes 404 in production with nothing in the log naming the cause.

  The directory is now emitted through one shared helper that quotes it with `JSON.stringify`, so a
  path containing a space, a quote or a backslash cannot turn a generated file into a syntax error in
  someone else's build. Projects that never set the option are unaffected — the fallback is still
  `server`.

- 22045b0: `stripe.ts` no longer ends in a dead constant justified by a comment that was not true of it.

  `const __stripeInternalEnc = enc` was described as a re-export that kept `enc` from being an orphan
  and pre-warmed a decoder. It was not exported, `enc` already had a consumer one function above, and
  assigning a binding to another name runs no code. Nothing read it, in source or in the built
  output. The cost was never the byte: a false rationale is more expensive to remove than none, which
  is how it survived several passes over the file.

- 5c2781b: Webhook validators refuse an unusable credential instead of throwing, misreporting, or — in one
  case — accepting.

  `line({ channelSecret: '' })` raised `DataError: Zero-length key is not supported` from inside
  WebCrypto's `importKey`, which is what one unset environment variable produces at the natural call
  site `process.env.LINE_CHANNEL_SECRET ?? ''`. The throw escapes `handleChannelWebhook` as a 500,
  past the 401 branch written to say why a delivery was refused, and the operator gets a crypto error
  naming neither the variable nor the platform.

  Applying the same lens to every validator in the directory found two further shapes. An empty
  rotation list (`{ channelSecret: [] }`) answered `signature mismatch` after comparing against
  nothing, which sends the reader to look at the sender's signature rather than at their own
  configuration. And `whatsappSubscribe({ verifyToken: '' })` **accepted** a caller presenting an
  empty `hub.verify_token`, completing the subscribe handshake for anybody who asked — the verify
  token is the only credential on that request, so that one was an authentication bypass rather than
  a diagnostic problem.

  All eight validators now refuse a configuration that cannot verify anything, through one shared
  decision, with a reason that names the option the operator has to set. A half-configured rotation
  (`['current', '']`) refuses rather than quietly verifying with the secret that is set — otherwise
  the mistake surfaces on the day the remaining secret is retired, in production, against all
  traffic.

## 0.63.0

### Minor Changes

- 0f788df: `line({ channelSecret })` — LINE webhooks are servable through `handleChannelWebhook`.

  `server/webhook` shipped validators for six platforms and LINE was not one of them, while
  `loopzero-gateway-line` already published the primitive. Neither package was wrong on its own —
  nothing joined them, so every app that wanted LINE wrote the bridge itself. Measured in a real
  consumer: 19 non-comment lines, reimplementing two details that are easy to get wrong and expensive
  to debug.

  **The body is signed as bytes.** A parsed-and-restringified body hashes differently and rejects
  every correct delivery. `handleChannelWebhook` hands a validator a `clone()` precisely so the raw
  bytes survive, but an app writing its own has to know that unprompted (same defect as #534, #556).

  **It is base64, not hex.** A reader who copies the GitHub or WhatsApp validator — same algorithm,
  same body, same secret — produces a hex digest and gets a 401 indistinguishable from a wrong channel
  secret.

  `channelSecret` accepts an array, so a rotation is an overlap rather than an outage.

  This adds a named helper, not a gate: `validators` is `Record<string, VerifyFn>` and always accepted
  a hand-written one — unlike the closed provider registry of #579/#585, which refused what it did not
  name. Teams, SMS, Matrix and Mattermost are in the same position and are not addressed here; LINE is
  the one measured against a working consumer.

  Internally, the HMAC-SHA256-over-raw-body core now has one implementation shared by all three
  schemes (`hub-signature-256` moved onto it), so the constant-time compare and the no-early-return
  secret loop live in one place rather than three.

## 0.62.1

### Patch Changes

- 2b9e912: A provider whose catalog says it needs no credential no longer demands one.

  #579 opened the SDK's 45 builtins to a model id, and derived the credential env var from
  `profile.envVars[0]` whenever that array was non-empty — treating _"an env var is named"_ as _"a key
  is required"_. Those are different claims, and `authType` answers the second. The SDK declares both
  on the same profile:

  ```
  { name: 'lmstudio', envVars: ['LMSTUDIO_API_KEY'], authType: 'none' }
  ```

  so a local model server was refused for want of a variable with nothing behind it — and setting it
  to any string satisfied the gate, because there is nothing to authenticate against (#585). Three of
  the 45 builtins are in that class: `ollama`, `lmstudio`, `llamacpp`. `ollama` escaped only because
  this project's own registry entry wins before the plugin path is reached, which is why #407's
  keyless handling did not cover the other two — it was written for a registry of four.

  `envVars[0]` remains the credential whenever the profile actually authenticates by one, and a
  profile carrying no `authType` keeps the previous rule and requires the named variable: reading an
  absent field as "keyless" would be the permissive reading of a silence.

## 0.62.0

### Minor Changes

- 0c1132b: Two issues I had closed as "not fixable from this side". Both were fixable; I had stopped measuring
  too early.

  **An SDK builtin provider is now reachable (#579).** An app calling `.plugins(Provider.builtins())`
  and then `.model('openai-chatgpt/gpt-5.4')` got a 500: _"declares provider `openai-chatgpt`, which
  is not registered"_. The refusal itself is right — #503 made an unregistered prefix a refusal so a
  turn could not silently succeed against a provider nobody named — but it consulted only this
  project's four-entry literal, and `registerProvider` is called nowhere in the product. The SDK ships
  44 builtins and a `Provider.forModel(modelId)` whose own docblock names the loopzero agent server as
  the runtime that "does NOT share this registry". The seam was declared on one side and consumed on
  neither. The resolver now asks the SDK **after** its own registry misses, so a declared entry keeps
  its own env key, priority and `baseUrl`. A profile naming no env var (Codex authenticates by OAuth,
  refreshed per request inside the profile's own transform) resolves keyless, the same class the
  `ollama` entry has occupied since #407. A prefix neither source knows is still refused.

  **Durable memory no longer lands wherever the process was started (#557, partial).** At the declared
  floor (`loopzero-sdk@^4.52.1`) the memory root is `resolve(memoryDir(opts.cwd))`, and `mount-agent`
  passed a `cwd` only when the agent opted into file-based config — while `resolveDiscoveryCwd`'s own
  docblock records that `process.cwd()` "is not guaranteed to be the app root". An agent with memory
  enabled now names the resolved app root, so the location stops depending on where the operator
  happened to `cd`. This does **not** relocate memory on SDK >= 4.61, where the root is derived from
  `local.baseDir` — one field governing both the transcript and the memory, tracked as
  `getloopscale/loopzero-sdk#463`.

## 0.61.0

### Minor Changes

- 6cee319: Two authoring surfaces stop making consumers write framework internals by hand.

  **`@Public()`** (`loopzero-http`) — since #514 every controller route must declare an access
  decision, so this sits on the critical path of every route an adopter writes. The route builder says
  `.policy('public')`; a controller had to say `@SetMetadata('loopzero:public', true)`, copying the
  framework's metadata key into app source from a build-time module no entry point reaches. Measured in
  the first real adopter: 8 controllers, 6 copies of that string. `PUBLIC_ROUTE_METADATA` is exported
  with it, so one importable definition replaces a key that could not be changed without a coordinated
  edit in every app. `SetMetadata` stays for anything custom, and this does not make controllers a
  second policy engine — `.policy()` remains the richer surface.

  **Plugin authoring types** (`loopzero/server/define`) — `LoopZeroPlugin`, `PluginContext`,
  `PluginErrorContext` and the four hook signatures existed and were unexported, so an app writing a
  plugin could not name the shape of its own subject and declared structural copies instead. Those
  compile, and go on compiling after the framework's shape changes, until something fails at runtime.

  **`subjectFromContext` fails loudly** — given a controller guard's `ExecutionContext` it used to
  answer `null`, which is indistinguishable from "anonymous caller", so a guard written on it denied
  everyone and passed the only test aimed at it. It now throws and names the alternative. An anonymous
  run-context still answers `null`, and a context carrying both a subject and `getRequest` still
  resolves — the absence is the trigger, not the shape.

### Patch Changes

- f55cd1b: A route that declared no access decision is now distinguishable from one declared open, and can be
  refused.

  `guards: []` meant two things at once (#576) — _"open on purpose"_ and _"nobody said"_ — and the
  dispatcher, unable to tell them apart, took the permissive reading. For controllers that was safe
  only while a separate build gate (#514) refused undeclared controller routes, which makes least
  privilege a property of the **pipeline** rather than of the system; `loopzero-http` is published on
  its own, so reaching the dispatcher without that build is an ordinary way to use it. Agent routes
  had neither gate: they are auto-wired, dispatched before everything else, and a capability-authored
  agent has no class to hang `@UseGuards` on, so `guards` was `undefined` → `?? []` → served.

  - `AgentAppEntry.access?: 'public' | 'guarded'` makes the decision explicit. A non-empty `guards`
    still counts as a declaration, so nothing that already guards its routes has to re-declare it.
  - Every undeclared route warns **once at mount**, naming the route and the remedy for its own
    surface (`access: 'public'` for an agent entry, `@Public()` for a controller).
  - `LoopZeroAppOptions.undeclaredRoutes: 'warn' | 'deny'` — `'deny'` answers 403 instead.

  **The default is `'warn'`, and that is deliberate.** Flipping it here would break every app whose
  agent endpoints are open today — precisely the population this issue is about — inside a non-major
  release. It becomes `'deny'` in the next major; `'deny'` is available now for anyone who wants the
  property before then.

  `emit-controllers` now imports `PUBLIC_ROUTE_METADATA` from `loopzero-http` instead of redeclaring
  it, and its refusal message teaches `@Public()` rather than the raw `@SetMetadata` string.

- Updated dependencies [98b4f83]
- Updated dependencies [6cee319]
- Updated dependencies [f55cd1b]
  - loopzero-http@1.2.0

## 0.60.0

### Minor Changes

- 55e3270: `loopzero.config.ts` can now allow the hostnames the dev server answers for: `allowedHosts`.

  A loopzero app in dev refused every request whose `Host` was not loopback, and nothing in the config
  could allow another one — which made it impossible to put the dev server behind a tunnel or a
  reverse proxy. That is the only practical way to develop against a webhook platform, since the
  platform has to reach the machine, and this framework ships signature validators for five of them.

  Vite's own error message names the fix and the fix was unreachable: a scaffolded app has no
  `vite.config.ts` — `loopzero dev` owns the Vite server. `host()` never answered it either, being the
  bind ADDRESS: the request is refused by hostname, after the connection is accepted.

      export default config().allowedHosts(['.trycloudflare.com']).build()

  Vite's matching rules apply rather than globs — a leading dot covers the domain and its subdomains,
  anything else compares literally. `true` disables the check, for a tunnel that mints a fresh
  hostname per run; it also removes the DNS-rebinding protection the check provides, so prefer the
  list whenever the hostname is knowable. Dev-server only: `loopzero start` has no such check.

- 97166a4: WhatsApp can be served through `handleChannelWebhook`.

  The channel seam could not serve the one platform `loopzero-gateway-whatsapp` exists for, for two
  independent reasons. `loopzero/server/webhook` exported `stripe`, `github`, `slack`, `telegram` and
  `discord`, so a `validators` map with no `whatsapp` entry made the path answer 404 by construction.
  And Meta verifies an endpoint before it delivers anything — a `GET` carrying `hub.mode=subscribe`,
  `hub.verify_token` and `hub.challenge`, with the challenge echoed back as `text/plain` — which was
  not modelled, so an app had to add a route of its own regardless.

  Both halves close:

  - `whatsapp({ appSecret })` verifies `X-Hub-Signature-256` — HMAC-SHA256 over the RAW body, which is
    the sharp edge a hand-rolled version gets wrong: hashing a parsed-and-restringified body compares
    different bytes and rejects correct requests.
  - `whatsappSubscribe({ verifyToken })` answers the handshake, through a new per-platform `subscribe`
    map on `ChannelWebhookConfig`. Per-platform rather than a bare `verifyToken`, because the query
    shape is Meta's — shared with Instagram and Messenger, not universal. A `GET` on a platform that
    declared no responder answers 405, not 404: the platform is configured, it just does not do
    handshakes.

  The signature scheme is the one GitHub already used — same header, same construction — so `github`
  and `whatsapp` now share one implementation instead of two copies of a constant-time comparison,
  a hex decoder and a rotation loop.

  Nothing about the POST path changed, and its tests assert so.

### Patch Changes

- ae182f1: The default CSP now declares `media-src 'self' data: blob:`.

  It was absent, so `<audio>` and `<video>` fell back to `default-src 'self'` and a `blob:` URL was
  blocked. Not hypothetical: `loopzero-plugin-voice` returns `audio/mpeg` from `/api/voice/tts`, and
  the obvious way to play it — `URL.createObjectURL(new Blob([bytes]))` — was refused by the browser:

      Loading media from 'blob:…' violates "default-src 'self'". Note that 'media-src' was not
      explicitly set, so 'default-src' is used as a fallback.

  `img-src` already listed `blob:` for canvas exports. Someone thought about images generated in
  memory and not about audio; the same reasoning covers both.

- db29ca0: An OpenRouter-only setup runs the scaffold out of the box.

  A fresh app given only the key `.env.example` asks for answered 500 on its first message. The
  generated agent declared `openai/gpt-4o-mini`; the first segment of a model id selects the provider,
  so that id needs `OPENAI_API_KEY` — the one key the user was never told to get. The scaffold's own
  docblock promised the opposite, that the prefix let OpenRouter route the model upstream.

  Measured against `loopzero-sdk`'s provider catalog, it does not: `openai/gpt-4o-mini` resolves to
  `api.openai.com`, and only `openrouter/openai/gpt-4o-mini` resolves to `openrouter.ai`. The gateway
  has to be named in the id.

  So the scaffold declares `openrouter/openai/gpt-4o-mini`, matching the key it asks for, and its docs
  say what the prefix actually does. A test in `create-loopzero` now pins the invariant: the key
  `.env.example` leaves uncommented must be the key the declared models need.

  The resolver still refuses rather than substituting a credential it happens to find — every caller
  takes its `apiKey` and discards its `baseUrl`, so a substituted key reaches whatever endpoint the
  model id names, which is the unattributable `401` of #326. What changed is that the refusal is now
  actionable: when a credentialed gateway could serve the model, the message names the exact
  gateway-prefixed id instead of only the variable that is missing.

## 0.59.0

### Minor Changes

- 8917e03: Accept `react-router` 8: the peer range widens from `^7.0.0` to `^7.0.0 || ^8.0.0`.

  The pin was aged, not a constraint. Every symbol loopzero imports — `Link`, `Outlet`,
  `ScrollRestoration`, `createBrowserRouter`, `RouterProvider`, `matchRoutes`, `createStaticHandler`,
  `createStaticRouter`, `StaticRouterProvider`, `useLocation` — exists in 8.3.0, and the full suite
  passes against it with the same numbers as against 7: 7242 passed, 18 skipped, zero failures.

  Found from the consumer side: an app on `loopzero@0.58.1` could not take `react-router@8` because
  `pnpm install --strict-peer-dependencies` refused with `ERR_PNPM_PEER_DEP_ISSUES`. A peer that
  excludes a working major is a constraint the framework imposes on every consumer without having
  verified it.

  Both majors in the range are exercised rather than merely claimed: the root devDependency moves to
  `^8.0.0` so everyday CI runs the new one, and `dep-check`'s floor job already runs the suite at the
  bottom of every declared range on the release PR, which covers 7.

  Minor rather than patch: the range a consumer may satisfy is larger than before. Nothing that worked
  on 7 stops working.

### Patch Changes

- 000823c: `DefineAgentToolSpec` no longer documents its schema as Zod 3.

  The `@public` doc block ships in the published `.d.ts`, and it said `inputSchema` is "a Zod 3
  schema" — while this package declares `peerDependencies: { zod: ^4.0.0 }` and `isZodObject` reads
  both majors' internals deliberately (`def.type === 'object'` and `_def.typeName === 'ZodObject'`).
  A consumer opening the type in an editor was told the wrong major, by the package that requires the
  other one.

  Naming a major in prose is what dated it. The doc now describes the shape, which is the same in
  both.

  Comment only; no behaviour change.

## 0.58.1

### Patch Changes

- 24c1cc6: The public-exposure gate no longer reads an empty route table as "nothing is exposed".

  An app that serves entirely through controllers writes `routes: []` into its manifest — the scan
  behind that array reads `<serverDir>/routes` only, and controllers ship as a separate
  `controllers.json` by design. `cannotAnswer` was written for a different absence (a manifest built
  before `publicMethods` existed) and detects it by asking whether any route declares a mutating
  method. On an empty table both questions answer false, so the gate returned `allowed` and bound a
  public interface without a word, while a controller declaring `@SetMetadata('loopzero:public', true)`
  on a POST was reachable on it.

  `start` already resolves `dist/controllers.json` to decide whether to serve controllers at all, so
  the gate now receives that fact rather than inferring it. An app with no routes and no controllers
  is still `allowed` — warning about an app that serves nothing is the noise that gets a gate switched
  off. An unstated `hasControllers` is read as unknown rather than as false: absence is not safety,
  including in the field that reports the absence.

  `LoopZeroManifest.routes` now documents what it counts, so the next reader does not have to measure it.

## 0.58.0

### Minor Changes

- 3e142ae: A controller can declare that it authenticates by other means, with `@SetMetadata('loopzero:csrf-exempt', true)`.

  The case this exists for is a webhook. Stripe, GitHub and every other sender authenticate with an HMAC over the request body and will never send `X-LoopZero-Action`, so a webhook endpoint answered 403 to every real delivery and the only escape was `csrf: 'warn'` for the whole application.

  It is deliberately separate from `loopzero:public`, which answers a different question — whether an unauthenticated caller may reach the route, not whether the route authenticates some other way. A route can want one without the other.

  Declared on the controller, and absence still means the gate applies.

### Patch Changes

- 420ee70: A controller can read the raw request body again.

  `resolveBody` consumed the request to populate `@Body`, unconditionally for POST, PUT and PATCH, and swallowed the failure when the payload was not JSON. The read still happened, so a handler taking `@Req()` received a request with `bodyUsed: true` and every later read threw `Body is unusable`.

  That made `multipart/form-data` uploads and any signature-covered payload unreachable from a controller: the content-type and boundary arrived intact and the body was gone, while `@Body()` resolved to `undefined` because the JSON parse that drained it had failed.

  It now reads a `clone()`. The JSON path is unchanged.

- Updated dependencies [420ee70]
  - loopzero-http@1.1.2

## 0.57.1

### Patch Changes

- 9dc2e63: Internal test fix, no runtime change: `test_ROOT_resolves_to_this_repository` asserted the name of the directory holding the checkout rather than the identity of the repository inside it.

## 0.57.0

### Minor Changes

- fa13c8b: A `@Controller` route that declares no access decision now fails `loopzero build`, matching what a file route with no `.policy` already did. Declare one with `@UseGuards(...)` — on the method or the controller — or state that a route is open on purpose with `@SetMetadata('loopzero:public', true)`. Before this, converting a protected file route to a controller and forgetting the guard produced a route that served unauthenticated requests, silently.
- 6dc3d2c: A `@Controller` can now import the app's own code. Before this it worked under `loopzero dev` and failed `loopzero build` with `Cannot find module '.loopzero/…'` — the compiled controller resolved its relative imports from `dist`, where the app does not exist. Only package imports survived, which is why every existing test passed. Relative specifiers are now rewritten to the source files the app already runs from.
- f215047: A `@Controller` whose path the runtime cannot route to now fails `loopzero build` instead of answering 404 forever. Controller routes are served from a fall-through that only runs for URLs under `/api/`, so `@Controller('probe')` compiled, emitted, and never responded. The build now names the controller, the path it declared, and the path to write instead.

### Patch Changes

- 818f706: A server field error from a hand-written action reaches the form again.

  An action returning `{ code, message, fields }` had its `fields` map discarded on the way to the client, so a form library received a generic error with nothing to place — and correctly refused to guess, re-throwing. The result was an uncaught rejection and a user shown nothing at all.

  The map is now recognised whether or not the action set the internal wire marker, which only the framework's own serializer writes. A shape carrying no field map — a network failure, say — still answers `INTERNAL_SERVER_ERROR` as before.

- 818f706: A controller answering with binary now delivers the bytes it produced.

  Audio, images, PDFs, gzip — anything a controller returned was decoded as UTF-8 on its way out, so every byte `>= 0x80` became the replacement character. A 55 296-byte MP3 arrived as 76 790 bytes that no player would open, under a `200` and a correct `content-type`; the damage was invisible until someone opened the file. File routes were never affected, so this was a silent divergence between two paths meant to be at parity.

  Controllers still BUFFER the body — a streamed response is collected before the first byte goes out, unchanged from before. Progressive delivery on that path is tracked separately.

- 460ff4f: Widen the optional `loopzero-studio` peer from `^0.2.0` to `>=0.2.0 <1`.

  `loopzero-studio@0.3.0` shipped, and a caret on a `0.x` version pins the minor — so `^0.2.0` excluded it. Installing `loopzero` alongside the current studio produced an ERESOLVE:

  ```
  While resolving: loopzero@0.56.0
  Found: loopzero-studio@0.3.0
  Conflicting peer dependency: loopzero-studio@0.2.0
  ```

  Nothing about `0.3.0` justified the ceiling: it exports the same single `./plugin` subpath as `0.2.0`, its release changed only its own `loopzero-agents` peer range, and `loopzero` reaches it through a runtime `import()` rather than a compiled dependency. The range described a boundary that was never measured.

- Updated dependencies [0f88b0e]
  - loopzero-agents@12.1.0

## 0.56.0

### Minor Changes

- 695e042: `loopzero build --target bun` now enforces a declared `rateLimit` instead of refusing the build. The limit is keyed on the caller's address as Bun reports it, so each visitor gets their own bucket. The other five Web-standards targets still refuse by name: they run per-invocation, where an in-process counter does not survive between requests, and a limiter that forgets is a limit that does not limit. A `keyBy` function, `keyBy: 'session' | 'user'`, and per-route limits are refused by name on `bun` too, rather than silently dropped.
- d499d12: Usage survives a restart. `SqliteUsageStorage` is the first durable `UsageStorageAdapter` in the framework.

  The interface existed so a deployment could answer "what did this tenant cost last month", and every implementation in the organisation was in-memory — so no question spanning a process lifetime could be answered at all. For anything that bills, meters or caps per tenant, that is the whole reason to record usage (#459).

  ```ts
  import { SqliteUsageStorage } from 'loopzero/server/cost/sqlite'

  const usage = new SqliteUsageStorage('./.data/usage.db')
  ```

  Its **own subpath**, not the `loopzero/server/cost` barrel. That barrel is Web-Standards — it has to import cleanly on Cloudflare Workers and Deno Deploy, where `node:sqlite` does not exist — so putting this behind it would have made the whole cost subtree unimportable on five of the seven deploy targets. The import path also states the cost at the call site: a deployment writing `loopzero/server/cost/sqlite` has said it runs on Node.

  Same two-method contract, same inclusive period boundaries as `InMemoryUsageStorage` — an adapter swap must not change an invoice, so that rule is asserted rather than assumed. Both record kinds are stored; `getUsage` sums only LLM rows, because a tool call has no token or cost dimension and counting it as a run would inflate the total.

  Built on `node:sqlite` rather than a dependency: no install time, no native build step, and adding a native driver to a framework whose install weight is itself an open issue (#460) would have traded one problem for another. A deployment that wants Postgres implements the same interface — this is the durable default, not the only shape.

  `dispose()` closes the handle, unlike the in-memory adapter's noop, so a graceful shutdown does not leave the WAL unmerged.

  **It needs a Node newer than this package's floor.** `engines.node` is `>=22.12` and `node:sqlite` is not a built-in module there — it arrived unflagged later in 22.x. The module is loaded lazily, so importing the subpath is safe everywhere and constructing the adapter on a runtime without it fails with a message that names the reason and points at the interface. A deployment on 22.12 uses a different adapter; that is what opt-in behind its own subpath is for.

- e511d83: A model whose declared provider prefix is not registered is now refused, instead of being routed to whichever provider happens to hold a key.

  `resolveProvider` already carried the right error — _"declares provider X, which is not registered"_ — and it was unreachable for anyone with a key. `providerOf` returns `undefined` for an unregistered prefix, which is indistinguishable from a bare model id, so the env-priority walk claimed the turn before the check below it ever ran.

  The visible symptom was a confusing error. The real cost appears when the substitute's key is **valid**: the turn succeeds against a provider nobody named — a different endpoint, a different account billed, and the prompt delivered to a vendor the operator had explicitly routed away from. The only trace was a `console.warn` reading `(by env priority)`, which fires at most once per process, so on a long-running server it may already have been printed for an unrelated turn.

  **This inverts a case loopzero#326 listed as intended.** That commit recorded `acme/whatever → previous priority order` among its outcomes, but gave no reason for it, and argued the opposite principle two paragraphs on: _"refusing to substitute is the load-bearing part … falling through to another provider's key is precisely what made that 401 unattributable."_ An unregistered prefix is a choice, not a silence, so #326's own reasoning applies to it.

  **To upgrade:** a model id like `acme/whatever` that previously resolved by env priority now throws, naming the prefix and the registered providers. Either register it — `registerProvider({ name: 'acme', … })` — or drop the prefix, since a bare id (`gpt-4o-mini`, `qwen2.5:3b`) still falls back to priority exactly as before. A registered prefix still wins over priority, also unchanged.

### Patch Changes

- d8d3f41: A keyless provider can now actually serve a turn. Registering one (or using the builtin `ollama`) resolved correctly but the agent still refused to build with `missing_api_key`: the resolver reported an empty key, and the SDK treats an empty key as an absent one. Local models are reachable without any cloud credential.
- Updated dependencies [ed68f9f]
- Updated dependencies [bf623e4]
- Updated dependencies [8691f5c]
  - loopzero-agents@12.0.0

## 0.55.0

### Minor Changes

- 1d1407c: `loopzero build` refuses a target that cannot enforce a rate limit the config declares.

  A rate limit is applied by the `node` target and by none of the six Web-standards targets. Until now the build printed a warning among others and carried on, so a `loopzero.config.ts` that reads as protective produced a deploy with no limit and nothing at runtime to report the absence. The first sign is the abuse it was meant to stop.

  `#321` and `#322` are the same lesson, twice, both closed: **a rate limit that silently does not apply is worse than one that is absent, because the operator stops looking.** So this combination is now refused by name, before the build writes anything — the answer this framework already gives an undeclared route policy (`MissingRoutePolicyError`) and an unauthenticated write on a public bind (0.54.0).

  **To upgrade.** If your build now fails, the deploy it used to produce was unprotected. Two ways forward, and the message names both: build for `node` and run `loopzero start`, which applies the limit; or remove `rateLimit` so the file states what actually runs.

  **There is no flag to keep the key and skip the check.** A config that stays while doing nothing is the state this refusal exists to end.

  Deliberately narrow: only `rateLimit`. A dropped `cors` or `serialization` degrades where someone can see it and the existing warning is proportionate — escalating every concern would turn a useful warning into a wall people learn to skip.

  This does **not** wire the limiter into those targets. That needs per-runtime address resolution, and doing it naively gives five of six a single shared bucket keyed on `0.0.0.0` — every visitor counted as one caller, a self-inflicted denial of service shipped under a config the operator trusts. Refusing is the honest half that can ship today; the wiring stays open in #461.

## 0.54.1

### Patch Changes

- 59d1d2e: The generated client types a request with what the caller SENDS, not with what the handler receives.

  `InferQuery` and `InferBody` used `z.infer`, which is `z.output` — the value produced after parsing,
  with defaults filled in and transforms applied. A client sends the value before any of that, so
  typing the request with the output inverted the two and punished exactly the schemas that were
  written correctly (getloopscale/loopzero#490):

  - **A `.default()` field became required at the call site.** `query: {}` failed to compile against a
    schema whose every field was optional or defaulted, which is the opposite of what declaring a
    default means.
  - **A `.transform()` field asked for the post-transform type.** A querystring flag declared as
    `z.enum(['true','false','1','0']).default('false').transform(v => v === 'true')` — the shape a
    boolean flag needs, since `z.coerce.boolean()` reads `'false'` as `true` — required a `boolean`
    from the caller for a value that has to reach the server as a string. The type described something
    that never travels.

  Both now use `z.input`. The handler side keeps `z.output`, which is correct there.

  For a schema with no `.default()` and no `.transform()` the two types are identical, so most call
  sites are unaffected — which is also why this stayed invisible until a schema used them.

  **This can surface a real mismatch on upgrade.** A call passing the post-transform value
  (`clustered: false`) now fails to compile and wants the wire value (`clustered: 'false'`) — or
  nothing at all, letting the default apply. The request was already being serialised to the same
  string, so the runtime behaviour was correct; the type was not saying so.

## 0.54.0

### Minor Changes

- dba5d30: `loopzero start` refuses to bind a public interface while write routes are unauthenticated, `HOST` reaches the listener, and identity from a plugin hook survives to the route policy.

  Three changes that only make sense together, and one of them can stop a deploy — read the migration note.

  **A route table nobody protected could still bind every interface.** ADR 0001 made every route declare who may call it and stopped absence from meaning open. That is half a guarantee: `'public'` is a declaration too, so a table where every entry says it passes the build gate perfectly and protects nothing. The policy value never left the module, so nothing downstream could tell "declared and guarded" from "declared and open". The scanner now records which methods declare the literal `'public'`, and `loopzero start` refuses a non-loopback bind while any POST / PUT / PATCH / DELETE is one of them, naming each offending route.

  Public GET / HEAD / OPTIONS are deliberately untouched. Read endpoints are ordinary — health checks, catalogues, landing APIs — and a gate that fired on them would be switched off within a day. So this does **not** protect a public GET that leaks data; that is authorization work the policy function must do.

  **`HOST` was inert, so the container fix it was added for never applied.** The config schema defaulted `host` to the string `'localhost'`, and an explicit host outranks the environment by design — so every app looked like it had decided, and the env branch was unreachable. A platform setting `HOST=0.0.0.0` got a server bound to the loopback, which inside a container means nobody. The default is gone; the loopback fallback lives where "nobody said" is still distinguishable from "somebody said localhost". An explicit `host: 'localhost'` still wins over `HOST`, and `host: false` still refuses it.

  **Identity set by a plugin's `onRequest` hook is no longer discarded before the policy reads it.** The executor promised the opposite in-source, and held only for apps with no `server/` directory — which no real app is: the middleware stage replaced the context object, and everything a hook had written went with it. A plugin that authenticated a request was then not believed, so an app could not use a real policy at all and the workaround was `policy('public')` plus a hand-rolled check in every handler. Routes now merge, as the action executor beside them always did.

  **To upgrade.** If `loopzero start` now refuses where it used to serve, the message names every route: each is an unauthenticated write that was reachable from the network. Two honest resolutions —

  - give each one a real policy: `policy(({ subject }) => subject !== null)`, or `requireOwner(subject, record.ownerId)`. A plugin hook establishes `ctx.subject` and the policy reads it — the third fix above is what makes this work at all.
  - decide otherwise, in writing: `security: { allowUnauthenticatedWrites: true }`. The routes stay open, and every start re-lists them.

  A manifest built before this carries no policy kinds; it reports `unverified` and still boots, because reading absence as safety is the failure the gate exists to prevent.

  Two more upgrades may surprise: a container that set `HOST` and quietly bound the loopback will now bind what it asked for, and an `onRequest` hook that wrote to `ctx` will now be seen by the handler.

## 0.53.0

### Minor Changes

- 2be3a2f: A route whose name contains a hyphen is reachable through the generated client. It was not.

  The generator camelCased the segment — `agents-config` became `client.agentsConfig` — while the runtime Proxy builds the URL from the key it is handed and knows nothing of the transformation. So the call compiled, requested `/api/agentsConfig`, and the route served at `/api/agents-config` answered 404. Kebab-case file names are the scaffold's own convention, so the trap appeared on the first route with two words in its name.

  Segments are kept literal now: `client['agents-config'].get()`. Bracket access for a hyphenated segment is the honest cost of a client that mirrors its URLs, and the machinery was already there for segments that cannot be identifiers at all.

  Translating back inside the Proxy would have kept the prettier key at the cost of a second source of truth for every segment name — and a generated client is worth more as a faithful mirror.

  **To upgrade:** a call on a hyphenated route becomes bracket access. Every such call is currently answering 404, so nothing that works today changes.

- 2be3a2f: `loopZeroFetch` can send a POST. It could not.

  `LoopZeroFetchOptions<T>` omitted `method` while `buildRequestInit` read `opts.method` and defaulted to `'GET'`. So the two calls available to a consumer were both wrong: the one the docs teach did not compile, and the one that did compile went out as a **GET carrying a JSON body and no `X-LoopZero-Action` header** — the POST route was never reached, and nothing said so until someone opened the network panel.

  `method` is part of the options type now, typed as the framework's own `HttpMethod` union so a typo fails to compile. When the route declares a `body` it is **required**, and narrowed to the mutating methods — a route with a body schema is not a GET, and saying that in the type is what removes the silent failure rather than merely unblocking it.

  Nothing that works today breaks: no call carrying a body compiles at present.

- 8730bed: A tool handler that returns an object works, instead of throwing on the model's first call.

  It threw: _"handler returned a non-string; provide toModelOutput to map it to a string."_ The message was right and the moment was the worst available — the first time the **model** calls the tool, inside an agent run, with a provider key and tokens already spent, for a failure the compiler had the information to catch.

  And returning an object is the natural shape: a tool answering `{ id, status, note }` serves a model better than one concatenating a string by hand. So this was the common path, not an edge — one report had 15 tools, all returning objects, all of which would have failed in execution.

  A non-string result is JSON-serialized now. `toModelOutput` still wins whenever the shape the model should see differs from the shape the app wants; the default only decides what happens when nobody said.

  Requiring it in the **type** was the other candidate. It keeps the ceremony: every consumer's correction was the same single line, `.toModelOutput((r) => JSON.stringify(r))`, and a default that every caller overrides identically is a default on the wrong side.

  The explicit error survives for exactly the results no default can serialize — a circular structure, a `BigInt`, a function — and now names which one it hit, because asking for a `toModelOutput` there is advice that does not help.

### Patch Changes

- 2be3a2f: The generated `@loopzero/client` produces real types instead of `any`.

  Inside a `declare module` block, a relative `import type` aliased at the top and then fed to an external package's conditional type resolves to `any` — silently, with no error, which is what made it invisible. Every call through the generated client returned `any` while the app compiled and the developer believed they were using a typed client.

  Route exports are now named inline as `typeof import('../server/routes/x').GET`, the form measured to survive. No aliased relative import is left in the generated output: the controller path moved to the same shape, because the alias resolved correctly in one block and to `any` in another with nothing in the file to say which.

  The scaffold's `tsconfig.json` also includes `.loopzero/**/*.d.ts` now. It listed `types/**/*.d.ts` and not the directory the framework writes into, so the generated client types were never loaded at all — which hid the defect above from anyone who looked.

  The tests that pinned the old output matched the emitted string, down to the alias. A string assertion cannot tell a type that works from one that collapses; the new test compiles the generated file and asserts the compiler rejects a wrong assignment.

## 0.52.1

### Patch Changes

- ba0fc4e: `useAction` no longer loses the field map of a validation error that arrives without its issues.

  The wire carries both `issues` and the derived `fields` (`server/http/serialize-action-result.ts`), and `ActionError.fromJson` reads `issues`. An error carrying only the map — a hand-written action, or a test fixture — had nothing for it to read, so it fell through to `INTERNAL_SERVER_ERROR` with the map gone. `fields` is the entire reason a form library subscribes to this error.

  The map is now inverted back into the issues it was derived from, and `ActionInputError` re-derives an identical one — dot paths, array indices and the empty-string root key intact.

  Found by `loopzero-plugin-forms`' own suite while swapping it off `loopzero-react`.

## 0.52.0

### Minor Changes

- 8e2d2eb: `useAction` — call a server action from a component, with the framework's own error types.

  ```tsx
  import { actions } from '@loopzero/actions'
  import { useAction } from 'loopzero/client'

  const save = useAction(actions.saveMemory)
  <button disabled={save.isPending} onClick={() => save.mutate({ content })}>Save</button>
  ```

  The framework generated the typed callable, served it at `/api/__actions/`, and defined the error hierarchy it answers with — and then had nothing to call it from a component. `core/contracts/action-protocol.ts` opens by describing itself as the contract for "`defineAction` + `useAction`" and points the client half at `loopzero-react`, a package published outside this repository: one version, no `repository` field, and a `loopzero-sdk ^1.1.0` peer against a published 4.x. That is why `loopzero-plugin-forms` cannot be installed today without an unmet peer.

  A failure lands in `error` as the protocol's own `ActionError`, so a validation failure is an `ActionInputError` with its `fields` map intact — the shape a form library binds to. Those classes are now exported from `loopzero/client` as well as `loopzero/server`; narrowing the error of a client hook previously meant importing the server barrel into a browser bundle.

  `ActionClient`, the store underneath, is exported too: it is framework-agnostic, so a non-React surface can subscribe to it directly.

## 0.51.0

### Minor Changes

- 1ee8226: A `server/routes/api/` directory is now refused at scan time instead of silently doubling the prefix.

  `routes/` is already served under `/api`, so a file at `server/routes/api/auth/callback.ts` answered at `/api/api/auth/callback` — not the redirect URI anybody registers with an identity provider, and not a URL anybody would call. It was found by wiring a real OAuth sign-in and watching the callback 404.

  The second half is worse because it survives a reader's attention: `.loopzero/client.d.ts` mirrors the file tree into the typed client, so the same file produced `client.api.auth.callback.get()` — an `api` segment that reads as a typo and is not one. Both halves were wrong from one cause.

  The error names the file, the URL it would have produced, the client chain it would have produced, and where the file belongs.

  A route merely NAMED `api-keys.ts` or `apiary.ts` is unaffected — only a top-level `api/` directory doubles, because only a directory prefixes everything beneath it.

## 0.50.2

### Patch Changes

- 96d8f3e: A route handler's `ctx.request` carries the body it arrived with.

  `incomingMessageToHandlerRequest` built the handler's `Request` from method and headers only —
  deliberately, since #117 moved the parsed value onto `ctx.body`. The consequence was not foreseen:
  any API that takes a `Request` and reads it gets an empty stream, and `request.bodyUsed` is `false`,
  so nothing signals why.

  `handleChannelWebhook` is exactly such an API, and this framework publishes it as the supported way
  to receive from Telegram, Slack, Discord and the rest. Called from a route — the only way a LoopZero
  app defines an HTTP endpoint — it answered `400 Request body must be JSON` for every request,
  including ones whose body was valid JSON. The channel-webhook seam could not be wired at all.

  The parser now keeps the raw bytes of a JSON body and the handler's `Request` is built over them.
  The RAW bytes, not the parsed value re-serialised: every platform that signs a webhook computes its
  HMAC over what it sent, and `JSON.stringify(JSON.parse(x))` moves key order, whitespace and number
  formatting — a reconstruction would verify against nothing.

  Multipart is unchanged: its parsed `fields`/`files` are the interface and the raw form has no second
  consumer.

## 0.50.1

### Patch Changes

- 8ec8681: A multipart form field that appears more than once now delivers every value instead of only the last.

  Posting `tags=a`, `tags=b`, `tags=c` — what a `<select multiple>` or a group of checkboxes sends — reached the action's schema as the single string `'c'`. Nothing errored: the shape was plausible, just missing two thirds of the submission, so a `z.array(z.string())` field either failed validation or silently recorded one answer.

  Both parsers were affected (the Node/Busboy path and the Web/Fetch one), and so was the step that rebuilds a `FormData` for `accept: 'form'` actions, where an array would have stringified to `'a,b'`.

  A field that appears once is still a plain string, so `input.name.trim()` in existing actions is unchanged. Only a repeated field becomes an array — which is the shape `z.array(...)` already expected.

  Also fixed while here: a field named `constructor`, `toString` or `__proto__` was matched against `Object.prototype` rather than against the fields collected so far. Field names come off the wire.

- 0c8dcfd: The release guard no longer fails a successful release because npm had not caught up yet.

  `npm view` answers E404 for a few seconds after a publish that already succeeded — the registry's read path is eventually consistent. The guard read three seconds after `changeset publish` wrote, and reported five packages as never published when all five were on the registry. It then pointed the reader at a missing credential, for a release with no credential problem at all.

  Absent versions are now re-read on a bounded schedule before being called unpublished. A version that genuinely never published still fails, and an unreachable registry still fails immediately rather than waiting out the budget.

## 0.50.0

### Minor Changes

- bfeaebe: A placeholder session secret no longer boots in production.

  `assertProductionSecret` has always been exported, always been documented as the production guard,
  and — until now — was called by nothing. `createSessionManager` and `createSessionManagerWeb` both
  validated their secret through `normalizeSecrets`, which enforces a 32-character floor in every
  environment and knows nothing about placeholders. The gap between the two functions was exactly the
  placeholder check, so a 32-or-more character `CHANGE_ME…` sailed through into production.

  The dev-time warning was in the same position. The sentence telling a developer that "the
  production server will REFUSE to boot until you replace it" lived inside the uncalled function, so
  the developer never saw the warning and the refusal never fired. A promise made by unreachable code
  reads as a guarantee.

  Both session managers now resolve their secret through one function that runs both checks. The
  order is deliberate: the length floor speaks first, so a short secret keeps the message it has
  always had, and only then does the production guard get its say.

  **This can refuse a boot that previously succeeded** — which is the entire point, and is why it is
  a minor rather than a patch. If your deployment starts refusing, the secret it is refusing is one
  of:

  - shorter than 32 characters, or
  - matching `CHANGE_ME`, `demo-`, `demo_` or `placeholder` (case-insensitive)

  Replace it with a real one — `openssl rand -hex 32` — rather than working around the refusal.
  Outside production nothing is refused; you get the warning instead, which is now actually reachable.

- 91fce47: An agent now declares who may run it, and every endpoint it exposes obeys that declaration.

  An agent file exports a `policy` — the string `'public'`, or a function over
  `{ subject, body, params }` — and the run endpoint, the thread routes, the pending-approval listing,
  the approve route and MCP all evaluate it, through the same function the route executors and the
  in-process caller use. `params` carries `{ agent, endpoint, sessionId?, approvalId? }`, so one
  declaration can answer the endpoints differently. `requireOwner` is the primitive for the owner
  check, the same one routes use.

  Identity comes from `ctx.subject`, produced by the application's own `server/context.ts`. That seam
  is the one every `route()` already reads and no agent URL ever reached: the agent endpoints are
  dispatched before route matching, so no route, no `server/middleware/` and no `server/context.ts`
  observed those URLs, and the endpoints resume the conversation the caller names. The check runs
  before the module is compiled and long before the SDK — an agent run spends real tokens, so a caller
  who may not run it is turned away before any of that is paid for.

  **Breaking.** The agent scanner refuses a file under `agents/` that declares nothing, so
  `loopzero build`, `loopzero start` and `loopzero dev` fail until each agent says something. The error names the
  file, the URL it serves and the two ways out. This is the same gate the route scanner applies, and
  absence had to stop meaning open here for a sharper reason than it did there: no runtime default is
  both safe and non-breaking, because refusing every caller-supplied session id breaks multi-turn chat
  and admitting them is the defect. `'public'` is still an answer — it says out loud that the app runs
  a capability model, where holding an id is the whole of the permission. Nothing changes for an agent
  module built in memory and handed to `mountAgent` directly; that value never passes a scanner.

  Also breaking: `GET /api/agents/<name>/approvals` is gated by the same declaration and 404s for an
  agent that does not exist, and a refusal from any agent endpoint no longer repeats which check
  refused it — the wire gets one fixed message naming what to supply, and the reason goes to the
  server log.

  The scaffold's agent declares `export const policy = 'public'`, with the owner check written out
  above it. `MIGRATION.md` has the guide.

- 5f90ddd: A run that was cut short says so. The terminal `done` frame and the turn metadata a client reads off
  `UIMessage.metadata` now carry an optional `stopReason` — `'step_limit'` when the loop ran out of
  tool-calling turns while the model still wanted more, `'no_progress'` when the doom-loop guard
  stopped it repeating identical tool calls. The observability span `agent.run` records the same value
  as `stop.reason`.

  Both outcomes reached the caller as an ordinary `done` before this, identical in every field to a run
  that finished on its own, so a surface could not tell "the agent answered" from "the agent was cut off
  with a tool call still pending". The SDK reported both on its `RunResult`; the adapter's locally-typed
  `wait()` declared no field to read them from, so nothing read them.

  This is not the rare case it looks like: the SDK's iteration budget defaults to 8, so every served run
  needing a ninth tool-calling turn was being truncated and reported as finished — including runs of
  agents that never declared a ceiling.

  Two reasons rather than a `truncated` flag, because they demand opposite reactions: `step_limit` means
  re-sending continues the work, `no_progress` means re-sending repeats the loop that was just cut.
  Nothing here re-sends — the SDK owns continuation; this reports the outcome.

  A run that finishes on its own is unchanged: the field is absent, not `undefined`, so absence keeps
  meaning "the agent finished" and a consumer that has never heard of `stopReason` receives exactly what
  it received before.

- c131170: A run whose connection drops mid-answer is reported as interrupted instead of finished. The agent
  client used to settle a dropped stream in `status: 'done'` with `error` undefined and half a sentence
  on screen — the spinner stopped, the error surface stayed empty, and the truncated turn was committed
  to the thread as a completed one. `reconnect()` and the durable replay route were fully built and
  unreachable, because the only trigger a consumer has for them is a status that never arrived.

  `consumeChunkStream` (and `consumeUIMessageStream`) now return a `ChunkStreamOutcome` saying whether
  the stream carried its terminal `finish` chunk and how many chunks crossed. When it did not,
  `AgentClient` settles `status: 'error'` with an `AgentStreamInterruptedError` — a `LoopZeroAgentError`
  with `code: 'AGENT_STREAM_INTERRUPTED'` and `isRetryable: true`, so `isTransientError` sees it and a
  consumer decides on the type instead of on message text. The text already received stays on screen,
  and `send()`'s existing rule keeps the truncated turn out of history.

  The status is `'error'` rather than a new `'interrupted'` member on purpose: a new member fixes the
  lie only for consumers who update their switch, while every other surface keeps rendering a finished
  turn. Reusing `'error'` fixes it for all of them at once, and the reason for it lives in the typed
  error where this framework already puts error discrimination.

  This is a different axis from `stopReason` (#379), not another member of it. `stopReason` says why the
  RUN stopped and rides the terminal frame's metadata; an interruption is the absence of that frame,
  where the client cannot know why the run stopped because it never heard.

  A stream that ends on its terminal `finish` chunk is unchanged, down to the fields on the snapshot.
  A custom transport that never emitted `finish` — which no framework producer does, since
  `presentUIMessageStream` emits it on every path including the error one — will now be reported as
  interrupted, which is what it always was.

- 03bd8f8: An approval belongs to someone, and only they can settle it.

  The HITL ledger keyed approvals by a bare id and recorded no owner. The agent's policy could answer
  _"may this subject touch this agent's approvals"_ and never _"is this approval theirs"_, so an
  authenticated tenant could settle another tenant's approval on an agent both were admitted to — the
  policy was the only thing between them, and it cannot see whose approval it is. The gap was
  documented in `agent-access.ts` as real and open; this closes it within a stated scope.

  `mountAgent` now records the run's subject on each approval it registers, and the approve endpoint
  refuses a caller whose identity does not match. A caller who cannot be identified at all is refused
  too: an approval that has an owner must not be settleable by whoever reaches the endpoint without an
  identity, or the guarantee would depend on how the host wired its resolver rather than on who is
  asking.

  **The check only ever narrows, and two paths are deliberately untouched.** An agent that declares
  `'public'` records no owner — attributing its approvals would start refusing callers the declaration
  admits, which is a behaviour change dressed as a bug fix. And a thread continuation runs headless,
  with no request whose identity could be resolved, so its approvals record nobody. In both cases the
  endpoint behaves exactly as before, and `params.approvalId` is still passed to the policy so an
  application holding its own owner map can answer more than the framework does.

  Owner ids are not exposed through the pending-approval listing: that listing feeds a UI, and who
  else is waiting on an agent is identity rather than status.

  `ApprovalRegistry` gains `ownerOf(approvalId)`. A custom implementation of that interface must add
  it.

- 577bcd0: The generated Cloudflare Worker no longer reaches for a filesystem it does not have.

  The emitted worker discovered its routes by calling `scanServerRoutes` — a `readdirSync` — against a
  directory that does not exist on Workers, then loaded each module through `import()` of a file path
  via `pathToFileURL`. It answered "are there WebSocket routes?" with a second `readdirSync`. Three
  calls, none of which can succeed there.

  Routes are now scanned on the build machine and baked into the worker: a static `import` per route
  module, a literal route table, and a loader that serves only what the build bundled. Static because
  Wrangler's bundler follows those imports — `wrangler.toml` uploads `.loopzero/client` and has never
  uploaded `server/`, so a module not bundled _into_ the worker is not on the platform at all.

  This is the road the adapter already took for the document shell one function away, for the same
  stated reason: a Worker has no filesystem at request time.

  The scanner is injected through `AdapterBuildContext.scanRoutes` rather than imported, because
  importing it would add an `adapters → server` edge — the layering inversion ADR-0001 v3 removed for
  `vite-plugin`. An adapter given no scanner emits a worker with no routes rather than falling back to
  a runtime scan: the fallback is the defect.

  Route precedence is unchanged — the pattern is recompiled from the same `routePath` the scanner
  produced, through the same `compilePattern`, so one function decides precedence on every target.

  **Not verified on the platform.** No deploy runs in CI. What is proven is that the emitted worker no
  longer calls three APIs that cannot exist there, and that it parses as an ES module.

- 54bc00f: The deploy shim delivers bytes as the handler produces them, instead of collecting the whole
  response and handing it over at the end.

  `createWebShim`'s `res.write()` now enqueues into a `ReadableStream` that the `Response` already
  carries, and `toResponse()` settles the moment status and headers are known — at `writeHead()`, or
  at the first `write()`/`end()` when the caller never called `writeHead()`. It used to settle only
  inside `end()`, from a single concatenation of every chunk, so no byte was observable before the
  handler returned. Measured through the shim, a run emitting a chunk every 120 ms arrived as one
  chunk at the millisecond the run ended; on the served Node path the same run arrived as eight.

  Fixing the shim alone would not have reached the wire. Every emitted handler awaited `executeRoute()`
  before asking for the Response, which re-buffered the whole body in the handler — a second buffering
  point, one per target. All six now pass the in-flight run into `toResponse(executeRoute({ … }))`.
  The Vercel function additionally drained the Response into a string; it now writes chunk by chunk
  into the Node response and its `.vc-config.json` declares `supportsResponseStreaming`, without which
  the platform buffers regardless of how the handler writes.

  Three contract points the caller has to know about:

  - **Headers freeze at the first byte.** `setHeader()`/`writeHead()` after the Response has been
    handed out now throw, naming the header, the way Node's own `ServerResponse` raises
    `ERR_HTTP_HEADERS_SENT`. They cannot be honoured once bytes are moving, and silently dropping them
    is a lie the caller never sees.
  - **Backpressure is reported.** `write()` returns `false` once the outbound queue passes 64 KiB and
    `once('drain', cb)` fires when the consumer makes room; the framework's own stream writer honours
    both, so a slow consumer no longer lets the queue grow without bound.
  - **A failure after the first byte cannot become a status code.** `toResponse(pending)` rejects when
    the run fails before the headers are out, and errors the body stream when it fails after — so the
    consumer sees a broken stream rather than a short body that looks complete.

  `aws-lambda` is delisted for response streaming rather than fixed. Its v2 result object carries the
  body as a string, so nothing can leave the function before the run ends; streaming would need
  `awslambda.streamifyResponse` and a Function URL in `RESPONSE_STREAM` invoke mode, which this adapter
  does not emit and which would break every API Gateway deployment of it. The build now refuses by name
  when `ssrStreaming` is on, and the emitted handler logs the route by name when it buffers a
  `text/event-stream` response. `DeployAdapter` gained `streamsResponses` so every target states its
  answer instead of being listed for something nobody exercised.

- cbc1714: Every Web deploy target now serves the security headers the app configured.

  `loopzero start` applied the configured baseline to every response it wrote, and none of the six
  Web-standards deploy adapters applied any. A page served from Vercel, Cloudflare, Netlify, Bun,
  Deno Deploy or AWS Lambda carried no Content-Security-Policy, no `X-Frame-Options`, no
  `Strict-Transport-Security` and no `X-Content-Type-Options`, while the same page under
  `loopzero start` carried all four. Clickjacking and MIME-sniffing defences an operator had declared
  existed only in development.

  Each emitted entry now carries `security.headers` as a build-time literal, calls the same
  `buildSecurityHeaders` the local server calls, and applies the result at one point per handler —
  including the not-found branches, so a later edit cannot add a response that skips them. A header
  the route set itself is never overruled, matching how the local server lets a handler win.

  Two limits are stated rather than left to be found in production, and the build prints both:

  - **The CSP carries no nonce**, except on Cloudflare with `ssrStreaming: true`. A nonce is minted
    per response and cannot survive a build-time literal, so only a target that renders the HTML at
    request time can put the same value on the header and on the script tag. The streamed Cloudflare
    worker does exactly that and gets a per-request nonce; everywhere else an inline `<script>` is
    refused by `script-src 'self'` — the same answer the framework already gives a prerendered route.
  - **On four targets the HTML document is served by the platform's static host**, not by the handler
    these headers are attached to, so they reach `/api/*` and not the page. Configuring the
    document's headers on the platform is tracked separately.

  The rate-limit half of the same deployment gap is untouched: it needs a per-runtime client address
  and is not a build-time value.

- 44edd0f: A build now names every configuration key the chosen deploy target validates and then never applies.

  `loopzero.config.ts` parses `rateLimit`, `security.cors`, `security.csrf`, `security.disallowed` and
  `serialization` for every target, and the six Web-standards adapters build `executeRoute`'s context
  from a subset of its fields — so on a deployed app the rest fall back to hard-coded defaults, and
  `security.cors` reaches no production target at all. An operator who declared a rate limit got none,
  and nothing anywhere said so.

  Each adapter now declares which of those concerns the handler it emits actually applies, following
  the contract `streamsResponses` already established: omitted means none, on purpose, so a new
  adapter has to state what it honours rather than inherit a silent yes. An adapter that emits no
  request handler answers `runtime-not-emitted-here`, which is a different fact from "drops
  everything" and is reported as neither.

  `loopzero build` prints the difference before it builds, naming the keys as they appear in the config
  file and what to do about each. It warns rather than refuses: refusing would break every deployment
  that declares a rate limit today, while the fix those keys are waiting for is not a build away.

  Nothing is dropped when the declared value equals what an unwired target does anyway —
  `csrf: 'strict'` and `serialization: 'json'` are honoured by coincidence, and a warning over an
  identical outcome only teaches operators to skip the block.

- 19dd55f: Agents are served on the `cloudflare`, `bun` and `deno-deploy` deploy targets. They were served on
  none: every generated entry routed `/api/` through the file-route table alone, so `/api/agents/<name>`
  answered 404 everywhere and an agent reached production only on a machine running `loopzero start`.

  Cloudflare bakes its agent modules as static imports (a Worker has no filesystem); Bun and Deno scan
  at request time, the same way they already scan routes. `vercel`, `netlify` and `aws-lambda` receive
  a standalone function directory that never sees the app's modules and cannot serve an agent by this
  road — every adapter now declares `servesAgents` so the gap is stated rather than assumed.

  New subpath `loopzero/adapters/agent-mount`, the door generated entries use to reach `mountAgent`.
  `loopzero/server` still does not export it: ADR 0041's boundary is about what an application may
  import, and a generated entry is this framework's own code.

- faba80b: Plugin lifecycle hooks now fire on a deployed app for the `cloudflare`, `bun` and `deno-deploy`
  targets. They were dead on every Web-standards deployment while firing locally, so observability and
  auth plugins were inert in production with nothing saying so.

  A plugin declared by module specifier (`plugins: ['./src/plugins/audit.ts']`) is imported by a module
  the build writes beside the entry. Those three targets bundle their output from the project, so the
  static import reaches the app's own module; `vercel`, `netlify` and `aws-lambda` receive a standalone
  function directory that never sees the app's source and keep declaring the concern unapplied.

  A constructed plugin handed to a target that can carry a named one now fails the build, naming the
  plugin and showing the specifier form. This is deliberate: it was previously dropped in silence.

- 8080434: Scroll restoration now covers the element your layout scrolls, not only the document.

  The router mounted react-router's `<ScrollRestoration>`, which restores `window.scrollY`. A layout
  that scrolls an inner element — which is what the default scaffold ships — leaves the document with
  no offset to save, so restoration ran and restored nothing.

  Mark the element with `data-loopzero-scroll="<id>"` and its offset is restored on back navigation. The
  value is the id, so a page with two scrollers stays unambiguous. Declared rather than detected:
  walking the DOM for `overflow: auto` picks a container silently, and a different one as the layout
  changes.

- e884903: The HITL pause span measures the human's wait, not the human plus the model.

  `agent.hitl` was ended when the gated tool produced output, on the premise — stated in the code —
  that "the tool producing output IS the resume". The wire refuted it: with the approval answered at
  ~3306 ms, that chunk arrived at 4829 ms, and across three runs varying only the model's post-resume
  latency the excess tracked it 1:1 (20 ms → +30 ms, 700 ms → +723 ms, 1500 ms → +1524 ms). The
  premise holds only when the model is instantaneous, which is the one case nobody deploys.

  The resume happens on a different HTTP request — the approve endpoint — which the run's observer
  never sees. The span handle now lives in a registry keyed by approval id that both reach, and the
  approve endpoint closes it at the instant the answer arrives, so the duration is the human's by
  construction rather than by subtraction.

  Closing is idempotent because the registry drops the handle: the tool result arriving seconds later
  cannot re-close a span the approval already ended, which would have reintroduced the defect through
  the fallback path. That fallback still runs for transports that settle an approval without an
  approve request — the terminal prompt among them — so their behaviour is unchanged.

  In-process, like the approval registry it shadows: the handle is a live object, so pause and resume
  must be in one process. A multi-instance deploy resumes on whichever instance the approve request
  reaches, and elsewhere the span falls through to the end-of-run sweep and is marked
  `hitl.resume_observed=false` rather than reporting a duration it did not measure.

- 7dfedb8: `loopzero/server/http` exports sixteen symbols that previously existed only behind the deprecated
  `loopzero/server` umbrella: `executeWebRequest`, `callProcedure`, `ProcedureInputError`,
  `ProcedureOutputError`, `validateRouteInput`, `parseRequestBody`, `FileTooLargeError`,
  `jsonTransformer`, `superjsonTransformer`, `resolveTransformer`, `createOpenApiHandler`,
  `ActionError`, `ActionInputError`, `isActionError`, `isInputError` and `extractUniversalIssues`. The
  umbrella's own deprecation message tells consumers to move to a subpath, and for these there was
  none.
- 6982cfa: `<Image>` now reserves its space, and refuses a `srcSet` that cannot be resolved. **Breaking for callers who omitted dimensions.**

  The component's own documentation said "width/height for CLS prevention" and enforced neither: both
  were forwarded when present and absent when not, so the shift the comment named was the default
  behaviour. `srcSet` was accepted without `sizes` the same way, and a browser given no `sizes`
  resolves the candidates against `100vw` — it downloads an image picked for the wrong width, usually
  the largest, which is the opposite of what adding a `srcSet` was meant to achieve.

  `width` and `height` are now required, and `srcSet` and `sizes` travel together or not at all. Both
  are expressed in the type, so a TypeScript caller finds out at build time with the prop named, at no
  runtime cost. A JavaScript caller gets a thrown error naming the prop and the consequence rather
  than a page that shifts.

  Migration: pass the intrinsic pixel dimensions. CSS may still resize the image — the attributes give
  the browser the aspect ratio to reserve, they do not fix the rendered size. If a `srcSet` was
  declared without `sizes`, add `sizes`; the candidates were being resolved against `100vw` until now,
  so the picked image is likely to change, and that is the fix rather than a regression.

  Still explicitly out of scope, and now stated in the component's documentation instead of being left
  to inference: nothing here resizes or re-encodes an image, and the framework ships no fonts module.

- cf40254: `<Metadata>` refuses a relative `ogImage` in development.

  Open Graph resolves `og:image` against the **crawler's** origin, not the page's, so a relative path
  produces a tag that is present, well-formed and broken. It renders correctly in the browser, which
  is why nobody finds out until the link has been shared — the one moment the card exists to serve.
  The component's own documented example taught the broken form, and now shows an absolute URL.

  The check runs in development only, and the asymmetry is deliberate rather than a compromise.
  Throwing in production would turn a broken social card into a 500 on a page that otherwise renders,
  trading a defect for an outage. Throwing in development puts the failure in front of the only person
  who can fix it, at the moment they wrote it, and costs a production page nothing.

  Protocol-relative URLs (`//cdn.example.com/og.png`) and `data:` URIs are accepted: neither has an
  origin a crawler can resolve wrongly.

  Migration: pass an absolute URL. If your `ogImage` is relative today, the card is already broken for
  everyone but you.

- ab56b38: **Breaking (types):** `MiddlewareHandler` — what `middleware().handle(fn).build()` and
  `defineMiddleware(fn)` accept — changed from `(request, next) => Response` to
  `(request, context) => Response | void`. Return a `Response` to answer the request; return nothing to
  continue to the next middleware and then the route.

  The old shape described a continuation pipeline nothing in the framework implements, and it had zero
  runtime consumers: a middleware authored through the documented builder could not be invoked by the
  runner that loads `server/middleware/*.ts`. Any code written against the old signature never ran, so
  the compile error this raises is the first honest signal it could get.

  Express-style `(req, res, next)` middleware files are unaffected and keep working; both shapes now
  run, in filename order. Web-shaped middleware can also decorate the route's `ctx`, which no file
  middleware could do before.

- ed18294: `config.plugins` accepts a module specifier alongside a constructed plugin:
  `plugins: ['./src/plugins/audit.ts', inlinePlugin()]`. A string is resolved to that module's default
  export by both `loopzero start` and the Vite dev server, so one declaration serves both.

  This exists because a constructed plugin closes over state and has no literal, which is why no
  generated deploy entry could ever carry one. Naming the module lets the build emit a static import
  for that module and nothing else. Purely additive — an app passing objects is unaffected.

  A specifier that cannot be loaded, or whose module has no default export, fails by name with its
  index. Skipping it would leave an app running with one fewer plugin than it declared and nothing
  saying so.

- 6982cfa: Reproducing production locally is one command, and a back navigation returns to where the reader left off.

  `loopzero preview` builds and then serves, in that order, stopping at the first failure. It replaces
  `loopzero build && loopzero start`, whose failure mode is silent: `start` serves whatever `.loopzero/`
  already holds, so a skipped or failed build serves the previous one and nothing says so — worst
  exactly when the two-step version is being used, which is to check whether a change works. It is not
  a third implementation of either step; both stay separately invocable, because CI builds and serves
  in different jobs. Scaffolded projects gain a matching `preview` script.

  `ScrollRestoration` is mounted once at the root of the generated route manifest. It was mounted
  nowhere, so a back navigation landed wherever the browser had left the offset. It sits beside the
  application's own root element rather than replacing it, so a layout still receives `<Outlet />` as
  its `children`.

  Mounting it costs nothing at render time and nothing in the document. In a `createBrowserRouter`
  application the component returns early — react-router's Framework Mode context is absent — so it
  renders `null` on the server and on the client alike, emits no `<script>` and needs no CSP nonce.
  That is what keeps the server tree byte-identical to the client one, the parity the renderer already
  protects with `hydrate: false` after a tree mismatch measured CLS 0.39. The restoration itself runs
  in `useScrollRestoration`, which needs only the data-router context `RouterProvider` supplies.

  One assertion changed shape rather than intent: the manifest imported `Outlet` only when a layout
  existed, and now always imports it, because the root's new element renders children through it.

- 4b6d612: Every route file declares who may call it, and absence stops meaning open.

  **Breaking**, for every application with routes under `server/routes/`. The route scanner refuses a
  file whose HTTP export declares no `policy`, so `loopzero build`, `loopzero start`, `loopzero dev`, `loopzero routes`
  and every deployment adapter fail until each route says something. The error names the file, the URL
  it serves and the methods that are silent.

  `RouteConfig.policy` shipped optional in 0.49.0, and optional meant a route nobody had thought about
  was indistinguishable from a route deliberately left open: both had no policy, and both were served
  to anyone. ADR 0001 calls that the fail-open-by-omission class and closes it by making the absence a
  build error rather than a silent default. `'public'` is still an answer — it is just an answer
  somebody has to write down, which is what turns "how much of this app is open" into a number you can
  `grep` for.

  ```diff
    export const GET = route()
  +   .policy('public')
      .handler(() => ({ status: 'ok' }))
      .build()
  ```

  `route()` gained `.policy()` in this release and `defineRoute({ policy, handler })` takes the same
  value; `requireOwner` from `loopzero/server/define` is the per-record answer. Detection reads the
  export's AST, so a `policy` mentioned in a comment or a doc block declares nothing, and a re-export
  across a module boundary (`export { GET } from './shared'`) cannot be seen through — both come back
  undeclared, which is the deliberate direction: the cost is one explicit declaration, and the
  alternative cost is a route reported as protected because the scanner guessed.

  The gate is on file-scanned routes only. A `RouteConfig` built in memory and handed to
  `executeWebRequest` or `callProcedure` never passes a scanner and is untouched — the runtime still
  treats an undeclared policy as "not declared" rather than as denial. Refusing at request time
  instead would have turned every existing route in every consumer into a 403 with no build step in
  between, arriving one request at a time in production. `MIGRATION.md` has the per-situation guide.

- 2893c89: The exported `agent.run` span records the model the run used, as `gen_ai.request.model` — the
  attribute name OpenTelemetry's GenAI semantic conventions give it. Token counts alone convert to no
  cost, because price is per model, so a run whose provider reported no cost was unpriceable from its
  own trace. The value is the model that actually ran, resolved where a per-run override wins over the
  declared one and an agent that declared none reports the default it fell back to, and it travels on
  the turn's `finish` metadata — so Tauri and terminal surfaces receive it over the same path the web
  does. A producer that reports no model records no attribute rather than a guess.
- 59150e7: `loopzero build` refuses a server-only module in the client bundle, and the error names both the
  module and the file that imported it.

  Three things are now server-only in the client graph: the `loopzero/server` umbrella, every
  `loopzero/server/*` subpath the package publishes, and every module under the project's own
  `serverDir` — except `actions/schemas/**`, which the `@loopzero/actions` facade deliberately bundles so
  a form can validate against the same zod schema the server does.

  The build already failed on these imports. It failed with `"resolve" is not exported by
"__vite-browser-external"`, pointing at a framework chunk, after thirty lines of externalisation
  warnings — the bundler's difficulty rather than the author's mistake. It also failed by accident:
  the cause was Node builtins not existing in a browser, so server code that imported none of them
  would have bundled and shipped. And `loopzero/server/define` failed differently again, with `ENOTDIR`
  on a path built by string concatenation.

  This is a build-time behaviour change: a project whose client graph reaches server code fails where
  it may previously have built. That is the point of it, and the message says what to write instead.

- 2ec9180: An agent run reaches the collector as one trace instead of one trace per span. Spans now carry the
  trace they belong to and their own id, decided when the span starts; `agent.tool` and `agent.hitl`
  hang under the `agent.run` that opened them, and a request carrying a `traceparent` is continued
  rather than replaced. `ObservabilityAdapter.startSpan` takes an optional third argument placing the
  span in a trace — existing callers are unaffected, and `defineObservabilityAdapter` forwards it so a
  custom adapter is not trace-blind by construction.
- d635f7f: `loopzero` now depends on `vite@^7`. It pinned `vite@^6` while the default scaffold's
  `@tailwindcss/vite@^4` pulls `vite@7`, so applications resolved two Vite majors and two `esbuild`
  copies — two `postinstall` binary downloads for one framework. With one major in the tree, one of
  each remains. An application using a Vite plugin built for v6 needs that plugin's v7 line.
- 4b6d612: `executeWebRequest` enforces CSRF unless you turn it off.

  **Breaking**, for anyone calling `executeWebRequest` from `loopzero/server/http` directly. Routes
  served by `loopzero dev` or `loopzero start` go through `executeRoute`, whose CSRF gate has defaulted to
  strict all along, and are unaffected.

  `ExecuteWebRequestOptions.csrfMode` had no default. Both of the executor's gates compared the value
  against `'strict'`, so omitting the option meant no CSRF check ran on `POST`, `PUT`, `PATCH` or
  `DELETE`. Omitting it now enforces, and `'off'` is the only value that disables the gate.

  ```diff
  - // no csrfMode → no CSRF check
  - await executeWebRequest(request, routeModule)
  + // no csrfMode → gate enforced
  + await executeWebRequest(request, routeModule)
  +
  + // opt out explicitly, only if you have another defense
  + await executeWebRequest(request, routeModule, { csrfMode: 'off' })
  ```

  A route that legitimately receives third-party POSTs — a Stripe or GitHub webhook, an OAuth
  callback — declares `csrf: false` on its own config, which the Web executor now honours and
  previously ignored. Browsers using the generated action client need no change: it already sends
  `X-LoopZero-Action: 1`.

  The option existed, the safe value existed, and the default was the unsafe one, so the check ran
  only for a caller who already knew to ask — and this executor is the boundary the Cloudflare, Bun
  and Deno adapters are built on, each of them a caller that would have had to remember. Honest size
  of it: there is no production caller of the unsafe default in this repository today, so this closes
  a future boundary rather than a live exposure.

### Patch Changes

- e39ce98: Every agent endpoint now emits an HTTP span, and one agent is one series.

  **The aux and approve routes were invisible at the HTTP layer.** `POST /api/agents/<name>` ran the
  plugin lifecycle; the six routes beside it did not, in production or in dev. So the thread message
  and stream routes, MCP, the agent card, the pending-approvals listing, the durable run-stream
  reconnect and the HITL approve route answered without `onRequest` / `onResponse` / `onError` — no
  `http.request` span, no `http.requests`, no `http.errors`. Two of those spend tokens and one settles
  a human decision, and an operator watching latency or error rate saw no traffic for them, which
  reads exactly like no traffic. The thread route's `agent.run` spans did arrive, so a trace showed a
  run with no request above it.

  The lifecycle bracket is now one function (`serveThroughPluginLifecycle`) applied by every agent
  branch in both surfaces, and the aux dispatcher decides ownership (`matchAgentAuxRoute`) before it
  answers (`serveMatchedAuxRoute`) — which is what makes a bracket possible without converting a
  request in order to learn whose path it is. A seventh aux route added later inherits the lifecycle
  instead of having to remember it.

  **`loopzero dev` also stopped 404ing four routes `loopzero start` serves.** The dev middleware kept a
  hand-maintained subset of the dispatcher's route table (approvals and MCP), so the two thread routes
  and the durable run-stream reconnect were production-only. It now asks the table.

  **The `agent` span attribute is the agent's name on every route.** It was the agent module's
  absolute filesystem path on `POST /api/agents/<name>` and the string `agent "chat"` on the thread
  route, so the same agent split into two series on a dashboard, the path form changed with every
  deploy and directory rename, and the server's directory layout — on a developer machine, the user's
  account name — was exported to the telemetry backend on every span of every run. The compile label
  that names a fail-fast `AgentDefinitionError` stays human-readable; it is simply no longer the key
  an operator groups by. The module path is not emitted under another name either: if it is ever
  wanted, `code.filepath` is the registry spelling and it is an opt-in, not a default.

- 1410b93: The Cloudflare adapter now serves the HTML document, with the security baseline on it. With
  `ssrStreaming: false` it returned 404 for every non-API request while `wrangler.toml` declared a
  `[site]` bucket nothing read — so the page was missing, not merely unprotected. The config declares
  an `[assets]` binding with SPA fallback and the worker returns the asset through it.

  The per-target security notice also stops instructing you to configure `vercel` and `netlify`
  document headers, which this build has emitted since #412's first half; it now distinguishes a
  handler-served document, a platform this build configures, and a platform it owns no artifact for.

- ad3bcf6: `serialization: 'superjson'` now applies on the six Web-standards deploy targets (vercel,
  cloudflare, netlify, bun, deno-deploy, aws-lambda). The generated entry carried no transformer, so a
  deployed app fell back to `JSON.stringify` and never emitted `x-loopzero-transformer` — serialising one
  way locally and another in production without telling the client. The entry now resolves the
  selector through the same `resolveTransformer` the local server uses. `config.plugins` remains
  declared as unapplied on those targets: it holds constructed objects, which no literal can express.
- c8022db: Four separate defects the SAST gate was reporting, each fixed at its cause.

  **A generated property key could not contain a backslash.** The typed app-client emits a route
  segment that is not a plain identifier as a quoted key, escaping the quote but not the escape
  character — so a segment ending in `\` produced `'trail\'`, whose trailing backslash escapes the
  closing quote and swallows the rest of the emitted line. A backslash is a legal POSIX filename
  character, so it reaches this code from `server/routes/`.

  **An internal error could forge log entries.** `sendError` logs an `INTERNAL_ERROR` with its
  message and request id, and an exception message can be built from request data. A newline inside
  it reached the log verbatim, which is enough to append lines of one's own — a fabricated entry
  sitting in the log looking exactly like a real one. Both values are now rendered as one line.

  **Stripping TOTP padding was quadratic.** `base32Decode` removed trailing `=` with an anchored
  `/=+$/`, which retries from every start position, so a long run of `=` followed by anything else
  costs O(n²) — on an authentication path. The comment defending it argued the input was short
  enough ("10..50 chars typical"), which is an expectation rather than a bound. A scan back from the
  end is linear and needs no such argument.

  **The hook-output fence escaped only the first `<`.** `fenceHookOutput` neutralises an early
  fence-close by escaping its `<`, using a form of `replace` that stops at the first occurrence. The
  fence contains exactly one today, so nothing was wrong — and nothing said so, which made the
  correctness of a prompt-injection guard depend on a property of a string literal several lines
  away. `replaceAll` removes the dependency.

  Behaviour is otherwise unchanged: an identifier-safe key, a message without newlines, a normal
  base32 secret and a well-formed hook output all produce exactly what they produced before.

- 0e9e6dc: A human-in-the-loop tool call is one call on the wire again. A `@HumanInTheLoop` tool used to cross
  as TWO `tool-input-available` chunks under two different `toolCallId`s — the approval id the HITL
  plugin mints for its `approve/${approvalId}` callback, and the runtime tool-call id the SDK mints
  when it dispatches the tool. Neither producer can adopt the other's id: the SDK's `pre_tool_call`
  context carries `name`, `args`, `agentId` and `runId` and no call id at all, so the plugin has
  nothing to key on, and the approval has to be published before the tool exists.

  The translator correlates them now, so one logical call is announced once and its result carries the
  same id. `tool-approval-request` keeps the plugin's id in `approvalId` — the callback URL is
  unchanged and the same value still resolves the pause — and names the call it gates in `toolCallId`,
  which is what that field was always for.

  What this was costing: a consumer counting tool calls counted two, a UI grouping blocks by
  `toolCallId` rendered two cards for one call and left a permanently pending approval part next to the
  completed one, and the `agent.hitl` observability span opened on the approval id was never closed by
  a result arriving under the runtime id — so its duration approximated the whole run instead of the
  human's wait. That span now closes at the resume and carries `hitl.resume_observed: true`; the
  end-of-run sweep that marks the opposite is back to being the exceptional path it describes, reached
  when a pause genuinely never resumes (the client disconnected, the run failed mid-pause).

  Ungated tools are untouched — the correlation is identity for a call no approval ever claims.

- 4411a59: A web application can now render a human-in-the-loop approval prompt. `useAgent` returns
  `pendingApprovals` — one entry per decision the run is parked on, carrying the `approvalId` that
  `approve()` takes, the gated tool's name, the arguments it is about to run with, the question
  declared on the gate, and the window before it settles itself.

  Before this the hook exposed the settle half of the gate and no way to reach the other half. The
  store dropped the `tool-approval-request` frame on the way in, so its whole snapshot while a human
  was deciding was `messages`, `thread`, `status: 'streaming'` and `error` — and the paused tool sat in
  `state: 'input-available'`, which is exactly what an ungated tool looks like while it runs. An
  application could not tell "working" from "waiting for you", and could not have named the decision if
  it could. The only path left was polling `GET /api/agents/<name>/approvals` out of band.

  The transcript carries it too: the gated call's own part moves to `state: 'approval-requested'` with
  the id under `approval.id` while the decision is outstanding, and leaves that state when it is
  settled. That is the ai-sdk reader's own vocabulary, not a new one — the differential oracle compares
  the two readers on the paused run and the denied run and they reconstruct identically.

  What the gate is asking travels as a transient `data-approval` part rather than on the approval frame
  itself. The frame is shared vocabulary and `ai`'s validator for it is strict: a `question` added
  there would not give an ai-sdk client a poorer prompt, it would delete the whole approval frame for
  that client and re-create this defect on the other side of the wire. The tool's name and its
  resolved input are not repeated anywhere — the `tool-input-available` frame already announces both
  under the same call id, and both readers fold the frames into one part.

  `approve(approvalId, decision)` is unchanged; what changes is that the store now hands the id over.
  A tool with no gate produces exactly the same frames and exactly the same snapshot as before, with
  `pendingApprovals` empty.

- 2893c89: The `http.request` span joins the caller's trace instead of minting one of its own. A request
  carrying a W3C `traceparent` produced two disconnected traces once the agent run learned to continue
  it: the run joined the caller, the HTTP span did not, and the caller's trace id reached the collector
  as the `requestId` attribute rather than as the span's `traceId`. The span now continues the inbound
  trace on every route and names the caller's span as its parent; a request with no `traceparent`, or
  one carrying only an `x-request-id`, still roots a freshly minted trace as before.
- ca8156e: Three more places where a path was resolved twice now open one descriptor and answer both questions
  through it.

  `serveSpecFile` asked whether the OpenAPI spec existed and then opened it by name, so the file that
  answered the first question need not be the one that answered the second — which is the `413` cap
  being bypassable rather than enforced. `openSync` answers both at once: absent is `ENOENT` and keeps
  its own `503`, anything else keeps its `500`, and the size is now measured on the descriptor that is
  read.

  `.env` loading inspected the path for the symlink transparency note and then read it by name, so the
  note could describe a different file from the one whose values were loaded. The note is now produced
  after the descriptor is open, and the bytes come from that descriptor.

  `sendError`'s log escaping collapsed to a single exhaustive pass over both line terminators, which is
  the same guarantee stated once instead of twice.

  No response, no log line and no loaded value changes for a file that is not being swapped underneath
  the process.

- 7489975: An internal failure now discloses the same amount over every transport.

  The Node runner replaces an `INTERNAL_ERROR`'s message with a generic one in production, and so
  does the Web runner's error builder. An exception escaping a Web handler travelled through neither:
  it reached the client through a third path that built its `Response` by hand from the error
  envelope, shipping `err.message` and `err.cause` verbatim. The same route, failing the same way,
  disclosed a connection string over one transport and `"Internal server error"` over another — the
  `rules/three-target-parity.md` "one contract, three transports" rule broken by duplication rather
  than by design.

  The rule is now stated once, in `core/contracts/client-safe-error.ts`, and all three paths ask it.
  When it redacts, `cause`, `meta` and `ext` go with the message: they exist to describe the failure,
  and the point is that this failure is not describable to the caller. The code stays, so a client
  can still branch on it.

  `proxyFetch` had the same shape in its own corner: a failed upstream `fetch` reports why it failed,
  and the reason names the upstream — host, port, sometimes credentials — which it returned to the
  caller as the `detail` of a 502. It now redacts in production too. It states the rule locally
  rather than importing it, because `services/` is a declared leaf with no intra-package dependencies
  (ADR-0001 v3); reaching across that boundary to save two lines would trade a real architectural
  regression for a cosmetic one.

  Development behaviour is deliberately unchanged everywhere: the message is what makes a framework
  debuggable, and taking it away outside production buys nothing.

- da46294: A request with no inbound `traceparent` now produces ONE trace instead of two. The HTTP span and the
  agent run each resolved the request's trace by reading the header independently, which agrees only
  while a header is present — the common request (a browser, `curl`, an uninstrumented `fetch`) sent
  none, so each side minted its own and the request reached the collector split in half. The trace is
  now resolved once per request and shared, and the run hangs under the HTTP span rather than beside
  it.
- d15f888: OTLP span attributes with a fractional value are serialized as `doubleValue` instead of `intValue`.
  `cost.usd` was the attribute this broke: it reached the collector as `{"intValue":"0.0031"}`, a
  string that is not an integer in the field reserved for integers. Integral values are unchanged.
- c4a3b4d: A `POST` carrying a JSON body reaches its `/api` route under `loopzero start`. Every such request hung
  forever — no status, no error, no timeout, the connection simply stayed open and the handler was
  never called — while `loopzero dev` answered the identical request in single-digit milliseconds.

  The agent auxiliary branch ran for every URL and built a Web `Request` from the Node one _before_
  asking whether it owned the path. That conversion wraps the Node readable with `Readable.toWeb()`,
  which drains it, and a Node stream drains once. The API branch then reached `parseJsonBody`, attached
  an `'end'` listener to a readable that had already ended, and waited for an event that cannot fire
  twice. `loopzero dev` was unaffected because its middleware matches the aux paths before it converts.

  `serveAgentAuxRoute` now takes a deferred `WebRequestSource` instead of a `Request`: it answers every
  fall-through from the URL, the method and the agent table alone, and calls `toRequest()` only on a
  path it is about to answer. The same ordering fault reached agent routes (`POST /api/agents/<name>`)
  and controller routes as a silently empty body rather than a hang; both are fixed by the same change.
  Actions (`/api/__actions/…`) were never affected — they matched their prefix before the aux branch
  ran.

  Second layer, so the next occurrence is legible rather than silent: `parseRequestBody` refuses a
  stream that has already ended, with a named `RequestBodyConsumedError` and a 500 — the framework
  drank the body, so it is not the caller's 400 to fix. A declared-empty body (`content-length: 0`)
  stays the absent body it is.

- 4f87d93: `createProductionLoader` now loads user-authored `.ts` modules through the importer that carries the
  tsx fallback, instead of calling `import()` and relying on the CLI bin having registered a global
  `tsx/esm` hook. A caller that reached it any other way — a test booting the real request handler, an
  application embedding the framework — failed with `ERR_UNKNOWN_FILE_EXTENSION`, or with
  `__filename is not defined in ES module scope`.

  Production is unchanged in cost: the importer tries the native import first, so with the hook
  registered it takes exactly the path it took before.

- b099d6d: The agent SSE response tells the path not to buffer it.

  It sent two headers, so any intermediary that buffers by default — nginx, a compressing reverse
  proxy, a CDN edge — was free to hold an entire agent run and hand the user one block at the end. The
  server streamed correctly and told nobody downstream, which breaks exactly where it is hardest to
  notice: behind someone else's proxy, in production, looking correct.

  `cache-control: no-cache` and `x-accel-buffering: no` now ship on every SSE response — the encoder,
  the thread route and the reconnect replay, which already shared one constant.

  The Vercel AI SDK, whose wire this mirrors, sends a fifth header that is deliberately not included:
  `connection: keep-alive` is hop-by-hop, Node manages keep-alive itself on HTTP/1, and on HTTP/2 Node
  drops it with `UnsupportedWarning: The provided connection header is not valid`. It would buy
  nothing on one protocol and print a warning per response on the other.

- 4205c22: `loopzero start` reads `HOST` and `PORT`, so a container built from the documented path is reachable and
  listens where its platform put it. Explicit `config.host` still wins, and `host: false` outranks the
  environment. The startup line now states the bound address instead of always printing `localhost` —
  a server bound to every interface and one bound to the loopback used to log the same thing.
- d222546: Both static-file servers now refuse to serve a file that lives outside the directory they were
  configured to serve, and each of them reads the file it checked rather than re-resolving the path.

  The traversal guards were operating on the path _string_ while the read operated on the
  _filesystem_, and a symlink is exactly the case where those two disagree. `serveStaticFile` resolved
  to absolute and compared the result against `clientDir`; `createStaticHandler` rejected `..` and `//`
  segments in the request pathname. Neither touches the disk, so an entry inside the served directory
  that pointed somewhere else passed both checks and the server returned the target's contents — any
  file the server process could open, to an unauthenticated `GET`. Serving a directory that also
  receives uploads, or unpacking an archive that carries a symlink, is enough to put one there.

  Containment is now decided by `realpath`, which asks the filesystem the question the string check
  cannot answer. Symlinks are not banned: one whose target stays inside the served tree is ordinary and
  is still served. Leaving is what is refused, and it is refused as "not here" rather than `403`, so
  the response does not confirm what exists outside. A URL that walks out with `..` still gets its
  `403`.

  The same lines carried a second defect. Each server resolved the path more than once — check the
  existence, stat the type or the size, then read the bytes — so what was checked was not necessarily
  what was served. Each now opens one descriptor and does both through it. Where a size _limit_ was
  enforced this was the limit being bypassable rather than enforced: the custom error pages
  (`MAX_ERROR_HTML_BYTES`) and the OpenAPI spec endpoint (`MAX_SPEC_BYTES`) both measured one file and
  could read another. `loopzero-http` additionally reported `content-length` from a separately sampled
  `stat.size` while the body came from its own read, so a file that changed size between the two
  produced a response whose declared length disagreed with its body; the length now comes from the
  bytes that were actually read.

  A path that stays inside its root behaves exactly as before — same status, same headers, same bytes.

- ad7078f: Every published subpath of `loopzero` resolves in dev again.

  A Vite alias whose `find` is a **string** matches by prefix, and every entry in the plugin's alias
  cascade pointed at a _file_. So `loopzero/client` → `client/index.ts` rewrote `loopzero/client/core`
  into `…/client/index.ts/core`, and the build died with `ENOTDIR`. The only way around it was to
  import the barrel instead, which pulls React into code that was written to avoid it.

  The barrels are exact-match now, and one generic rule resolves everything else under the package.
  That is the part that matters: the previous fix for this same defect enumerated the known subpaths
  and put the bare alias last, which repaired the listed ones and left every unlisted one broken. A
  list that must grow with the exports map is the mechanism that failed twice.

  Two subpaths do not mirror the source layout and stay explicit — `loopzero/react-query` (moved to a
  sibling file) and `loopzero/devtools/entry` (source carries a `/dom/` segment the dist flattens).

  Also fixed by the same change: a package merely _named_ like ours — `loopzero-anything` — was being
  rewritten by the bare prefix alias.

- fea9c59: The release gate can pass again.

  `changeset version` bumps the scaffold template's `loopzero` pin to the version the Version Packages
  PR is what publishes, so in the window between the bump and the publish every job that installs a
  scaffolded app failed on `ERR_PNPM_NO_MATCHING_VERSION`. Three of those are required checks on
  `main`, which has `enforce_admins: true` — so the release could not be merged by anyone, and the
  integration test's own failure message asked for the impossible: "publish the pending release and
  re-run", when publishing requires the merge the failing check refuses.

  Two changes. The `Scaffolded app typechecks` job scaffolds with `--skip-install`: the CLI's install
  ran BEFORE the step that points the app at this working tree, so it resolved from npm — which also
  means the job had been measuring the published package rather than this tree whenever the pin
  happened to resolve, the defect #420 reports. The root install two steps later is what actually
  links the app, so the CLI's was redundant here.

  `tests/integration/pnpm-11-compat.test.ts` now skips that window instead of failing it, with the
  pins named in the skip reason. Its subject is pnpm 11's build-approval behaviour, and a dependency
  that cannot be resolved is not that subject. The decision is a pure function in
  `scripts/unpublished-pins.ts` with six unit tests, deliberately narrow: only first-party names, and
  only a range that names exactly one version — a missing third-party package still fails, and a range
  it cannot parse is never read as missing.

- 2893c89: A run's trace no longer depends on which endpoint started it. The thread message route
  (`POST /api/agents/<name>/threads/<sessionId>/message`) dropped the incoming `traceparent`, so the
  same header produced the caller's trace on the plain POST and a freshly minted one on the thread
  route. Both endpoints now open their spans through one function, so the trace continued is the trace
  of the request that started the run — including for a follow-up queued behind an active run, which
  outlives the request that queued it.
- 7606af3: The webhook signature validators are reachable from the package.

  `handleChannelWebhook(request, path, { validators, onMessage })` takes a REQUIRED `validators` map,
  and its own docblock demonstrates `{ slack: slack({...}), telegram: telegram({...}) }` — while
  `server/webhook` re-exported none of the six providers sitting beside it. Nothing shipped: the
  published bundle carried no `providers/` file, and the string `x-telegram-bot-api-secret-token`
  appeared nowhere in `dist/`.

  So the channel-webhook seam could not be wired by a consumer at all: the parameter was required and
  no value for it existed. The framework's own test imports the providers by relative source path,
  which is why nothing noticed — it proves the function works and says nothing about whether anyone
  can call it.

  `discord`, `github`, `slack`, `stripe` and `telegram` are now exported from `loopzero/server/webhook`
  with their options types, covered by a test that failed with `expected 'undefined' to be 'function'`
  before the change. Found while writing the `loopzero-gateways` scaffold skill and failing to write
  its example (loopzero-gateways B-011).

- Updated dependencies [a896e4a]
- Updated dependencies [d9e98e0]
- Updated dependencies [da4db56]
- Updated dependencies [3762c7d]
- Updated dependencies [5f90ddd]
- Updated dependencies [c131170]
- Updated dependencies [bbdfc15]
- Updated dependencies [c8022db]
- Updated dependencies [0e9e6dc]
- Updated dependencies [4411a59]
- Updated dependencies [e29e22e]
- Updated dependencies [d4da51b]
- Updated dependencies [d222546]
- Updated dependencies [a5c6353]
- Updated dependencies [3126e58]
  - loopzero-agents@11.0.0
  - loopzero-presenter@0.8.0
  - loopzero-http@1.1.1

## 0.49.0

### Minor Changes

- Wave 0.5 of the framework-parity programme: the subsystems that shipped built, tested and unreachable are now wired, and the ones that could not be wired were deleted rather than left to look present.

  **Access control is the same decision on every transport.** A route can declare `policy`, and the Node executor, the Web executor and the in-process caller all evaluate it from one function — so a route reached from a desktop shell or a terminal gets the decision it would get from a browser. It ran no authorization at all in-process before. `requireOwner` answers "may this subject touch this record" once, where every action used to answer it alone.

  **BREAKING: `executeWebRequest` enforces CSRF unless it is explicitly turned off.** Omitting `csrfMode` used to mean no check. A route opts out per-route with `csrf: false`, which that executor now honours — the public contract had always promised it and only the Node executor delivered. See `MIGRATION.md`.

  **An agent run emits telemetry.** Spans for the run, each tool call, each human-in-the-loop pause, and the token usage and cost, read off the wire stream the agent already emits. The exporter drains on its interval and on SIGTERM instead of accumulating forever, and bounds what it holds. Production also stops discarding an incoming W3C `traceparent`, and the correlation header it falls back to is validated before it reaches the logs.

  **The cache subsystem works.** `revalidateTag`, `revalidatePath` and `updateTag` are public and threw in every application, because the engine they resolve was never initialized. It is initialized at boot, a configured `defaults` reaches it, and the `X-LoopZero-Cache` signal survives a production build.

  **Streaming SSR serves a document.** With `ssrStreaming: true` both renderers returned a bare React tree — no `<html>`, no `<head>`, no hydration data — so a streamed page loaded no stylesheet and re-fetched everything the server had just sent.

  **Routing and build output are correct.** Dynamic route precedence is compared per segment, so a request no longer reaches a generic handler past an authorization check placed on the specific route. Build-time scanners order by code unit rather than by collation, including the one that decides middleware execution order.

## 0.48.14

### Patch Changes

- `--example=<name>` no longer points at a repository that never existed. A bare name resolved against a hard-coded examples repository that returns 404 under both orgs, so the named form could only fail — by shelling out to `degit` and then printing that same dead URL as the place to browse examples. A bare name is now refused immediately, naming the form that works; `--example=https://github.com/user/repo` is unchanged.

  The theme contract is no longer re-exported from the Vite plugin. The re-export was kept "so existing importers keep working"; there are none — every consumer imports `core/contracts/loopzero-ui-theme.js` directly.

## 0.48.13

### Patch Changes

- **The server bundle no longer loads pages lazily, so SSR renders the whole document at once.**

  Pages were `React.lazy` in both builds. That is right for the browser, which downloads one page's
  JavaScript instead of all of them, and wrong for the server, which has every chunk on local disk. A
  lazy page suspends on first render regardless of caching — the `import()` settles a microtask after
  the render — so `onShellReady` flushed the layout alone and the page arrived afterwards inside a
  hidden div for a client script to move into place. Readers watched the document assemble itself:
  measured on a production site at CLS 1.12 against a 0.1 budget, with `<footer>` served ahead of
  `<article>`.

  The route manifest is now generated per environment: lazy for the browser, static imports for the
  server. Piping still happens on `onShellReady`, which React 19 requires — piping on `onAllReady`
  throws "React currently only supports piping to one writable stream" on every request. Nothing
  suspends now, so the shell IS the document. (getloopscale/loopzero#323)

## 0.48.12

### Patch Changes

- Republish of 0.48.11 with the lint fixes applied. 0.48.11 reached the registry from a working tree
  whose commit was then rejected by the pre-commit hook, so the tag and the source did not match.
  No behaviour differs between the two.

## 0.48.11

### Patch Changes

- **Route preloading never actually preloaded anything on nested routes** — on the server or the
  client. `__loopZeroPreloadMap` is keyed by absolute path (`'/docs/*'`), while `matchRoutes` reports each
  route's own `path`, which is relative to its parent (`'*'`). The `p in __loopZeroPreloadMap` filter
  therefore matched nothing for any route below the root, and the lookup failed silently: no error, no
  warning, just a preload that did nothing.

  On the client that meant the Suspense-during-hydration safeguard in `entry.ts` had never fired for a
  nested route, despite the comment describing exactly the failure it was meant to prevent. On the
  server it meant the fix released moments earlier in 0.48.10 was inert.

  The manifest now emits `__loopZeroPreloadPathsFor`, which rebuilds the absolute path by accumulating
  segments down the match chain, and both entries use it.

## 0.48.10

### Patch Changes

- **SSR no longer serves an empty shell first.** Pages are `React.lazy()` in the route manifest, and
  the server rendered without resolving those modules — so React suspended on the page component,
  `onShellReady` fired with the layout alone, and the actual page streamed afterwards inside a hidden
  div. Every reader watched the page assemble itself.

  Code-splitting earns its keep in a browser, which downloads one page's JavaScript instead of all of
  them. The server has every chunk on local disk and loads it regardless, so the suspension bought
  nothing and cost a two-phase render. The generated server entry now matches the URL against the
  routes and awaits the same `__loopZeroPreloadMap` entries the client already awaits before
  `hydrateRoot`; `React.lazy` then resolves from cache without suspending. Streaming still applies to
  genuine data-fetching Suspense.

  Measured on a production documentation site: CLS 1.12 against a 0.1 budget, largest paint at 4.8s,
  and `<article>` absent from the DOM for the first ~700ms — the served HTML placed `<footer>` ahead
  of `<article>`, so the footer was laid out and then pushed down. (getloopscale/loopzero#323)

## 0.48.9

### Patch Changes

- **`loopzero start` now applies the rate limit for every config shape the schema accepts, and can key
  buckets correctly behind a reverse proxy.** Two security fixes that had to land together.

  The server only ever built a limiter for the legacy flat `{ windowMs, max }` shape. A per-route
  config — the shape that exists so an expensive endpoint can get a tighter budget than the rest of
  the app — produced no limiter at all, and the request handler skipped limiting on every request.
  Nothing warned: the app booted clean and the config validated. Measured on the app that found it, 20
  requests against a 12-per-minute budget and 150 against a 120-per-minute one returned zero 429s. The
  correct implementation already existed in `createRouteRateLimiter`, handling both shapes, and simply
  had no caller. (getloopscale/loopzero#321)

  Rate limiting by IP also keyed on `req.socket.remoteAddress`, which behind Caddy, nginx, a load
  balancer or an ingress controller is the proxy — one bucket for the entire internet. That is worse
  than no limit: a handful of requests exhausts the budget and every other visitor is refused, so any
  single client can deny the endpoint to everybody. Rate limit config now takes `trustProxy`
  (`false` by default, `true` for one proxy, or a hop count), and resolves the client address from
  `x-forwarded-for` counting in from the right, past exactly the declared hops. It stays off by
  default because that header is client-writable, and honouring it uninvited turns the limiter into a
  one-header bypass. (getloopscale/loopzero#322)

## 0.48.8

### Patch Changes

- Inline scripts written into `index.html` now receive the per-request CSP nonce in production, not
  only in dev. The nonce differs per request while the head half of the template is computed once at
  startup, so production was serving the template's scripts unstamped and a nonce-based CSP blocked
  them.

  The visible cost fell on the standard cure for a flash of the wrong theme on load: a small
  synchronous script in `<head>` that sets the theme attribute before the first paint. Blocked, the
  page painted with the default palette and repainted once React hydrated — a white flash on every
  reload of a dark-themed site, in production only.

## 0.48.7

### Patch Changes

- The template is no longer split at a `<div id="root">` that appears inside an HTML COMMENT. A
  comment that merely documents the mount point moved the split before `</head>`, so the "head"
  half held no `</head>`, head injection quietly did nothing, and every rendered page lost its
  metadata with no error anywhere. All three split sites (dev middleware, `loopzero start`, the
  static adapter) now share `findRootDiv`, which masks comments first.

- Head hoisting now fails safe. When the metadata cannot be injected into the head, it stays in the
  body instead of being stripped from one place and added to neither — misplaced tags still work
  after hydration, deleted ones never do.

## 0.48.6

### Patch Changes

- Head hoisting now also applies to `loopzero start`, not just the dev server. 0.48.5 fixed the dev
  middleware alone, so a production build still shipped each route's metadata inside the body —
  previews worked while developing and silently did not in the deploy, which is worse than not
  working at all. (getloopscale/loopzero#319)

## 0.48.5

### Patch Changes

- A hyphenated agent name no longer generates code that cannot be parsed. `agents/ask-loopzero.ts` is
  named `ask-loopzero`, and the exported binding was emitted verbatim as `export const ask-loopzero` —
  breaking the generated `.loopzero/agents.d.ts` and the virtual `@loopzero/agents` runtime module.
  Names now become camelCase identifiers (`askLoopZero`) while the route keeps its kebab form.
  (getloopscale/loopzero#318)

- `ssr: true` hydrates again in development. The nonce for the CSP is now minted before
  `transformIndexHtml` and stamped onto the inline scripts it injects, so Vite's React refresh
  preamble is no longer blocked. Previously the page rendered and never hydrated, with a console
  error that blamed Vite. (getloopscale/loopzero#319)

- A route's `<title>`, `<meta>` and `<link>` now reach the served `<head>` under SSR, on both the
  dev server and `loopzero start`. React only hoists them in the browser after hydration, so they
  used to ship inside the body — invisible to every crawler that does not run JavaScript, which is
  every social-media unfurler. (getloopscale/loopzero#319)

- `ui.theme` accepts the themes `loopzero-ui` actually ships. It was a closed enum of
  `violet-forge | noir | paper`, two of which never existed, so the only accepted value was the
  default and every real theme name was rejected.

## 0.48.4

Broken publish — shipped unresolved pnpm `workspace:` ranges and is uninstallable through npm.
Deprecated on the registry; use 0.48.5.

## 0.48.3

### Patch Changes

- Updated dependencies [7519927]
- Updated dependencies [0513d03]
- Updated dependencies [01735c7]
- Updated dependencies [4cd49ef]
  - loopzero-agents@10.0.0

## 0.48.2

### Patch Changes

- 9af5256: `loopzero` now requires `loopzero-sdk@^4.52.1` as a peer (was `^4.49.0`).

  The old floor was already unreachable: `loopzero-agents` depends on `^4.52.1` and `loopzero` depends
  on `agents`, so no real install tree ever resolved 4.49.x. The manifest advertised a combination
  nobody tested — the exact divergence the peer-range suite exists to catch.

- Updated dependencies [299a014]
- Updated dependencies [d6a5928]
- Updated dependencies [6b15741]
- Updated dependencies [b8f47a9]
- Updated dependencies [7825605]
- Updated dependencies [c70eadb]
- Updated dependencies [339852d]
- Updated dependencies [b30fe9f]
- Updated dependencies [e7c4d28]
- Updated dependencies [b023cef]
  - loopzero-agents@9.4.0

## 0.48.1

### Patch Changes

- Updated dependencies
  - loopzero-agents@9.0.0

## 0.48.0

### Minor Changes

- M79-M86: what the framework now offers an agent product, all additive here.

  **`loopzero doctor`.** `loopzero info` answers "does my project parse?"; an agent product asks a
  different question: **what will this installation do?** Which credential, which MCP servers, which
  subagents. The hard rule: a credential is reported as `present`/`absent`/`unreadable` and **never**
  as a value (no prefix, no truncation, no length). A doctor that prints a secret is the only
  command made for support that you cannot paste into a support request.

  A **missing** `.mcp.json` is a warning (most projects do not use MCP, and failing there would make a
  healthy installation exit non-zero, and CI would learn to ignore the command); one that **exists and does not
  parse** is a failure, because the operator believes it is in effect.

  **`loopzero agent <name>` with no message enters interactive mode.** Refusing was what left the
  command-routing primitive with no production consumer, and made the first thing a
  new user runs fail with usage text, which reads as "this is broken", not as "pass an
  argument". The interactive surface is injected: importing it here would make every installation load an
  Ink runtime because of a command that most people pass a message to.

  **`resolveProvider` / `registerProvider` / `ProviderDescriptor` are no longer unreachable**
  (ADR 0041). They were marked `@public` in their own JSDoc and exported by nothing. The alternative
  (deleting the registry and removing the vendor URLs from `packages/`) was measured and rejected: the SDK does not
  own the providers' baseUrl, so the three endpoints would move into each app's config,
  breaking zero-config `loopzero dev`.

  **Agent errors join the HTTP boundary table.** A `GuardrailViolationError`, thrown
  when a prompt-injection or PII guard **blocks**, crossed as HTTP 500,
  indistinguishable from a real server failure, and retry middleware resent the blocked input.
  Now: block ⇒ 400, budget ⇒ 429, pending approval ⇒ 403.

## 0.47.0

### Minor Changes

- ed9197d: M67 — the config/trust/wiring family crosses the layered boundary, and the `loopzero-sdk` floor rises
  to `^4.49.0` to make that possible.

  **Installation-contract change.** `loopzero` and `loopzero-presenter` publish `loopzero-sdk` as a
  `peerDependency`; raising the floor means a consumer pinned below 4.49.0 will now fail peer
  resolution. Sized as a minor rather than a major because the change is additive at the API level —
  nothing is removed or renamed — but the peer floor is a real break at install time and is called out
  explicitly here rather than left for the consumer to discover.

  Six values (`foldLayers`, `verifyLayerOrdering`, `applySecurityFloor`, `resolveTrustPosture`,
  `auditEnvReachability`, `recordWiring`) and two types (`WiredEntity`, `ToolResultContentBlock`) now
  cross `loopzero-agents`. Four more arrived with the floor: `classifySessionArtifact` +
  `SessionArtifact`, `atomicWriteTempTarget`, `writableRootsFor`, `assertSecureModes`.

### Patch Changes

- Updated dependencies [762c446]
- Updated dependencies [ed9197d]
- Updated dependencies [92b962a]
  - loopzero-agents@7.5.0
  - loopzero-presenter@0.7.0

## 0.46.1

### Patch Changes

- 95b8e94: `publishConfig.provenance` is removed from the packages: it never produced an attestation and it blocked manual
  publishing (#169).

  npm refuses provenance attestation for a **private** source repository (E422), and this repo is
  private. Measured: no published version of any package here has a non-null `dist.attestations`;
  the field was aspirational since the first release.

  The cost was not only cosmetic. `provenance: true` in `publishConfig` overrides the `--no-provenance` flag and
  the `npm_config_provenance` variable, so with CI broken `loopzero` was left **with no release path
  at all**: neither automatic nor manual.

  When the repo goes public, the field comes back together with `NPM_CONFIG_PROVENANCE` and the trusted publishers.

## 0.46.0

### Minor Changes

- a6dd4c1: The `loopzero-sdk` floor is now the same across the whole monorepo: `^4.40.0` (#183).

  Three packages declared the same requirement in three ways: `loopzero-agents` required `^4.40.0` as
  a direct dependency, `loopzero` accepted `^4.0.1` in the peer, and `loopzero-presenter` accepted `>=3.5.0`,
  a whole major below.

  An app that **honored the peer** and installed, say, `loopzero-sdk@4.5.0` satisfied `loopzero` and did not
  satisfy `agents`, so the resolver installed a **second copy**. Two copies produce two
  nominally identical and structurally incompatible types, with the most confusing message in the
  ecosystem:

  ```
  SandboxBackend is not assignable to SandboxBackend
  ```

  This has already cost a consumer a debugging session.

  **No configuration that works today breaks.** Anyone already on `>= 4.40.0` is not affected; anyone
  below was already getting the double copy. The change trades a confusing type failure for a clear
  install error. What the declaration allowed and did not work, it no longer allows.

### Patch Changes

- Updated dependencies [a6dd4c1]
  - loopzero-presenter@0.5.0
  - loopzero-agents@7.3.1

## 0.45.0

### Minor Changes

- LoopZero now owns the `UIMessageStream` wire: installing `loopzero` no longer brings in `ai`.

  Schema, parser and reconstructor live in `loopzero-presenter/wire`. **The frame format does not change**:
  an ai-sdk client keeps talking to a LoopZero server, and no existing app needs to
  migrate. `ai` is no longer a `peerDependency`; anyone who declared it only because of LoopZero can remove it.

  Why **minor** and not major: nothing a consumer does stops working. Removing a peer is a
  relaxation, not a break; the types are structurally compatible (measured: the ai-sdk declarations
  have no brand), so code that still imports from `ai` keeps compiling. `loopzero-presenter` gains
  `zod` as a peer, the only new requirement, and it is at 0.x.

  Fixes that come along, all for defects that would exist in any wire parser written without
  them:

  - The terminal frame `data: [DONE]` is not JSON. Without a guard, a parser would break on the **last frame of
    every response**.
  - CRLF/CR terminators are now normalized. Without that, a proxy that rewrites them produced
    total silence: no error, no rendering.
  - A provider error mid-stream preserves the text already delivered and only then fails.

  `ai` stays as a `devDependency`: a differential test feeds the same stream to it and to our
  parser, requiring identical output variant by variant. That is what makes the reimplementation verifiable
  instead of a bet.

### Patch Changes

- Updated dependencies
  - loopzero-presenter@0.4.0
  - loopzero-agents@7.1.0

## 0.44.3

### Patch Changes

- Updated dependencies
  - loopzero-agents@7.0.0

## 0.44.2

### Patch Changes

- Updated dependencies [24c8011]
  - loopzero-agents@6.0.0

## 0.44.1

### Patch Changes

- Updated dependencies [6aa5b6d]
  - loopzero-agents@5.0.0

## 0.44.0

### Minor Changes

- f099ff9: M79: the CLI moves up to the 4.x line of `loopzero-agents`, collapsing the two copies.

  The source already declared `"loopzero-agents": "workspace:^"`; the `^0.44.6` pin existed only in the
  published package, because the CLI had not been republished since `agents` moved to the 4.x line. The skew of four
  majors of the same package inside one process was **publishing lag**, not architectural
  coupling.

  The recorded reason for not doing this had been obsolete for several milestones: a comment in the
  consumer claimed the CLI used the free function `agent()` removed in M57, and that the second
  copy was therefore "unavoidable". It does not use it: zero calls in the source, only one mention in a comment.
  `tests/unit/cli-agents-line.test.ts` is the missing oracle, with a counter-proof so it does not pass
  vacuously.

  Ships alongside `loopzero-agents@4.19.0`, where the three `loopzero-sdk*` stopped being `peerDependencies` and
  became `dependencies`; peer stays only for what is genuinely replaceable (`zod`, `ai`,
  `loopzero-http`).

### Patch Changes

- Updated dependencies [9aea11c]
  - loopzero-agents@4.25.0

## 0.43.12

### Patch Changes

- Updated dependencies [fcd1536]
  - loopzero-agents@4.0.0

## 0.43.11

### Patch Changes

- Updated dependencies [96c0b05]
  - loopzero-agents@2.0.0

## 0.43.10

### Patch Changes

- Updated dependencies [b77cf03]
  - loopzero-agents@1.0.0
  - loopzero-http@1.0.0

## 0.43.9

### Patch Changes

- Updated dependencies [5793ec1]
  - loopzero-agents@0.47.0

## 0.43.8

### Patch Changes

- Updated dependencies [70a4daa]
  - loopzero-agents@0.45.0

## 0.43.4

### Patch Changes

- 95bc32e: M35 (multimodal) — `streamAgentTurnInProcess` (the in-process agent-turn seam the TUI runs on) now accepts an optional `images` field on its input and threads it to `streamAgentUIMessages`, so an image sent from the composer reaches `agent.send({ text, images })`. Absent ⇒ the string turn is byte-unchanged (back-compat). Requires `loopzero-agents` >= 0.44.5.

## 0.43.2

### Patch Changes

- 6bcfafa: Surface in-process agent stream errors in the unified client. A provider failure (401/429/5xx) arrives as a `{ type: 'error', errorText }` chunk rather than a thrown rejection; `consumeChunkStream` now captures it via `readUIMessageStream`'s `onError` + `terminateOnError` and rethrows, so `AgentClient`/`useAgent` settle to `status: 'error'` with `error.message` set instead of silently ending in `'done'`. This makes a failed turn visible (e.g. the scaffold's `<Notice variant="error">` renders) instead of leaving a dead UI. The stale-drive abort path is covered so an aborted turn's error chunk never clobbers a newer live turn. Fixes #136.

## 0.43.1

### Patch Changes

- Updated dependencies [d398561]
  - loopzero-agents@0.43.0

## 0.43.0

### Minor Changes

- Ecosystem integration guarantee for the `loopzero-sdk` seam (M48) — the load-bearing seam (the SDK is the only agent runtime) is now drift-guaranteed to the same FAANG-grade posture as the `loopzero-ui` and LoopScaleCloud seams.

  - **Tool handlers now see `ctx.threadId` (the run's session identity, #119) and `ctx.messages` (the turn transcript, SE12).** The local `CustomTool` type mirror is synced to the SDK and kept in sync by a `.test-d.ts` type gate, so a future SDK `ctx` change fails `tsc` instead of drifting silently — a stateful tool can scope state per session instead of leaking it.
  - **`loopzero start` fails fast when the installed `loopzero-sdk` is incompatible** — a typed `SdkIncompatibleError` (found-vs-required) at boot, instead of only a per-request error. An api-only app with no SDK installed still boots (the SDK is an optional peer).
  - **Closed the SDK-family peer ranges** (`loopzero-sdk-tools` `>=0.11.0` → `^0.11.0`) and added a consumer + producer contract test plus a version-drift guard so a breaking SDK change is caught in CI or at publish, never in production.

  No action needed for apps already on `loopzero-sdk ^4.0.1`.

### Patch Changes

- Updated dependencies
  - loopzero-agents@0.42.0

## 0.42.0

### Minor Changes

- Adopt `loopzero-sdk@^4.0.1`. Agent conversation history now persists **automatically** via the SDK's native Claude-shaped `.jsonl` transcript — no storage adapter to wire. The framework roots each app's transcript under `<projectRoot>/.data/agent-sessions` (git-ignore `.data/`).

  **Breaking:** the pluggable conversation-storage surface is removed (SDK 4.0 no longer ships it). `AgentBuilder.conversationStorage()` and the `@Conversation` decorator are gone. Apps that passed a storage adapter should delete that wiring — persistence is on by default. Sessions still thread by `sessionId` for resume.

### Patch Changes

- Updated dependencies
  - loopzero-agents@0.41.0

## 0.41.0

### Minor Changes

- 2cfc717: Opt into `.loopzero/` file-based config with `.settingSources([...])`.

  A code-created agent can now discover its skills, subagents, hooks, MCP servers, context, and cron jobs from files under `.loopzero/` — config-as-git. Add `.settingSources(['project'])` to the `agent()` builder and the framework wires the SDK's `local.settingSources` + the app-root `cwd`, so the SDK discovers `<cwd>/.loopzero/` (and `~/.loopzero/` with `'user'`).

  ```ts
  export default agent()
    .model('openai/gpt-4o-mini')
    .system(BASE_INSTRUCTIONS)
    .settingSources(['project']) // ← discover .loopzero/ from the app root
    .build()
  ```

  - `.settingSources([...])` is an Axis-A "SWAP" value (per the `agent-dynamic-config` blueprint): an explicit, non-empty list wins; `[]` is treated as unset; an agent that declares inline `.skills()` still falls back to `['project']` (back-compat). Discovery is now **decoupled from inline skills** — an agent can use `.loopzero/hooks.json` / `mcp.json` / subagents / context with no inline skill.
  - The app-root `cwd` is the **framework-resolved project root** threaded through `mountAgent`, NOT `process.cwd()` (which is not guaranteed to be the app root) — so discovery reliably points at `<app>/.loopzero/`.
  - The SDK owns discovery + execution (skill loading, hook shell execution, MCP launch); loopzero only wires `local.settingSources` + `cwd` (G2 / ADR-0040 — no runtime reimplementation).
  - **Security:** enabling `'project'` enables shell-executing hooks from `.loopzero/hooks.json`. This is opt-in because `.loopzero/` is your own repo (informed consent).

  Verified end-to-end in a real browser: a showcase agent with `.settingSources(['project'])` discovered a `.loopzero/skills/` skill and listed it alongside its inline skill.

### Patch Changes

- Updated dependencies [2cfc717]
  - loopzero-agents@0.40.0

## 0.40.0

### Minor Changes

- f61b77f: Adopt `loopzero-sdk@3.x` (SE36 uniform `X.create()` API).

  SDK v3.0 removed the standalone factory functions in favor of static `X.create()` namespace methods. The `loopzero-agents` bridge now binds the new names — `Tool.create` (was `defineTool`), `SkillReadTool.create` (was `defineSkillReadTool`), `Retry.create` (was `withRetry`) — and the scaffold's code-defined skill uses `Skill.create` (was `createSkill`). While migrating, the tool-handler wrapper (`withRunContext`) was fixed to forward the **full** tool `ctx` — the SE12 `messages` transcript projection was being dropped, which would have silently broken a tool that reads the turn transcript; the handler types now track the SDK's canonical `CustomTool['handler']` instead of a hand-maintained duplicate.

  **Breaking (peer requirement):** `loopzero` and `loopzero-agents` now require `loopzero-sdk >= 3.5.0` (and `loopzero-sdk-tools >= 0.9.1`, the SE36-migrated build). Apps on `loopzero-sdk@2.x` must upgrade — run `npx loopzero-codemod-sdk-3-0 --write` to migrate app code that calls the old factories directly.

### Patch Changes

- Updated dependencies [f61b77f]
  - loopzero-agents@0.39.0

## 0.39.1

### Patch Changes

- 083ad1e: Fix `ReferenceError: agentHandle is not defined` in the browser when binding an agent by handle (`import { chat } from '@loopzero/agents'; useAgent(chat)`).

  The generated runtime `@loopzero/agents` module re-exported `agentHandle` (`export { useAgent, agentHandle } from 'loopzero/client'`) and then called it — but `export { x } from '…'` re-exports the name without creating a local binding, so `agentHandle('/api/agents/chat')` threw at module evaluation and the whole chat surface fell into the error boundary. `agentHandle` is now `import`ed (a local binding) and only `useAgent` is re-exported. Regression-guarded by a unit test over the extracted `generateAgentsRuntimeModule`, and verified end-to-end in a real browser (message → streamed agent reply). Shipped in `loopzero@0.39.0` (M47); fixed here.

## 0.39.0

### Minor Changes

- acdf585: `@Expose` decorator — make an agent's exposure visible in one code review (M47, ADR-0059).

  Put a `@Controller('/api/agents')` class with `@Expose(chatAgent, { csrf: true })` (+ `@UseGuards(...)`) next to your other controllers, and a reviewer sees in one file WHAT the agent is (`chatAgent`, built separately in `agents/chat.ts`), WHERE it's served (`POST /api/agents/chat`), and its security. The agent stays built separately; the exposure is explicit and opt-in — the zero-config `agents/*.ts` convention is unchanged.

  On the frontend, `import { chat } from '@loopzero/agents'; useAgent(chat)` binds with **no magic string and no duplicated input type**: the path comes from the generated typed handle and `send` is inferred from the agent's `.input()` (cmd-click `chat` → `agents/chat.ts`). The same handle drives every surface — web `useAgent(chat)`, terminal `useAgent(chat.inProcess(run))`, desktop `createAgentClient(chat.channel(source))`.

  - `loopzero-http` gains the `Expose` decorator + `ExposeOptions`/`ExposeEntry` types, the `WalkResult.agent` field, a `serveAgent` seam on `createDecoratorHandler` (http stays agent-runtime agnostic), and `@UseGuards` widened to a `PropertyDecorator` (per-agent auth on the `@Expose` property).
  - `loopzero` gains `AgentHandle` / `agentHandle` in `loopzero/client`, a `useAgent(handle)` overload, and codegen that emits one typed handle per agent.
  - One runtime under it all (`mountAgent`): `@Expose`, `@Agent`, and the file convention are authoring surfaces, not competing paths (a grep gate proves no parallel agent streamer ships).

### Patch Changes

- Updated dependencies [acdf585]
  - loopzero-http@0.7.0

## 0.38.0

### Minor Changes

- c8ceb5e: `useAgent` now exposes the whole conversation as `thread`, not just the current turn (M46, #125, ADR-0058).

  The client store (`loopzero/client/core`) accumulates a surface-agnostic `thread: UIMessage[]` — committed turns + the current user message + the in-flight streaming assistant — with stable message ids, committed exactly once, cleared only by `reset()`. Render `const { thread } = useAgent(...)` (or `createAgentClient(...).getState().thread` from the React-free core) instead of hand-rolling a transcript from per-turn `messages`. Same shape on web, desktop (Tauri) and TUI.

  - Per-turn `messages` keeps its exact back-compat semantics — `thread` is purely additive; existing call sites are untouched.
  - The `@loopzero/agents` codegen types `thread` automatically (it emits the `UseAgentReturn` interface name).
  - An errored or aborted turn is dropped rather than corrupting committed history; stale (aborted) drives never append.
  - **create-loopzero:** the scaffolded web, TUI, and desktop apps now render `useAgent().thread` directly — the ~88-line hand-rolled transcript (local history + commit-once effect + inflight-merge) is gone from all three surface templates.

- 55afcec: Decorator controllers now reach parity with file-based `route()` inside a loopzero app (#122).

  Put a `@Controller` class in `server/controllers/*.controller.ts` and in `loopzero dev` its routes are **served** alongside file-based routes — sharing CSRF, security headers, CORS, rate-limit, and plugins — and **typed** in `@loopzero/client` as `client.<ns>.<method>()` with the response type inferred from the handler and `:id` params typed from the route pattern. File-based routes take precedence; a controller only answers paths they miss.

  - File-based routes, the deploy manifest, and the routes-only typed client are unchanged (the swc transform is a strict no-op outside `controllers/`; controllers stay out of `generateManifest`).
  - Request `@Body`/`@Query` types are `unknown` for now — parameter decorators are invisible to the type system (#124); runtime `@Body` Zod validation is unaffected.
  - Production `loopzero start` serving of controllers is tracked separately (#123).
  - `loopzero-http` gains `transformControllerSource`, `createDecoratorHandler`, `isControllerClass`, `loadControllerWithSwc`, `loadControllersFromGlob` + supporting types so the framework reuses http's swc + dispatch rather than duplicating them.

### Patch Changes

- Updated dependencies [55afcec]
  - loopzero-http@0.6.0

## 0.37.0

### Minor Changes

- a3cf6e8: Plugin hooks now receive a Web `Request` as `ctx.request` in every runtime (#119, ADR-0056). Previously the
  Node server (`loopzero dev` / `loopzero start`) passed plugin `onRequest` / `preHandler` / `onResponse` /
  `onError` hooks a Node `IncomingMessage`, while the edge adapters passed a Web `Request` — so a hook reading
  `ctx.request.headers.get(...)` worked on the edge but threw on Node (and vice versa for `.headers[...]`).
  `PluginContext.request` is now typed `Request` and built once per request from the `IncomingMessage`
  (headers/URL/method; the body is read by the handler via `ctx.body`). Sibling of the #117 route-handler fix.

  **Migration (breaking type change):** a plugin hook that read `ctx.request` as a Node `IncomingMessage`
  (`.socket`, `.rawHeaders`, `.on('data')`, `.headers[name]`) must switch to the Web `Request` API
  (`ctx.request.headers.get(name)`, `ctx.request.url`, `ctx.request.method`). An audit of the first-party
  plugins found no hooks affected.

## 0.36.1

### Patch Changes

- fc3cc06: Fix (#117): route handlers now receive a Web `Request` as `ctx.request` in the Node server (dev + `loopzero start`),
  matching the public `request: Request` handler type and ADR-0028 R3a. Previously the Node executor leaked
  the raw `IncomingMessage`, so any Web-standard use of `ctx.request` — e.g. `ctx.request.headers.get(...)` or
  `createSessionManagerWeb.getSession(ctx.request)` — threw `request.headers.get is not a function` at runtime
  even though it type-checked. This made the framework's own Web session primitive unusable from a handler in
  the Node server. The handler request carries method + URL + headers (the request body remains available via
  the typed `ctx.body`, since the Node stream is already parsed before the handler runs).

## 0.36.0

### Patch Changes

- Bump the `loopzero-agents` floor to `^0.38.0` — the runtime auto-wires the `skill_read` tool for agents
  that declare inline skills via `.skills([...])`. No loopzero API change.

## 0.35.0

### Patch Changes

- Bump the `loopzero-agents` floor to `^0.37.0` so the framework compiles agents that declare inline
  `createSkill` skills via `.skills([...])`. loopzero's own code is unchanged, but the compile path
  (`compileAgentModule` → `compileAgentDefinition`) must be the version that splits a mixed skills list
  into `skills.enabled` + `skills.inline`; an older `loopzero-agents` would mis-map an inline object into
  `enabled`. No app-facing API change.

## 0.34.0

### Minor Changes

- **`loopzero generate schedule` now emits the framework-native `defineCron`, discovered from
  `agents/schedules/`.** The previous template used the SDK's programmatic `Cron.create` (needs a manual
  `Cron.start()`, no deploy integration). The generated schedule is now
  `export default defineCron(name, { schedule, handler })` — auto-discovered by `loopzero build` and
  translated to the deploy target's native cron (Vercel/Cloudflare/AWS). The build-time cron scanner now
  walks BOTH `server/crons/` (backend trigger) and `agents/schedules/` (scheduled agent run, kept in the
  agent domain) via the new `scanCronDirs([...])`, with a unified duplicate-name guard across both homes.
  A scheduled agent run stays in the agent domain AND is a first-class framework cron.

## 0.33.0

### Minor Changes

- **Capability generators now live in the agent domain and connect to the agent.** `loopzero generate
workflow|eval|sandbox|schedule|memory <name>` emits under `agents/<capability>/` (not the app root) —
  these are facets of the agent domain, not standalone top-level concerns. The folder-semantic scanner
  now also skips `agents/{workflows,evals,memory}` (it already skipped `sandbox`/`schedules`), so none
  become phantom routes. The emitted examples are wired to the agent: `sandbox` is a `tool()` you add
  with `.tool(...)`; `memory` shows `.conversationStorage(...)` (new in `loopzero-agents@0.36.0`);
  `eval`/`schedule` mirror the agent's model + system prompt; `workflow` documents `agentStep`.

## 0.32.0

### Minor Changes

- **Capability generators.** `loopzero generate <capability> <name>` now scaffolds a minimal, runnable
  example of five SDK capabilities — `workflow`, `eval`, `sandbox`, `schedule`, `memory` — alongside the
  existing `route`/`action`/`page`/`ws`/`controller`/`agent`/`toolbox`/`resource` kinds. Each emitted file
  type-checks against `loopzero-sdk`; `workflow` and `sandbox` run standalone. Learn the API by reading real
  code (`rails g` style) instead of hunting docs.

## 0.30.0

### Minor Changes

- de88047: **M44 — standalone typed agent client-SDK (no React) over the same store.**

  Consume an agent from a node script, a CLI, a test, or a non-React UI — the same seam, no React in your
  bundle. `createAgentClient(transport, { context? })` (from the new React-FREE entry `loopzero/client/core`)
  returns a plain handle over the framework-agnostic `AgentClient` store: `send` / `abort` / `reset` /
  `approve` / `reconnect` / `subscribe` / `getState`, plus an ergonomic `stream(input): AsyncIterable<UIMessage>`
  that yields the assistant message as it streams (the last value is the final result; a failed turn rejects
  the iterator). It drives ANY transport (`HttpTransport` over node fetch, `InProcessTransport`,
  `ChannelTransport`) and supports the M43 per-request `context`. `loopzero/client/core` imports no React
  (verified by an import-graph test); `loopzero/client` also re-exports `createAgentClient` for React apps'
  convenience. No new store (wraps the existing `AgentClient` — G12), no runtime change (G2). Completes the
  loopzero↔sdk DX track (M41 web+TUI, M42 Tauri, M43 context, M44 standalone). ADR-0053.

## 0.29.0

### Minor Changes

- fe62624: **M43 — request-context / auth parity across every transport.**

  Attach per-request context — an auth token, a tenant id, a provider selection — once on `useAgent`, and
  it reaches EVERY transport uniformly. `useAgent(pathOrTransport, { context })` accepts a `RequestContext`
  (`{ headers?, metadata? }`) or a resolver evaluated on every send/reconnect (so a rotating JWT is never
  stale — reuses M41's live-ref pattern). Each transport maps context to its native mechanism:
  `HttpTransport` → `context.headers` become request headers; `InProcessTransport` → `context.metadata` is
  forwarded to the runner as `InProcessRunInput.context`; `ChannelTransport` → `context.metadata` is
  forwarded to the injected `start(turn)` as `turn.context`. Threaded through the seam's existing
  `ChatRequestOptions` (`headers`/`metadata`) — no new channel. Context stops at the transport boundary
  (never enters the SDK runtime — G2). Calls without `context` behave exactly as before (back-compat).
  ADR-0052.

## 0.28.0

### Minor Changes

- 8bdfd8c: **M42 — Tauri desktop on the unified client: `ChannelTransport` (push) + reconnect parity.**

  The Tauri desktop webview now consumes agents through the SAME `useAgent` as web + terminal. Ships
  `ChannelTransport` — a `ChatTransport<UIMessage>` (the M41 seam) over an INJECTED Tauri-`Channel`-shaped
  push source (`{ start(turn, { onLine, onClose, onError }), settle? }`), so core imports no `@tauri-apps/*`
  and the transport is unit-tested with a fake. `sendMessages` bridges pushed JSONL `UIMessageChunk` lines
  into a `ReadableStream` (a malformed line is skipped, never fatal); `abortSignal` tears down the source;
  `reconnectToStream` returns `null` — the honest parity for a single-process push surface (the M36 sidecar
  runs the turn directly; durable `runId` reconnect stays web-only, M37); `approve` routes to the injected
  `settle`. `useAgent(channelTransport)` drives the desktop webview with the same return shape — no bespoke
  `channel.onmessage` reader. The shared `extractLastUserText` helper is factored out (DRY across the
  in-process + channel transports). Runtime/definition/compile untouched (G2). ADR-0051.

## 0.27.0

### Minor Changes

- 069df66: **M41 — Unified typed agent client on the AI SDK `ChatTransport` seam (web + TUI).**

  `useAgent` is now ONE hook over one seam, driving the agent identically on every surface. It adopts the
  AI SDK's `ChatTransport` (already a peer dependency) as the transport interface and ships two
  implementations: `HttpTransport` (web — wraps the existing `POST /api/agents/<name>` UIMessageStream SSE,
  the `x-loopzero-run-id` header, and the M37 durable reconnect endpoint, byte-identical to before) and
  `InProcessTransport` (terminal/desktop — wraps `streamAgentTurnInProcess`; `reconnectToStream` → `null`,
  mirroring the AI SDK's `DirectChatTransport`). `useAgent(pathOrTransport)` drives both: pass a path string
  (web, wrapped in `HttpTransport`) or an `AgentTransport` (the TUI passes an `InProcessTransport`). The
  hook's logic lives in a framework-agnostic `AgentClient` store bound via React's native
  `useSyncExternalStore` — no new dependency.

  The return shape gains two additive methods (existing call sites keep working): `approve(id, decision)`
  settles a paused HITL approval via the transport's HITL path (HTTP `POST /approve/<id>` for web; the
  inline callback in-process), and `reconnect()` resumes an interrupted stream (M37 for web; a no-op
  in-process). The generated `@loopzero/agents` client keeps the name-typed `useAgent<K>(name)` overload and
  adds a `useAgent(transport)` overload. Runtime, agent definition, and compile are untouched (client /
  boundary only — G2). Foundation of the loopzero↔sdk integration DX track: M42 (Tauri `ChannelTransport` +
  reconnect parity), M43 (request-context/auth parity), M44 (standalone typed client-SDK) build on the same
  seam. See ADR-0050.

## 0.24.0

### Minor Changes

- **M37 — resumable / reconnectable agent streams (durable transport over SSE).**

  The durable-transport half of Mastra-style durable agents, over the existing `agents/*.ts → SSE` surface. Every agent run now carries a stable transport `runId` in the `x-loopzero-run-id` response header, and each SSE frame gains a monotonic `id:` line. A new `GET /api/agents/<name>/runs/<runId>/stream` endpoint replays the frames a dropped client missed (via SSE-native `Last-Event-ID`) then follows the live tail — so a client can reconnect, or a second client observe a run a first started, without missing chunks. Frames are buffered in a per-run `RunEventCache` (in-memory default; a persistent backend plugs in behind the interface — no broker in core); the atomic `attach()` guarantees no gap / no dup across the reconnect boundary. Transport-only (ADR-0046): wraps `streamAgentUIMessages`, never a new loop — the agent loop + suspend/resume stay in `loopzero-sdk`. `untilIdle` + a shipped persistent cache backend are named follow-ups.

## 0.23.1

### Patch Changes

- Republish fix: 0.23.0 was accidentally published with an unresolved `loopzero-agents: workspace:^` dependency (npm publish does not rewrite the pnpm workspace protocol; #92 regression). 0.23.1 is published via `pnpm publish`, which rewrites it to a real version range. 0.23.0 is deprecated on npm.

## 0.23.0

### Minor Changes

- 0e01bc6: M35 — TUI terminal-only in-process surface (Model A).

  - `loopzero/server` exports `streamAgentTurnInProcess(mod, apiKey, { message, awaitApproval? })`: run an
    agent turn in a SINGLE process — no HTTP loopback, no port, no CSRF — reusing `compileAgentModule` +
    `streamAgentUIMessages` (zero runtime reimplementation, G2). HITL is resolved INLINE via a caller
    `awaitApproval` callback (the Claude Code / Codex single-process shape); a gated agent run without a
    resolver throws `InProcessApprovalRequiredError` (fail-closed — the #99 lesson). Parity with the HTTP
    mount is by construction: both call the same `streamAgentUIMessages`.
  - `loopzero-agents` now publicly exports the `HitlDecision` type — the settled approval decision an
    `awaitApproval` resolver may return (bare boolean OR `{ approved, reason?, payload? }`).

### Patch Changes

- Updated dependencies [0e01bc6]
  - loopzero-agents@0.35.0

## 0.22.1

### Patch Changes

- Security: MCP `tools/call` no longer bypasses HITL approval (#99). A tool gated by `.approval()` /
  `@HumanInTheLoop` was executed unguarded when invoked via MCP `tools/call`; now `callTool` receives
  `compiled.hitl` and refuses a gated tool with an `isError` result before invoking the handler
  (fail-closed). Non-gated tools are unaffected.

## 0.16.0

### Minor Changes

- eb1b70e: Agent capabilities batch M9–M17.

  - **M9 Guardrails** — `defineAgent({ guardrails })`: input/output guards at the boundary (`promptInjectionDetector`, `piiDetector`, `unicodeNormalizer`, `costGuard`, `outputModeration`), input applied fail-fast, output moderated before reaching the client.
  - **M10 Lifecycle hooks** — `createToolHooksPlugin({ beforeToolCall, afterToolCall, beforeLLMCall, afterLLMCall })` over the SDK's native tool/LLM hooks.
  - **M11 Conversation scoping** — `deriveConversationId`/`parseConversationId` for collision-safe `{resource, thread}` isolation.
  - **M12 Delegation hooks** — `onDelegationStart`/`onDelegationComplete` on `delegate()` (+ abortSignal, docs).
  - **M13 Per-request skills resolver** — `defineAgent({ skills: (ctx) => string[] })` resolved against the run-context at mount.
  - **M14 HITL surface** — `defineAgent({ approvals })`, `GET /api/agents/:name/approvals`, `toolName` forwarded to the registry.
  - **M15 A2A** — `buildAgentCard` + served at `/.well-known/<name>/agent-card.json`; `createA2ATool` client with auth.
  - **M16 MCP** — `buildMcpToolDescriptors`/`mcpServerInfo` + served at `POST /api/agents/<name>/mcp` (JSON-RPC).
  - **M17 ACP** — `AcpMessageDecoder`/`encodeAcpMessage` framing, `AcpClient`, and `createACPTool` + `NodeAcpTransport` (subprocess) with a required `onPermissionRequest` gate.

  Governance: ADR-0040 (runtime-vs-home boundary).

### Patch Changes

- Updated dependencies [eb1b70e]
  - loopzero-agents@0.31.0

## 0.15.2

### Patch Changes

- 3a812f2: Fix: a fresh `npx create-loopzero` failed `npm install` with an `loopzero-ui` peer `ERESOLVE`. `loopzero`'s optional `loopzero-ui` peer range (`^0.14.0 || ^0.18.0 || ^0.19.0`) did not include the published stable major `loopzero-ui@1.0.0` that the default template pins (`^1.0.0`). npm is strict on optional-peer conflicts (pnpm only warns, which is why the M6 pnpm dogfood missed it). The peer range now includes `^1.0.0`. Proven end-to-end: a fresh scaffold installs (0 vulnerabilities) and `loopzero build` succeeds. Regression-guarded by the `loopzero-ui` peer-range tests.

## 0.15.1

### Patch Changes

- 2302dcb: M6 dogfood fixes — two real V1 bugs surfaced by a live `npx create-loopzero` run.

  - **Tool calls crashed** (`TypeError: ... reading 'def'`): `buildSdkTools` re-ran `defineAgentTool`'s
    already-lowered JSON-Schema tool through the SDK's `defineTool` (which expects a live Zod schema).
    It now routes by `inputSchema` shape — Zod schema → `defineTool`; already-SDK-ready `CustomTool`
    (JSON-Schema `inputSchema`) → forwarded raw. Regression test + confirmed minimal repro.
  - **Fresh scaffold failed to start** (`ERR_PACKAGE_PATH_NOT_EXPORTED` on `loopzero-sdk/compaction`):
    the default template pinned `loopzero-sdk@^1.1.0`, below the `loopzero-agents@0.30.0` peer floor
    (`>= 2.13.0`). Bumped the template + fixture pins to `^2.13.0`.

- Updated dependencies [2302dcb]
  - loopzero-agents@0.30.1

## 0.15.0

### Minor Changes

- 604bca9: Cohesive agent harness (M4, Eixo C) — make the shipped-but-dead `@HumanInTheLoop` + `@Checkpoint`
  decorators functional as an adapter over `loopzero-sdk`, with no parallel runtime (ADR 0038).

  - **`@HumanInTheLoop`** now pauses the run before a gated tool: the stream emits the ai-sdk-native
    `tool-approval-request` chunk and the run stays paused (the SDK's own awaited `pre_tool_call`
    hook) until `POST /api/agents/<name>/approve/<approvalId>` resolves it — approve runs the tool,
    deny/timeout surfaces the denial and the run continues.
  - **`@Checkpoint({ storage: 'filesystem' })`** emits a transient `data-checkpoint` part and selects
    the SDK's durable `FileSystemConversationStorage`, so a same-session follow-up request resumes.
  - The M2 file convention gathers a class agent's `@Mixin` toolboxes so a gated tool actually gates
    through the endpoint. `loopzero-agents` adds `createHitlPlugin`; `loopzero` adds the approve route
    - in-process approval registry. Additive — the M2 surface is unchanged.

- 55d11ca: Terminal harness (M5, Eixo D) — run a local agent in the terminal, reusing the M4 harness with a
  Node-stdlib render surface (no new runtime, no TUI dependency; ADR 0039).

  - `loopzero agent <name> "<message>"` scans `agents/<name>.ts`, compiles it via the M4
    `compileAgentModule` (through the framework's own Vite transpile), and runs it through
    `streamAgentUIMessages` — rendering streaming text, tool cards, a checkpoint notice, and errors to
    the terminal.
  - A `@HumanInTheLoop`-gated tool prompts `Approve <tool>? (y/N)` inline and resolves the SAME
    in-process approval registry the web approve-route uses (single-process CLI = the registry
    singleton's exact fit). A non-interactive terminal auto-denies (fail-safe).
  - New: `renderAgentStreamToTerminal` + `promptTerminalApproval` + `runAgentInTerminal` (injectable
    I/O for testability). Additive — the M2/M4 surface is unchanged.
  - `loopzero agent` loads `.env` before resolving the provider key (parity with `loopzero dev`), exits
    non-zero when the run ends in an error, and the approval prompt shares the gated tool's
    `@HumanInTheLoop` timeout so it can never hang the CLI after the run has settled.

### Patch Changes

- Updated dependencies [604bca9]
  - loopzero-agents@0.30.0

## 0.14.0

### Minor Changes

- 7a03feb: BREAKING — remove the pre-M2 proprietary agent surface (M3 clean break, no compat layer). Pre-1.0 convention: a breaking change rides a MINOR bump (0.13.0 → 0.14.0) until the deliberate 1.0 stability milestone — see the ROADMAP 1.0 stability lock. This is NOT the 1.0 release.

  Deleted: the `AgentEvent` SSE protocol (`loopzero/core/contracts` `AgentEvent` + variants), the server producers `defineAgentEndpoint` / `streamAgentRun` / `createConversationHistory` (and the `loopzero/server/agent` subpath export, removed entirely), and the client cluster `useAgentStream` / `deriveLiveText` / `deriveError` / `consumeAgentStream` / `parseSSEChunk` / `useAgentToolCards` / `foldAgentToolCards` / `defaultResolveEnvelope` (`loopzero/client`).

  Use the M2 surface (shipped in 0.13.0): create a top-level `agents/<name>.ts` that `export default defineAgent({ input, model, system, tools })` (from `loopzero-agents`) — auto-served at `POST /api/agents/<name>` on the ai-sdk `UIMessageStream` wire — and consume it with `useAgent` / `consumeUIMessageStream` (`loopzero/client`). `defineAgentTool`, `provider-resolver`, and the `@Agent` decorator are unchanged.

  Migration guide: `docs/migration/0.13-to-0.14-agent-surface.md`.

## 0.13.0

### Minor Changes

- a1182ae: Ship an agent by writing one file — the zero-config `agents/<name>.ts` convention (loopzero-ai-first M2, Eixo B).

  Create a top-level `agents/support.ts` that default-exports `defineAgent({ input, model, system, tools })` and LoopZero auto-serves `POST /api/agents/support` at both `loopzero dev` and the built server — streaming the M0/M1 canonical `UIMessageStream`. On the client, `import { useAgent } from '@loopzero/agents'` gives a typed React hook: `useAgent('support').send(input)` where `input` is inferred end-to-end from the agent's Zod schema via the generated `.loopzero/agents.d.ts` — zero manual type wiring. The hook reconstructs the streamed assistant messages with the `ai` package's own `readUIMessageStream` (the exact reader `@ai-sdk/react`'s `useChat` runs — no reinvented parser); `loopzero/client` also exports the pure `consumeUIMessageStream` and the base `useAgent(path)`.

  `loopzero-agents` gains `defineAgent` — the canonical zero-config surface (ADR 0037) — a pure normalizer to the same SDK-ready shape the `@Agent` class decorator produces, so both surfaces converge on one runtime (`loopzero-sdk` stays the sole agent runtime). New exports: `defineAgent`, `compileAgentModule`, `streamAgentUIMessages`, `AgentDefinitionError`, `InferAgentInput`.

  The build scans a top-level `agents/` directory and records each agent in the manifest; dev and prod mount through a single shared `mountAgent` point so they never drift. The request body accepts both the `useChat` shape (`{ messages }`) and a simple `{ message }`. Agent endpoints enforce CSRF (the `X-LoopZero-Action` header + Origin match, strict by default) at the same mode as routes/actions — a cross-origin POST that would spend LLM tokens is rejected with 403 before it reaches the SDK. A non-agent file or an unknown route fails fast with a typed error. `/api/agents/` is a reserved prefix (a manual route there is shadowed by design, like `/api/__actions/`).

  Agents live in a top-level `agents/` (sibling of `server/`) per the LOCKED naming decision (ADR 0037). Non-breaking: additive API on both packages; the existing route/action/ws scanners still ignore `agents/`.

### Patch Changes

- Updated dependencies [a1182ae]
  - loopzero-agents@0.29.0

## 0.12.1

### Patch Changes

- 2ddfab9: Fix the coordinated-release frozen-lockfile catch-22 (#64): `packages/loopzero` now consumes `loopzero-agents` and `loopzero-http` via `workspace:^` instead of published-version ranges. pnpm resolves the local package in dev (the lockfile no longer churns on a same-release version bump) and converts `workspace:^` to the identical `^X.Y.Z` range at publish time — the published manifest is byte-identical, so no consumer-visible change. Matches the existing `loopzero-agents → loopzero-http = workspace:*` pattern.
- Updated dependencies [2ddfab9]
  - loopzero-agents@0.28.0

## 0.12.0

### Minor Changes

- 403fdd7: A loopzero agent's text stream now speaks the Vercel AI SDK `UIMessageStream` protocol, so `@ai-sdk/react`'s `useChat` renders it with no custom adapter (loopzero-ai-first M0 walking skeleton).

  `loopzero-agents` adds `translateToUIMessageStream(events, { textId })` — a pure mapping of the agent text stream to ai-sdk `UIMessageChunk`s (`start → text-start → text-delta* → text-end → finish`), surfacing an upstream stream error as an ai-sdk `error` chunk before a graceful `finish` (never swallowed, never thrown past the boundary). `loopzero/server/define` adds `uiMessageStreamResponse(chunks)`, which serializes them to an SSE `Response` on the exact wire `useChat` parses (`x-vercel-ai-ui-message-stream: v1` header + `data: [DONE]` terminal). `ai` is an optional `peerDependency` (with a devDependency for local build/tests) — zero runtime weight on the agent path; `loopzero-sdk` stays the sole runtime. Additive and backward-compatible: the existing `AgentEvent` SSE path is untouched (its removal is the M3 clean break).

### Patch Changes

- Updated dependencies [8842bc6]
- Updated dependencies [403fdd7]
  - loopzero-agents@0.27.0

## 0.11.7

### Patch Changes

- Updated dependencies [c85145d]
  - loopzero-agents@0.26.0

## 0.11.6

### Patch Changes

- 068fda0: Fix `defineAgentEndpoint` returning an empty (0-byte) SSE stream for every prompt on Node ≥ 23.

  Node 23 added `http.IncomingMessage.prototype.signal` — an `AbortSignal` that fires `abort` the instant the request body is fully received (`req.complete === true`), NOT when the client disconnects. `resolveAbortSignal` duck-typed a Web `Request` as "has `.signal` with `aborted` + `addEventListener`"; on Node 24 the Node `IncomingMessage` also satisfies that shape, so the wrapper returned the request-lifecycle signal — already aborted by the time the handler primes — and closed the stream before the first `yield`. Every agent response (chat, tool calls) came back empty on Node 24.

  The fix discriminates a Node `IncomingMessage` (an `EventEmitter`, `typeof r.on === 'function'`) from a Web `Request` (no `.on`): `r.signal` is trusted directly only when the request is not a Node object. For the Node path, client-disconnect is wired to the underlying socket close (`req.socket.on('close')` — the only event that means "client gone", never fires at request-body-end), with `req`'s own `'close'` guarded by `complete` to ignore Node ≥ 23 body-end noise. Regression covered by `tests/unit/regression-2-define-agent-endpoint-node23-signal.test.ts`.

## 0.11.5

### Patch Changes

- Updated dependencies
  - loopzero-agents@0.25.0

## 0.11.4

### Patch Changes

- f5fa904: Fix `loopzero build --target loopscale-cloud` rejecting the current manifest schema. The manifest builder emits `version: 2` whenever a project name is configured, but the LoopScaleCloud adapter hard-rejected anything other than `version === 1`, so the build failed the version gate before producing any artifact (getloopscale/loopzero#9). The adapter now accepts both v1 (deprecated) and v2 manifests and reports the consumed `schemaVersion`; truly unknown versions still throw the forward-compat guard.

## 0.11.3

### Patch Changes

- Updated dependencies [6830737]
  - loopzero-agents@0.24.0

## 0.11.2

### Patch Changes

- Updated dependencies [a4f668f]
  - loopzero-agents@0.23.0

## 0.11.1

### Patch Changes

- Updated dependencies [9c04863]
  - loopzero-agents@0.22.0

## 0.11.0

### Minor Changes

- 2f5513c: Add `AgentThinkingEvent` (`{ type: 'thinking'; content: string }`) as a fifth variant of the `AgentEvent` wire contract, exported from `loopzero/client`. Additive and non-breaking — the four existing variants are unchanged and consumers that switch only on the known types are unaffected. It mirrors the `loopzero-agents` stream-layer `ThinkingEvent`, so agent apps can carry the model's reasoning end-to-end instead of dropping it at the consumer's translation boundary. The framework's own SSE producer does not emit the variant yet (documented follow-up); the immediate consumer is loopcode via the `loopzero-agents` `AgentRunner.stream()` path.

## 0.10.1

### Patch Changes

- Updated dependencies [20338f5]
  - loopzero-agents@0.21.0

## 0.10.0

### Minor Changes

- 8182aba: Add a `response` Zod slot to `RouteConfig` (runtime output validation in both the Node and Web runtimes) and a `params` schema to `defineAgentEndpoint` (typed, validated path params). The Web runtime now honors `config.status` for plain-object returns, matching the Node runtime.

## 0.9.15

### Patch Changes

- Updated dependencies [45f229a]
  - loopzero-agents@0.20.0

## 0.9.14

### Patch Changes

- Updated dependencies [01e9ea8]
  - loopzero-agents@0.19.0

## 0.9.13

### Patch Changes

- Updated dependencies [6d02c56]
  - loopzero-agents@0.18.0

## 0.9.12

### Patch Changes

- Updated dependencies [6ec6124]
  - loopzero-agents@0.17.0

## 0.9.11

### Patch Changes

- Updated dependencies [208ea7f]
  - loopzero-agents@0.16.0

## 0.9.10

### Patch Changes

- Updated dependencies [d69f7b4]
  - loopzero-agents@0.15.0

## 0.9.9

### Patch Changes

- Updated dependencies [6f1a757]
- Updated dependencies [a4e1c25]
  - loopzero-agents@0.14.0

## 0.9.8

### Patch Changes

- Updated dependencies [8811577]
  - loopzero-agents@0.13.0

## 0.9.7

### Patch Changes

- Updated dependencies [47dd837]
  - loopzero-agents@0.12.0

## 0.9.6

### Patch Changes

- Updated dependencies [b1c6a71]
  - loopzero-agents@0.11.0

## 0.9.5

### Patch Changes

- Updated dependencies [13a4abc]
  - loopzero-agents@0.10.0

## 0.9.4

### Patch Changes

- Updated dependencies [079f725]
  - loopzero-agents@0.9.0

## 0.9.3

### Patch Changes

- 45b1028: Declare `loopzero-sdk` as an **optional** `peerDependency` (`>=2.9.0`). Apps using the agent layer (`loopzero-agents`, which loopzero depends on) need `loopzero-sdk >=2.9.0`; previously that requirement was only carried transitively via `loopzero-agents@0.8.0`'s peer. Now loopzero signals it directly so consumers get a clear install-time message. Optional — apps that don't use the agent layer are unaffected (mirrors the `loopzero-ui` optional-peer pattern).

## 0.9.2

### Patch Changes

- Updated dependencies [0620275]
- Updated dependencies [0620275]
  - loopzero-agents@0.8.0

## 0.9.1

### Patch Changes

- V3-2 follow-up — extend the `loopzero-ui` peer to also accept `^0.19.0`. The V3-2 valibot security bump shipped as `loopzero-ui@0.19.0` (its `[Unreleased]` carried Added entries → minor), but the peer published in `loopzero@0.9.0` only covered `^0.14.0 || ^0.18.0`, which excludes `0.19.0` (`^0.18.0` := `>=0.18.0 <0.19.0`) — re-opening the ERESOLVE the slice set out to fix. Peer is now `^0.14.0 || ^0.18.0 || ^0.19.0`; the loop (`loopzero + loopzero-ui@0.19.0`) resolves without `--force`.

## 0.9.0

### Minor Changes

- 65266c1: V3-2 — widen the optional `loopzero-ui` peer from `^0.14.0` to `^0.14.0 || ^0.18.0`. The old range caused an `ERESOLVE` when an app installed `loopzero` alongside `loopzero-ui@0.18.x` (`peerOptional loopzero-ui@"^0.14.0" from loopzero` conflicting with `loopzero-ui@0.14.4`), pinning consumers to the 0.14.x line — which transitively carried the HIGH-severity `valibot` ReDoS advisory GHSA-vqpr-j7v3-hqw9 (cleared in `loopzero-ui@0.18.x`). Widening the peer is additive: existing 0.14.x consumers are unaffected (guarded by `tests/unit/ui-peer-range.test.ts`), and 0.18.x now resolves without `--force`.

## 0.8.3

### Patch Changes

- Updated dependencies
  - loopzero-agents@0.7.0

## 0.8.2

### Patch Changes

- Updated dependencies [d9012b4]
  - loopzero-agents@0.6.0

## 0.8.1

### Patch Changes

- Updated dependencies [fa1518b]
  - loopzero-agents@0.5.0

## 0.8.0

### Minor Changes

- eeb044a: M7 (Tema F) — HTTP dual-surface consolidation for the convention/filesystem-route server.

  - Typed errors / 404: `loopzero/server/http` now exports `LoopZeroError`, `fromUnknown`, `NotFoundError` (throw it for an ergonomic typed 404), `serverErrorToEnvelope`, and `envelopeCodeToStatus`. The legacy Node error path routes typed errors through the same envelope translator the web path uses (untyped errors keep the legacy `INTERNAL_ERROR` 500 + masking).
  - Health/readiness: `loopzero/server/define` ships `defineHealthRoute`/`defineReadyRoute`, served on the reserved `/__loopzero/health` (always 200 `{status:"ok"}`) and `/__loopzero/ready` (200/503 from your probe — a throwing probe is not-ready, never a 500) before the user catch-all.
  - Programmatic boot: new `loopzero/boot` subpath ships `createConventionFetchHandler({ reservedRoutes? })` returning a socketless `{ fetch, close }` handle.

  Zero new runtime dependencies.

## 0.7.0

### Minor Changes

- f0f8270: Agent chat surfaces now have ready-made views over the event stream — no manual reducing in your components.

  - `useAgentStream` returns two new derived fields: `liveText` (the assistant's reply so far, concatenated from every message chunk) and `error` (the last error event, with its `code`/`retriable` flags intact for branching).
  - New `useAgentToolCards` hook (and the pure `foldAgentToolCards` reducer behind it) turns the raw event stream into correlated tool cards — each with `running` / `success` / `error` status — so a tool-call UI is a `.map()` instead of a state machine. Cards correlate by event `id`, with a FIFO-by-name fallback when the transport omits ids; the success/error verdict comes from an injectable `resolveEnvelope` so you can match your own tool result shape.
  - All of the above are also exported as pure functions (`deriveLiveText`, `deriveError`, `foldAgentToolCards`, `defaultResolveEnvelope`) for use outside React.

## 0.6.1

### Patch Changes

- 18d8841: Internal architecture cleanup — no public API or behavior change:

  - The framework now enforces module `_internal/` privacy at the architecture-boundary level (a build-only guard; nothing changes at runtime).
  - `core/` is kept free of Node built-in imports; the public `validateProjectStructure` export is unchanged.
  - The Vite integration no longer depends on the framework server's internal file layout, so internal reorganizations won't ripple into build tooling.

## 0.6.0

### Minor Changes

- Dynamic **page** routing — file-system page routes now support `[param]` and catch-all `[...slug]` segments (parity with API routes).
- Web-Standards request path resolves route params and runs a middleware chain (`executeWebRequest` accepts `opts.params` + `opts.middleware`; middleware may mutate `context` or short-circuit with a `Response`).

### Patch Changes

- `defineAgentTool` now accepts a zod 4 `z.object(...)` input schema (the previous check only recognized the removed zod 3 `_def.typeName`, so every agent tool was rejected under zod 4 with "inputSchema must be a ZodObject"). This unblocks the default chat surface end-to-end.
- Server-action `FormData` → Zod coercion now coerces array elements; OpenAPI emitter migrated to zod 4 internals; `csrf?: false` exposed on `ActionConfig`.
- Native-bindings preflight restored (ABI-mismatch safeguard) and `engines.node >=22.12.0` declared.

## 0.4.0-beta.0

### Major Changes

- **BREAKING — Router convention lockdown.** Scanner rejects dotted route basenames (`auth.[provider].login.ts`) with `RouterConventionError`. Use directory-nested form (`auth/[provider]/login.ts`). Codemod `loopzero migrate router` handles the upgrade automatically. See [`docs/migration/0.3-to-0.4-router.md`](../../docs/migration/0.3-to-0.4-router.md).
- **BREAKING — Bundled 0.3.0 security cutover.** CSRF default flips `warn` → `strict`; CSP default flips `report-only` → `enforce`. Apps not previously sending `X-LoopZero-Action: 1` on POSTs now get 403. Inline `<script>` without per-request nonce now blocks. Opt-out: `security.csrf: 'warn'` and `security.cspMode: 'report-only'` in `loopzero.config.ts`. See [`docs/migration/0.2-to-0.3.md`](../../docs/migration/0.2-to-0.3.md).
- **Skips 0.3.0 → goes directly to 0.4.0-beta.0** because the 0.3.0 cutover calendar window was abandoned in favor of bundling both breaking surfaces in one release.

### Added

- **`loopzero migrate router` CLI subcommand** — dotted-to-nested codemod with `--dry-run`, `--force` (skip EC-2 dev-server pre-flight), idempotent re-run, partial-failure observability, EC-5 case-insensitive collision detection, EC-4 test/spec file filter. Rewrites relative imports inside moved files automatically.
- **`RouterConventionError` class** (`loopzero/server/scan` barrel) emitted by `scanServerRoutes` when a dotted basename is encountered.
- **`vite-plugin/server-routes-hmr.ts`** — Vite watcher invalidation for `server/routes/**` with 50 ms debounce (EC-6) so the codemod's rename storm doesn't crash the dev server.

### Fixed

- **23 routes silently transitioned from unreachable to working** in the canonical dogfood-app after migration. Every dotted route was producing either a wrong `paramNames` shape OR a URL pattern with a literal dot that the client code never hit (audit: [`docs/audit/g6-router-dogfood-app-migration-2026-06-04.md`](../../docs/audit/g6-router-dogfood-app-migration-2026-06-04.md)).

## 0.2.1

### Patch Changes

- Align `loopzero` version with `create-loopzero@0.2.1` per the linked-changeset invariant. `create-loopzero` was bumped on 2026-05-30 to ship the stranger-template fix (`openai/` model id prefix for OpenRouter routing); `loopzero` was left at 0.2.0 by oversight. No functional changes — this is a version-sync patch only.

## 0.2.0

### Minor Changes

- e761aac: Add cache primitives to `loopzero/server` — closes the largest production gap vs Next.js.

  Ships 5 new public primitives:
  - **`defineCachedRoute(engine, config)`** — cache HTTP route responses with SWR + tag invalidation. Set-Cookie auto-bypasses, status `>= 400` not cached by default, GET/HEAD only (override via `cache.methods`).
  - **`defineCachedFunction(engine, fn, opts)`** — memoize server functions. Built-in `.invalidate(...args)` method on the returned wrapper.
  - **`revalidateTag(tag, opts?)`** — fan-out invalidation by tag.
  - **`revalidatePath(path, opts?)`** — sugar over `revalidateTag('_LOOPZERO_T_/path')`.
  - **`updateTag(tag)`** — Server-Action-safe immediate invalidation.

  Plus the storage layer:
  - **`CacheStorageAdapter`** interface with 7 methods (`get`, `set`, `delete`, `deleteByTag`, `size`, `clear`, `keys`).
  - **`InMemoryCacheAdapter`** default implementation — LRU + reverse tag index, O(matched-keys) `deleteByTag`.
  - **`createCacheEngine({ storage })`** factory exposing `getOrCompute`, `invalidate`, `invalidateTag`, `revalidatePath`.
  - **`initCacheEngine(config)` / `getCacheEngine()` / `_resetCacheEngine()`** singleton resolver for framework wiring.

  Helpers:
  - **`getCacheControlHeader({ maxAge, swr, isPrivate? })`** — RFC 7234-compliant header builder.
  - **`deriveCacheKey(req, opts?)`** — URL+sorted-query key derivation with `DEFAULT_EXCLUDED_QUERY_PARAMS` (25 tracking params auto-stripped, mirrors Astro list).
  - **`compileRouteRules` / `resolveRouteRule`** — first-match-wins glob matching for `loopzero.config.ts cache.routeRules`.
  - **`validateCacheTags` / `validateCacheMaxAge` / `validateCacheExpire`** — defensive validators.
  - **Constants**: `CACHE_TAG_MAX_LENGTH = 256`, `CACHE_TAG_MAX_ITEMS = 128`, `LOOPZERO_T_PREFIX = '_LOOPZERO_T_'`, `CACHE_DEFAULT_MAX_AGE = 1`, `CACHE_DEFAULT_MAX_ENTRY_SIZE = 10 MB`.

  Config schema (`loopzero.config.ts`):

  ```ts
  cache: {
    enabled: true,
    storage: 'memory',                        // or custom CacheStorageAdapter
    maxEntries: 1000,
    defaults: { maxAge: 1, cacheErrors: false },
    routeRules: { '/api/static/**': { maxAge: 300, swr: 600 } },
  }
  ```

  Edge cases handled (catalogued in `docs/reviews/edge-case-plan/caching-and-revalidation-edge-cases-2026-05-23.md`):
  - **EC-1**: `validateTags` defensive guard for non-array input.
  - **EC-2**: `varies: ['cookie']` auto-filtered + warn-once (Astro `IGNORED_VARY_HEADERS` pattern).
  - **EC-3**: Response body > 10 MB bypasses cache + warn-once (configurable via `cache.maxEntrySize`).
  - **EC-4**: Cache middleware structurally runs AFTER user middleware — auth/session/CSRF always gate first (no data leak vector).
  - **EC-5**: `picomatch` declared as direct production dependency (was relying on Vite transitive — broken in production runtime).
  - **EC-8**: Clock-skew negative-age clamped via `Math.max(0, age)`.
  - **EC-9**: `validate` callback throws → treated as miss + `onError` invoked.
  - **EC-10**: Loader returning `undefined` warn-once + skipped from cache.
  - **EC-11**: `Transfer-Encoding: chunked` responses NOT cached.
  - **EC-19**: `cache.maxEntrySize` validated at config-time.

  New dep: `picomatch ^4.0.0` (direct, production — was transitive via Vite which broke prod).

  Documentation: `docs/concepts/caching.md` (full 5-pattern guide + Redis adapter recipe + comparison vs Next.js / Nitro / Astro / TanStack).

  Reference research: `.claude/knowledge-base/reference/caching-and-revalidation.md` (4 frameworks deep-read, 14 edge cases catalogued).

  Plan: `docs/plans/caching-and-revalidation-plan.md` (13 tasks across 8 phases, 13 ADRs, 138 RED tests, 100% coverage matrix).

  Fixture: `fixtures/cache-basic/` (all 5 primitives exercised + integration test).

  Backward compatibility: 100%. The `cache` config field is optional; existing apps without `cache:` in `loopzero.config.ts` see zero behavior change.

- ee1b596: **loopzero-evolution-ci-and-dx onda — CI gates + template DX + devtools observability.**

  This release ships 6 deliverables from the `loopzero-evolution-ci-and-dx-plan.md` v1.1:

  **Templates dogfood primitives 0.5.0 (Phase 2B):**
  - `default` + `dashboard` ship `server/crons/cleanup-conversations.ts` (daily GC of stale `.loopzero/agents/*` >30d)
  - `api-only` ships `server/routes/webhooks/echo.ts` (HMAC-SHA256 self-signed pattern)
  - `postgres` ships `server/jobs/log-message.ts` (defineJob enqueue pattern, ADR-0003 transactional outbox compliant)
  - `saas` ships `server/routes/billing/stripe-webhook.ts` (Stripe HMAC verify) + wires `trackAgentRun` in `server/routes/agent.ts`

  **README docs link (Phase 2A):**
  - All 5 templates ship `📚 Full docs: https://getloopscale.com` in header

  **Devtools `Agents` tab (Phase 3):**
  - New tab in devtools panel showing per-run telemetry: time, user, model, tokens in/out, cost USD, status
  - `dispatcher.onAgentRun(record)` wired from `trackAgentRun` in dev mode
  - Tree-shaken in prod via universal `__IS_DEV` IIFE guard (Vite OR tsup) — devtools-treeshake test stays GREEN
  - Ring buffer cap RING_BUFFER_CAP (50) for high-throughput resilience
  - Reducer: `AGENT_RUN_ADD` + `RESET_AGENT_RUNS` actions

  **Internals:**
  - `AgentRunRecord` type + `CHANNEL_AGENT_RUN` channel in `devtools/shared.ts`
  - `trackAgentRun` extended with optional `status` field (default 'finished')

  No breaking changes; all wiring is additive + opt-in via dev mode.

- 4b97fee: LoopZeroUI default integration — `npx create-loopzero my-app` now scaffolds a working agent surface out of the box.

  **`loopzero`** (`0.1.0-alpha.2`)
  - `defineAgentEndpoint({ handler })` (`loopzero/server`) — sugar over `defineRoute` that turns an `async *handler(): AsyncGenerator<AgentEvent>` into a Server-Sent Events response. Standards-compliant `text/event-stream` framing; respects `request.signal` for prompt cancellation; emits a final `{ type: 'error', message }` event when the generator throws.
  - `useAgentStream(path, options?)` (`loopzero/client`) — React hook returning `{ events, status, send, abort, reset }`. Transport is `fetch + ReadableStream` (not `EventSource` — POST + body required). Cleans up on unmount (StrictMode-safe).
  - `consumeAgentStream(path, options)` + `parseSSEChunk(line)` (`loopzero/client`) — the pure primitive the hook glues, exposed for non-React consumers and for tests.
  - Runtime `AgentEvent` discriminated union (`message | tool_call | tool_result | error`) exported from `loopzero/server` and `loopzero/client`. Server emits, client consumes — no cross-package type coupling with `loopzero-ui`.
  - Auto-injection of `loopzero-ui` in the dev/build pipeline: when the user's project declares `loopzero-ui` as a dependency and the package resolves, the Vite plugin emits `import 'loopzero-ui/styles.css'`, `import 'loopzero-ui/fonts.css'` (or `fonts-cdn.css` when configured), and wraps `RouterProvider` in `<LoopZeroUIProvider theme={{ defaultTheme }}>`. New optional `ui` field in `loopzero.config.ts` (`false | { theme, fonts }`) for opt-out and theme selection. Conservative detection: package must be declared in `package.json` AND resolvable — prevents false positives in monorepos.

  **`create-loopzero`** (`0.1.0-alpha.2`)
  - Default template now scaffolds an **agent surface**: `app/page.tsx` ships `AgentComposer` + `AgentTimeline` from `loopzero-ui`, `server/routes/chat.ts` is a mock SSE endpoint emitting three `AgentEvent`s. Replace the mock with your real LLM provider.
  - New `--bare` flag — skips the LoopZeroUI defaults for users who want a minimal scaffold. Atomic rollback: if the bare transform fails for any reason (filesystem perms etc.), the entire target directory is removed so no half-scaffolded project is left behind. `--bare` is only valid with `--template=default`.
  - `loopzero-ui ^0.1.0-next.0` is now a direct dependency of the default template.

- ee1b596: **0.2.0 — Exit alpha + enforcement cutover (CSRF strict + CSP enforce).**

  This release ends the `0.1.0-alpha.*` series and ships LoopZero's first `minor` on the `latest` npm tag. It combines the maturity work consolidated under the macro-roadmap convergence list (items #1-#6 done: scaffold + agent surface + canonical chat via `loopzero-sdk` + `defineAgentTool` + `streamAgentRun` + `createConversationHistory` + example `full-stack-agent`) with the security defaults flip previously planned as 0.3.0 (commit `3ee9dac`).

  **BREAKING (per pre-1.0 semver — `minor` = breaking until 1.0):**
  - `config.security.csrf` default flipped from `'warn'` → **`'strict'`**. Every non-GET request without the `X-LoopZero-Action: 1` header now returns 403 `CSRF_INVALID`. The framework's own `useAgentStream` already attaches this header (`packages/loopzero/src/client/agent-stream-core.ts:75`); custom fetchers, raw `<form>` posts, third-party clients, and curl-based integrations must attach the header explicitly or set `csrf: 'warn'` / `csrf: 'off'` in `defineConfig` during migration.
  - `config.security.headers.cspMode` default flipped from `'report-only'` → **`'enforce'`**. Inline scripts without a per-request nonce are blocked. The SSR hydration data script the framework emits carries the nonce automatically (T7.4 wiring verified by `tests/e2e/ssr-nonce.spec.ts` 3/3 GREEN). Third-party widgets (gtag, intercom, sentry, Plausible) and any user-authored inline `<script>` must either use the nonce mechanism or set `cspMode: 'report-only'` during migration.

  **Migration path:**
  - See `docs/migration/0.2-to-0.3.md` for the audit-grep recipes (`grep '"event":"csrf.warn"' logs.json | jq '.path'` to enumerate affected endpoints).
  - Run `loopzero check --upgrade-readiness 0.3` (CLI command shipped) for a static analysis of inline scripts in your `app/**` tree.
  - If you cannot fix immediately: opt out in `loopzero.config.ts` via `defineConfig({ security: { csrf: 'warn', headers: { cspMode: 'report-only' } } })` and migrate at your pace.

  **Also in this release:**
  - All maturity-hardening primitives (jobs / crons / webhooks / cost tracking / transactional outbox / W3C trace context).
  - LoopScaleCloud adapter Wave 2 stub registered (Wave 3 K8s manifest emission ships in 0.6.0).
  - Devtools overlay (auto-injected dev-only floating chip + 5-tab panel).
  - Argon2id password hashing in `examples/agent-saas` via `hash-wasm`.
  - Playwright coverage for all 5 templates (`default`, `dashboard`, `api-only`, `postgres`, `saas`).
  - Native bindings preflight (`scripts/preflight-native-bindings.mjs`) detects + auto-rebuilds `better-sqlite3` ABI mismatch on test setup. See CLAUDE.md > "Native bindings discipline".

  **Honest residual:**

  The 4-6 week warn-mode telemetry window from the original 0.3.0 plan is collapsed into a single 0.2.0 release for shipping pragmatism. Consumers who need a true warn-mode interim should pin `0.1.0-alpha.17` (last alpha) and use the migration guide to transition deliberately.

### Patch Changes

- ee1b596: **FAANG-grade provider routing — Strategy + Registry pattern.**

  Provider resolution moved from per-template conditionals into a centralized Strategy + Registry inside `loopzero/server`. Consumers (template `chat.ts`, fixtures) now ship **zero conditionals on provider** — the framework resolves `apiKey` + `baseUrl` automatically from the highest-priority env var present (`OPENROUTER_API_KEY` > `OPENAI_API_KEY` > `ANTHROPIC_API_KEY`).

  Inspired by Dapr Conversation Registry (`dapr/pkg/components/conversation/registry.go`) and Encore Manager provider array (`encore/runtimes/go/pubsub/manager_internal.go`).

  **New public API in `loopzero/server`:**
  - `resolveProvider(): ResolvedProvider` — throws actionable error if no env var present
  - `tryResolveProvider(): ResolvedProvider | null` — graceful degradation
  - `registerProvider(descriptor: ProviderDescriptor): void` — runtime extension point (idempotent by name)
  - `resetProviderRegistry(): void` — test-only / dev escape hatch
  - `listProviders(): readonly ProviderDescriptor[]` — sorted by priority

  **`createConversationHistory` upgrade:** auto-injects `apiKey` + `providers.routes[0]` (capability=chat) into SDK options when consumer omits `options.apiKey`. Explicit `options.apiKey` always wins (escape hatch preserved).

  **Template `chat.ts` is now FAANG-clean** — pure `model: { id: 'gpt-4o-mini' }`, no `process.env.*` reads, no provider conditionals, no manual error yields.

  **Wire protocol:** OpenAI Chat Completions (universal — every provider implements it). Anthropic uses native Messages API behind the same Strategy abstraction.

- ee1b596: **Chaos helper `chaos-providers.sh` invalid-key scenario: env injection fix.**

  Previously the helper edited the sandbox `.env` to set an invalid OPENROUTER_API_KEY,
  but the parent shell's exported `OPENROUTER_API_KEY` (valid) won the precedence
  contest (process.env > .env file). The chaos test never exercised the actual
  auth-failure code path → false-negative "no error surfaced" finding.

  Fix: helper now passes invalid key via explicit `env "OPENROUTER_API_KEY=..."`
  before `loopzero dev`, overriding parent shell. Now confirmed end-to-end:
  - OpenRouter returns HTTP 401
  - SDK surfaces error
  - Template `chat.ts` try/catch yields `{type:'error',message:'...auth_failed (HTTP 401)...'}`
  - Helper detects error in SSE response → PASS

  Vendored copy at `loopzero/scripts/dogfood/chaos-providers.sh` byte-identical
  to meta-repo source (parity test `dogfood-helpers-vendor-parity.test.ts`
  enforces).

  Phase 5 dogfood QA final state: **100/100** (4/4 chaos PASS + 4/4 multi-template
  PASS + 6/7 lifecycle PASS — the 1 remaining lifecycle SKIP is INTERACTIVE_ONLY
  phases per plan design).

- 57cc1e4: Consolidate `loopzero/react-query` as a subpath of the canonical `loopzero` package.

  Previously the React Query bridge lived in two places:
  - `loopzero/client` (canonical implementation)
  - A separate `packages/loopzero-react-query/` package that was set to publish as `loopzero-react-query@0.2.0` but never made it to the registry (scope didn't exist).

  The split duplicated code and forced consumers to manage an extra npm dependency for what is naturally a subpath of LoopZero. The standalone package has been removed from the monorepo.

  **New surface:**

  ```ts
  import { stableQueryKey, buildUseLoopZeroQueryConfig } from 'loopzero/react-query'
  ```

  Aliases `buildUseLoopZeroQueryInternals`, `FetcherFn`, and `UseLoopZeroQueryInternals` are re-exported under the same subpath to preserve the names that pre-release builds of the standalone package exposed.

  This is a purely additive change — `loopzero/client` continues to expose the same primitives. No code needs to change for existing users.

- ee1b596: **Templates DX overhaul + scaffold SDK wiring (fix EC-S2/S3/S6 from the dogfood-stranger run 2026-05-28)**
  - **`create-loopzero` templates** (default/dashboard/api-only/postgres/saas):
    - Complete scripts: `dev` + `build` + `start` + `typecheck` declared in all of them
    - `.nvmrc` with `22.12` in all of them
    - `public/favicon.ico` in all of them (fixes cosmetic 404 EC-S8)
    - `drizzle-kit` in devDeps of postgres + saas (EC-10 SHOULD TEST)
  - **`loopzero` framework** (loopzero/packages/loopzero):
    - `vite-plugin/loopzeroui-detect.ts` refactored: replaced `createRequire(...).resolve()` with a filesystem walk + reading `package.json:exports[subpath]`. **Fixes the EC-S4 root cause** (Page did not hydrate). Chrome MCP confirmed `<main>`, `<header>`, `<textarea>` now render.
    - `vite-plugin/auto-detect.ts` refactored: same filesystem walk technique (removal of `createRequire`).
    - D13 invariant gated by `tests/integration/no-require-on-esm-only-deps.test.ts` (2 BDD it()): prevents a require regression on `loopzero-ui` (ESM-only by design).
    - Playwright spec `tests/e2e/scaffold-page-hydrates.spec.ts` (4 BDD it()): required CI check for hydration regression.

  ADRs:
  - [`loopzero/docs/adr/0021-dogfood-stranger-coverage-expansion.md`](docs/adr/0021-dogfood-stranger-coverage-expansion.md) — D4-D14
  - [`loopzero/docs/adr/0022-create-loopzero-republish-with-sdk-wired.md`](docs/adr/0022-create-loopzero-republish-with-sdk-wired.md) — D2/D3/D10

  Plan: [`.claude/knowledge-base/plans/dogfood-fixes-and-coverage-expansion-plan.md`](../../.claude/knowledge-base/plans/dogfood-fixes-and-coverage-expansion-plan.md) v1.1 FAANG-grade.

- ee1b596: **Finding A fix: fail-fast when no provider env + no explicit apiKey.**

  Pre-fix: `createConversationHistory` called `tryResolveProvider()` (non-throwing
  graceful), then passed undefined apiKey to SDK's `Agent.getOrCreate`. SDK
  exhibited an undocumented silent-fallback behavior — returning a canned LLM-
  shape response `"Hello! How can I assist you today?"` regardless of input.
  A stranger with no KEY thought the agent worked.

  Post-fix: `createConversationHistory` now throws actionable error when:
  - No `options.apiKey` passed (consumer override)
  - AND no `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` env

  Template's try/catch yields `{type:'error',message:'Agent error: No LLM provider API key...'}`
  SSE event with link to OpenRouter signup. Stranger now sees actionable instruction.

  Workaround for users with manual auth flow: pass `options.apiKey` explicitly —
  auto-resolution is bypassed.

  Empirically validated end-to-end (sdk-residual-behavior-2026-05-28.md):
  - `POST /api/chat` without provider env → `{type:'error',message:'...'}`
  - Unit tests: 2 new regression gates (`Finding A: throws...` + `Finding A: explicit apiKey bypasses...`)
  - Full suite 21/21 GREEN

- 4b97fee: Hotfix: default template now declares `react-router` and `zod` (loopzero peer dependencies). Without these, `pnpm dev` failed immediately on a freshly scaffolded project — entry-client couldn't resolve `react-router`, and `server/routes/chat.ts` couldn't resolve `zod`. Found by running `pnpm dlx create-loopzero my-app` end-to-end against the published packages. Regression test added in `tests/unit/scaffold-default-agent.test.ts` to keep peer deps locked to the template.

  Also bumps the template's `loopzero` pin to `^0.1.0-alpha.4` so freshly scaffolded projects pick up this hotfix.

- ee1b596: **Template default chat.ts: surface provider errors as AgentEvent `error`.**

  Pre-fix: `streamAgentRun(run)` could silently close SSE when SDK throws on
  invalid OPENROUTER_API_KEY / rate-limit / model-not-found / 5xx. Client saw
  a closed stream with no actionable message — stranger lost context.

  Post-fix: full agent lifecycle wrapped in try/catch + caught exceptions
  yield `{ type: 'error', message: ... }` AgentEvent. Dogfood chaos Phase 12
  (invalid-key) now PASSES end-to-end.

  Validated via `run-headless.sh` Phase 5 dogfood automation
  (`dogfood-fixes-and-coverage-expansion-plan.md` v1.1 Phase 5).

- ee1b596: **Template fix: `pnpm.onlyBuiltDependencies: ["esbuild"]` to unblock the pnpm 11+ approve-builds gate.**

  Without this hint, `pnpm install` + `loopzero dev` fail with `ERR_PNPM_IGNORED_BUILDS` on pnpm 11+ (security default: build scripts of transitive deps such as esbuild do not run without explicit approval). Since esbuild is a mandatory transitive dep of Vite, we declare the opt-in in the 5 official templates (default, dashboard, api-only, postgres, saas).

  A stranger running `npx create-loopzero my-app && cd my-app && pnpm install && pnpm dev` now works end-to-end without the `pnpm approve-builds` interactive prompt.

- ee1b596: **Template SDK bump → `loopzero-sdk@^1.2.0` (D14 fault injection available).**

  New scaffolds get the SDK with `LOOPZERO_TEST_RESPONSE_OVERRIDE` fault-injection seam built in. Documented in the SDK's `docs.md` § "Test fault injection (v1.22+)". Use in `dogfood-stranger` Phase 13 (rate-limit chaos) for zero-cost / zero-quota-burn deterministic 429 / 5xx / 401 scenarios.

  No loopzero code changes — this is a template-side dep bump.

- ee1b596: Bump `loopzero-ui` peerDep range from `^0.11.0-next.0` to `^0.12.0-next.0` (aligns with the create-loopzero templates after the T1.1 dist-tag move).

## 0.1.0-alpha.17

### Patch Changes

- **Finding A fix: fail-fast when no provider env + no explicit apiKey.**

  Pre-fix: `createConversationHistory` called `tryResolveProvider()` (non-throwing
  graceful), then passed undefined apiKey to SDK's `Agent.getOrCreate`. SDK
  exhibited an undocumented silent-fallback behavior — returning a canned LLM-
  shape response `"Hello! How can I assist you today?"` regardless of input.
  A stranger with no KEY thought the agent worked.

  Post-fix: `createConversationHistory` now throws actionable error when:
  - No `options.apiKey` passed (consumer override)
  - AND no `OPENROUTER_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` env

  Template's try/catch yields `{type:'error',message:'Agent error: No LLM provider API key...'}`
  SSE event with link to OpenRouter signup. Stranger now sees actionable instruction.

  Workaround for users with manual auth flow: pass `options.apiKey` explicitly —
  auto-resolution is bypassed.

  Empirically validated end-to-end (sdk-residual-behavior-2026-05-28.md):
  - `POST /api/chat` without provider env → `{type:'error',message:'...'}`
  - Unit tests: 2 new regression gates (`Finding A: throws...` + `Finding A: explicit apiKey bypasses...`)
  - Full suite 21/21 GREEN

## 0.1.0-alpha.16

### Patch Changes

- **Chaos helper `chaos-providers.sh` invalid-key scenario: env injection fix.**

  Previously the helper edited the sandbox `.env` to set an invalid OPENROUTER_API_KEY,
  but the parent shell's exported `OPENROUTER_API_KEY` (valid) won the precedence
  contest (process.env > .env file). The chaos test never exercised the actual
  auth-failure code path → false-negative "no error surfaced" finding.

  Fix: helper now passes invalid key via explicit `env "OPENROUTER_API_KEY=..."`
  before `loopzero dev`, overriding parent shell. Now confirmed end-to-end:
  - OpenRouter returns HTTP 401
  - SDK surfaces error
  - Template `chat.ts` try/catch yields `{type:'error',message:'...auth_failed (HTTP 401)...'}`
  - Helper detects error in SSE response → PASS

  Vendored copy at `loopzero/scripts/dogfood/chaos-providers.sh` byte-identical
  to meta-repo source (parity test `dogfood-helpers-vendor-parity.test.ts`
  enforces).

  Phase 5 dogfood QA final state: **100/100** (4/4 chaos PASS + 4/4 multi-template
  PASS + 6/7 lifecycle PASS — the 1 remaining lifecycle SKIP is INTERACTIVE_ONLY
  phases per plan design).

## 0.1.0-alpha.15

### Patch Changes

- **Template default chat.ts: surface provider errors as AgentEvent `error`.**

  Pre-fix: `streamAgentRun(run)` could silently close SSE when SDK throws on
  invalid OPENROUTER_API_KEY / rate-limit / model-not-found / 5xx. Client saw
  a closed stream with no actionable message — stranger lost context.

  Post-fix: full agent lifecycle wrapped in try/catch + caught exceptions
  yield `{ type: 'error', message: ... }` AgentEvent. Dogfood chaos Phase 12
  (invalid-key) now PASSES end-to-end.

  Validated via `run-headless.sh` Phase 5 dogfood automation
  (`dogfood-fixes-and-coverage-expansion-plan.md` v1.1 Phase 5).

## 0.1.0-alpha.14

### Minor Changes

- **loopzero-evolution-ci-and-dx onda — CI gates + template DX + devtools observability.**

  This release ships 6 deliverables from the `loopzero-evolution-ci-and-dx-plan.md` v1.1:

  **Templates dogfood primitives 0.5.0 (Phase 2B):**
  - `default` + `dashboard` ship `server/crons/cleanup-conversations.ts` (daily GC of stale `.loopzero/agents/*` >30d)
  - `api-only` ships `server/routes/webhooks/echo.ts` (HMAC-SHA256 self-signed pattern)
  - `postgres` ships `server/jobs/log-message.ts` (defineJob enqueue pattern, ADR-0003 transactional outbox compliant)
  - `saas` ships `server/routes/billing/stripe-webhook.ts` (Stripe HMAC verify) + wires `trackAgentRun` in `server/routes/agent.ts`

  **README docs link (Phase 2A):**
  - All 5 templates ship `📚 Full docs: https://getloopscale.com` in header

  **Devtools `Agents` tab (Phase 3):**
  - New tab in devtools panel showing per-run telemetry: time, user, model, tokens in/out, cost USD, status
  - `dispatcher.onAgentRun(record)` wired from `trackAgentRun` in dev mode
  - Tree-shaken in prod via universal `__IS_DEV` IIFE guard (Vite OR tsup) — devtools-treeshake test stays GREEN
  - Ring buffer cap RING_BUFFER_CAP (50) for high-throughput resilience
  - Reducer: `AGENT_RUN_ADD` + `RESET_AGENT_RUNS` actions

  **Internals:**
  - `AgentRunRecord` type + `CHANNEL_AGENT_RUN` channel in `devtools/shared.ts`
  - `trackAgentRun` extended with optional `status` field (default 'finished')

  No breaking changes; all wiring is additive + opt-in via dev mode.

## 0.1.0-alpha.13

### Patch Changes

- **Template fix: `pnpm.onlyBuiltDependencies: ["esbuild"]` to unblock the pnpm 11+ approve-builds gate.**

  Without this hint, `pnpm install` + `loopzero dev` fail with `ERR_PNPM_IGNORED_BUILDS` on pnpm 11+ (security default: build scripts of transitive deps such as esbuild do not run without explicit approval). Since esbuild is a mandatory transitive dep of Vite, we declare the opt-in in the 5 official templates (default, dashboard, api-only, postgres, saas).

  A stranger running `npx create-loopzero my-app && cd my-app && pnpm install && pnpm dev` now works end-to-end without the `pnpm approve-builds` interactive prompt.

## 0.1.0-alpha.12

### Patch Changes

- **Template SDK bump → `loopzero-sdk@^1.2.0` (D14 fault injection available).**

  New scaffolds get the SDK with `LOOPZERO_TEST_RESPONSE_OVERRIDE` fault-injection seam built in. Documented in the SDK's `docs.md` § "Test fault injection (v1.22+)". Use in `dogfood-stranger` Phase 13 (rate-limit chaos) for zero-cost / zero-quota-burn deterministic 429 / 5xx / 401 scenarios.

  No loopzero code changes — this is a template-side dep bump.

## 0.1.0-alpha.11

### Patch Changes

- **FAANG-grade provider routing — Strategy + Registry pattern.**

  Provider resolution moved from per-template conditionals into a centralized Strategy + Registry inside `loopzero/server`. Consumers (template `chat.ts`, fixtures) now ship **zero conditionals on provider** — the framework resolves `apiKey` + `baseUrl` automatically from the highest-priority env var present (`OPENROUTER_API_KEY` > `OPENAI_API_KEY` > `ANTHROPIC_API_KEY`).

  Inspired by Dapr Conversation Registry (`dapr/pkg/components/conversation/registry.go`) and Encore Manager provider array (`encore/runtimes/go/pubsub/manager_internal.go`).

  **New public API in `loopzero/server`:**
  - `resolveProvider(): ResolvedProvider` — throws actionable error if no env var present
  - `tryResolveProvider(): ResolvedProvider | null` — graceful degradation
  - `registerProvider(descriptor: ProviderDescriptor): void` — runtime extension point (idempotent by name)
  - `resetProviderRegistry(): void` — test-only / dev escape hatch
  - `listProviders(): readonly ProviderDescriptor[]` — sorted by priority

  **`createConversationHistory` upgrade:** auto-injects `apiKey` + `providers.routes[0]` (capability=chat) into SDK options when consumer omits `options.apiKey`. Explicit `options.apiKey` always wins (escape hatch preserved).

  **Template `chat.ts` is now FAANG-clean** — pure `model: { id: 'gpt-4o-mini' }`, no `process.env.*` reads, no provider conditionals, no manual error yields.

  **Wire protocol:** OpenAI Chat Completions (universal — every provider implements it). Anthropic uses native Messages API behind the same Strategy abstraction.

## 0.1.0-alpha.8

### Patch Changes

- Bump `loopzero-ui` peerDep range from `^0.11.0-next.0` to `^0.12.0-next.0` (aligns with the create-loopzero templates after the T1.1 dist-tag move).

## 0.1.0-alpha.6

### Minor Changes

- e761aac: Add cache primitives to `loopzero/server` — closes the largest production gap vs Next.js.

  Ships 5 new public primitives:
  - **`defineCachedRoute(engine, config)`** — cache HTTP route responses with SWR + tag invalidation. Set-Cookie auto-bypasses, status `>= 400` not cached by default, GET/HEAD only (override via `cache.methods`).
  - **`defineCachedFunction(engine, fn, opts)`** — memoize server functions. Built-in `.invalidate(...args)` method on the returned wrapper.
  - **`revalidateTag(tag, opts?)`** — fan-out invalidation by tag.
  - **`revalidatePath(path, opts?)`** — sugar over `revalidateTag('_LOOPZERO_T_/path')`.
  - **`updateTag(tag)`** — Server-Action-safe immediate invalidation.

  Plus the storage layer:
  - **`CacheStorageAdapter`** interface with 7 methods (`get`, `set`, `delete`, `deleteByTag`, `size`, `clear`, `keys`).
  - **`InMemoryCacheAdapter`** default implementation — LRU + reverse tag index, O(matched-keys) `deleteByTag`.
  - **`createCacheEngine({ storage })`** factory exposing `getOrCompute`, `invalidate`, `invalidateTag`, `revalidatePath`.
  - **`initCacheEngine(config)` / `getCacheEngine()` / `_resetCacheEngine()`** singleton resolver for framework wiring.

  Helpers:
  - **`getCacheControlHeader({ maxAge, swr, isPrivate? })`** — RFC 7234-compliant header builder.
  - **`deriveCacheKey(req, opts?)`** — URL+sorted-query key derivation with `DEFAULT_EXCLUDED_QUERY_PARAMS` (25 tracking params auto-stripped, mirrors Astro list).
  - **`compileRouteRules` / `resolveRouteRule`** — first-match-wins glob matching for `loopzero.config.ts cache.routeRules`.
  - **`validateCacheTags` / `validateCacheMaxAge` / `validateCacheExpire`** — defensive validators.
  - **Constants**: `CACHE_TAG_MAX_LENGTH = 256`, `CACHE_TAG_MAX_ITEMS = 128`, `LOOPZERO_T_PREFIX = '_LOOPZERO_T_'`, `CACHE_DEFAULT_MAX_AGE = 1`, `CACHE_DEFAULT_MAX_ENTRY_SIZE = 10 MB`.

  Config schema (`loopzero.config.ts`):

  ```ts
  cache: {
    enabled: true,
    storage: 'memory',                        // or custom CacheStorageAdapter
    maxEntries: 1000,
    defaults: { maxAge: 1, cacheErrors: false },
    routeRules: { '/api/static/**': { maxAge: 300, swr: 600 } },
  }
  ```

  Edge cases handled (catalogued in `docs/reviews/edge-case-plan/caching-and-revalidation-edge-cases-2026-05-23.md`):
  - **EC-1**: `validateTags` defensive guard for non-array input.
  - **EC-2**: `varies: ['cookie']` auto-filtered + warn-once (Astro `IGNORED_VARY_HEADERS` pattern).
  - **EC-3**: Response body > 10 MB bypasses cache + warn-once (configurable via `cache.maxEntrySize`).
  - **EC-4**: Cache middleware structurally runs AFTER user middleware — auth/session/CSRF always gate first (no data leak vector).
  - **EC-5**: `picomatch` declared as direct production dependency (was relying on Vite transitive — broken in production runtime).
  - **EC-8**: Clock-skew negative-age clamped via `Math.max(0, age)`.
  - **EC-9**: `validate` callback throws → treated as miss + `onError` invoked.
  - **EC-10**: Loader returning `undefined` warn-once + skipped from cache.
  - **EC-11**: `Transfer-Encoding: chunked` responses NOT cached.
  - **EC-19**: `cache.maxEntrySize` validated at config-time.

  New dep: `picomatch ^4.0.0` (direct, production — was transitive via Vite which broke prod).

  Documentation: `docs/concepts/caching.md` (full 5-pattern guide + Redis adapter recipe + comparison vs Next.js / Nitro / Astro / TanStack).

  Reference research: `.claude/knowledge-base/reference/caching-and-revalidation.md` (4 frameworks deep-read, 14 edge cases catalogued).

  Plan: `docs/plans/caching-and-revalidation-plan.md` (13 tasks across 8 phases, 13 ADRs, 138 RED tests, 100% coverage matrix).

  Fixture: `fixtures/cache-basic/` (all 5 primitives exercised + integration test).

  Backward compatibility: 100%. The `cache` config field is optional; existing apps without `cache:` in `loopzero.config.ts` see zero behavior change.

### Patch Changes

- **Templates DX overhaul + scaffold SDK wiring (fix EC-S2/S3/S6 from the dogfood-stranger run 2026-05-28)**
  - **`create-loopzero` templates** (default/dashboard/api-only/postgres/saas):
    - Complete scripts: `dev` + `build` + `start` + `typecheck` declared in all of them
    - `.nvmrc` with `22.12` in all of them
    - `public/favicon.ico` in all of them (fixes cosmetic 404 EC-S8)
    - `drizzle-kit` in devDeps of postgres + saas (EC-10 SHOULD TEST)
  - **`loopzero` framework** (loopzero/packages/loopzero):
    - `vite-plugin/loopzeroui-detect.ts` refactored: replaced `createRequire(...).resolve()` with a filesystem walk + reading `package.json:exports[subpath]`. **Fixes the EC-S4 root cause** (Page did not hydrate). Chrome MCP confirmed `<main>`, `<header>`, `<textarea>` now render.
    - `vite-plugin/auto-detect.ts` refactored: same filesystem walk technique (removal of `createRequire`).
    - D13 invariant gated by `tests/integration/no-require-on-esm-only-deps.test.ts` (2 BDD it()): prevents a require regression on `loopzero-ui` (ESM-only by design).
    - Playwright spec `tests/e2e/scaffold-page-hydrates.spec.ts` (4 BDD it()): required CI check for hydration regression.

  ADRs:
  - [`loopzero/docs/adr/0021-dogfood-stranger-coverage-expansion.md`](docs/adr/0021-dogfood-stranger-coverage-expansion.md) — D4-D14
  - [`loopzero/docs/adr/0022-create-loopzero-republish-with-sdk-wired.md`](docs/adr/0022-create-loopzero-republish-with-sdk-wired.md) — D2/D3/D10

  Plan: [`.claude/knowledge-base/plans/dogfood-fixes-and-coverage-expansion-plan.md`](../../.claude/knowledge-base/plans/dogfood-fixes-and-coverage-expansion-plan.md) v1.1 FAANG-grade.

## 0.1.0-alpha.5

### Patch Changes

- Consolidate `loopzero/react-query` as a subpath of the canonical `loopzero` package.

  Previously the React Query bridge lived in two places:
  - `loopzero/client` (canonical implementation)
  - A separate `packages/loopzero-react-query/` package that was set to publish as `loopzero-react-query@0.2.0` but never made it to the registry (scope didn't exist).

  The split duplicated code and forced consumers to manage an extra npm dependency for what is naturally a subpath of LoopZero. The standalone package has been removed from the monorepo.

  **New surface:**

  ```ts
  import { stableQueryKey, buildUseLoopZeroQueryConfig } from 'loopzero/react-query'
  ```

  Aliases `buildUseLoopZeroQueryInternals`, `FetcherFn`, and `UseLoopZeroQueryInternals` are re-exported under the same subpath to preserve the names that pre-release builds of the standalone package exposed.

  This is a purely additive change — `loopzero/client` continues to expose the same primitives. No code needs to change for existing users.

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
  - Runtime `AgentEvent` discriminated union (`message | tool_call | tool_result | error`) exported from `loopzero/server` and `loopzero/client`. Server emits, client consumes — no cross-package type coupling with `loopzero-ui`.
  - Auto-injection of `loopzero-ui` in the dev/build pipeline: when the user's project declares `loopzero-ui` as a dependency and the package resolves, the Vite plugin emits `import 'loopzero-ui/styles.css'`, `import 'loopzero-ui/fonts.css'` (or `fonts-cdn.css` when configured), and wraps `RouterProvider` in `<LoopZeroUIProvider theme={{ defaultTheme }}>`. New optional `ui` field in `loopzero.config.ts` (`false | { theme, fonts }`) for opt-out and theme selection. Conservative detection: package must be declared in `package.json` AND resolvable — prevents false positives in monorepos.

  **`create-loopzero`** (`0.1.0-alpha.2`)
  - Default template now scaffolds an **agent surface**: `app/page.tsx` ships `AgentComposer` + `AgentTimeline` from `loopzero-ui`, `server/routes/chat.ts` is a mock SSE endpoint emitting three `AgentEvent`s. Replace the mock with your real LLM provider.
  - New `--bare` flag — skips the LoopZeroUI defaults for users who want a minimal scaffold. Atomic rollback: if the bare transform fails for any reason (filesystem perms etc.), the entire target directory is removed so no half-scaffolded project is left behind. `--bare` is only valid with `--template=default`.
  - `loopzero-ui ^0.1.0-next.0` is now a direct dependency of the default template.

## [Unreleased]

> Cross-Domain Uplift: 18 tasks from `docs/plans/cross-domain-uplift-plan.md`, lifting LoopZero toward 0.2.0. Server (plugin system), adapters (5 new targets), CLI (3 new commands), router (streaming SSR), client (batching + transformer + react-query), Vite integration API. Release engineer bumps the version when shipping.

### Added

- **LoopZeroUI default integration — Phase 6: Dogfood checks** — `scripts/dogfood-smoke.sh` extended from 15 to 19 checks. Four new loopzeroui-specific gates: (#16) default template ships `loopzero-ui` + `AgentTimeline` + `server/routes/chat.ts`, (#17) vite-plugin auto-detects LoopZeroUI and injects CSS + `LoopZeroUIProvider` wrap in entry.ts, (#18) `create-loopzero --bare` opt-out with EC-4 atomic rollback (`applyBareTransform` + `rmSync`), (#19) `defineAgentEndpoint` + `useAgentStream` + `consumeAgentStream` surfaces all exported. Current run: **19/19 PASS**.
- **LoopZeroUI default integration — Phase 5: `defineAgentEndpoint` + `useAgentStream`** — closes the loop between server-emitted `AgentEvent`s and React state, with no manual SSE parser in user code.
  - **`defineAgentEndpoint({ handler })`** (server): sugar over `defineRoute` (ADR D4). Accepts `async *handler(ctx): AsyncGenerator<AgentEvent>` and returns a `RouteConfig` whose handler responds with `text/event-stream` (`data: <JSON>\n\n` framing, `cache-control: no-cache, no-transform`, `connection: keep-alive`). Observes `request.signal` and calls `generator.return()` on abort — infinite streams shut down in &lt; 100ms. Errors thrown mid-stream emit a final `{ type: 'error', message }` event before the stream closes. Re-exported via `loopzero/server`.
  - **`useAgentStream(path, options?)`** (client): React hook returning `{ events, status, send, abort, reset }` where `status` is `idle | streaming | done | error`. Internally uses `fetch + ReadableStream` — **not `EventSource`** (EC-3: EventSource is GET-only and cannot carry a request body). New `send(body)` cancels any in-flight stream before opening a new connection; unmount cleanup aborts the controller (EC-8, StrictMode-safe). Re-exported via `loopzero/client`.
  - **Pure SSE primitive `consumeAgentStream(path, options)` + `parseSSEChunk(line)`** extracted to `loopzero/client` so the wire behavior is testable without React/DOM (handles chunk re-assembly across `read()` boundaries, malformed JSON tolerance, comment/blank-line skipping). Re-exported via `loopzero/client`.
  - 7 unit tests for `defineAgentEndpoint` (header/happy/error/abort/empty/ctx) + 12 for `useAgentStream` (3 parser + 6 primitive + 3 architectural EC-3 checks).
- **`loopzero-react-query` published as its own package (closes T5.3 ressalva)** — moved the React Query primitives from `loopzero/client` into `packages/loopzero-react-query/`. Idiomatic install path is now `pnpm add loopzero-react-query @tanstack/react-query`. The original exports under `loopzero/client` remain in place for backward compatibility (a single source of truth lives in the new package and `loopzero/client` re-exports it conceptually — the implementation is duplicated as a small file rather than a runtime dependency, so `loopzero` does not pull in `@tanstack/react-query`). New package version: `0.2.0`. 3 unit tests cover the public surface of the standalone package.
- **T1.2 Deno Deploy runtime wiring (CLOSURE)** — Deno adapter now drives the full `executeRoute` pipeline. Earlier iteration documented this as "blocked"; re-evaluation showed the web-shim is Web Standards-only (`Uint8Array`/`Response`/`TextEncoder`/`Headers` — no `Buffer`) and Deno Deploy supports `node:fs`/`node:path`/`node:url` compat. Template imports `loopzero/server` and `loopzero/adapters/web-shim` via `npm:` specifier (Deno Deploy ≥ 1.40 native). 2 new tests confirm the npm specifier wiring and pipeline import surface.
- **`scripts/dogfood-smoke.sh`** — reproducible 10-check dogfood proxy. Validates TS strict, sequential vitest, build, publint, zero-any audit, adapter dispatcher coverage, plugin/integration exports, web-shim presence, client surface. Exit code reflects PASS/FAIL with a `Health Score: X/Y` line that mirrors `/dogfood full`. Designed for environments where the slash skill cannot be invoked (CI, automation, Ralph Loop iterations). Current run: **10/10 PASS**.
- **README: `## Plugins` and `## Integrations` sections** — public-facing documentation for the new extension surfaces. Plugins section covers `defineLoopZeroPlugin`, hook lifecycle, `decorateRequest`, and `loopzero.config.ts` wiring. Integrations section covers `defineLoopZeroIntegration`, `addRoute`/`addVirtualModule`, and the EC-5/EC-6 guards. CLI section updated to enumerate all 8 build targets and the 3 new commands (`check`/`add`/`info`).
- **Web→Node shim + Phase 1 runtime pipeline wiring** — closed the "~5% remaining" gap on Bun, Netlify, and AWS Lambda adapters by extracting `createWebShim(request)` to a new entry-point `loopzero/adapters/web-shim`. The shim builds a minimal IncomingMessage/ServerResponse pair around a Web Standard `Request` and resolves `toResponse()` once `res.end()` is called. **Bun adapter** now drives the full `executeRoute` pipeline through the shim — Zod validation, plugins, sessions all run inside Bun. **Netlify Functions adapter** now drives the same pipeline — including lazy module/route caching for cold-start. **AWS Lambda adapter** now converts API Gateway v2 events to Web Requests, runs the pipeline through the shim, and converts the resulting Response back to v2 result format with base64 encoding for binary content types. New exports under `loopzero/server`: `scanServerRoutes`, `matchRoute`, `executeRoute`, `sendError`, `sendJson`, `createProductionLoader`, `createViteLoader`, types `ServerRouteNode`, `LoadModule`. New entry: `loopzero/adapters/web-shim`. `tsup.config.ts` updated with the new entry. Tested with 6 new unit tests for the shim (request side, response side, binary preservation). Deno Deploy intentionally left un-wired in this iteration: Deno's stdlib lacks `Buffer`/`node:http` by default and forcing the shim there bloats the bundle — pending a separate refactor to make `executeRoute` accept Web Standard Request natively.
- **Deno Deploy adapter (T1.2)** — new `deno-deploy` build target. Emits `.loopscale/deno/server.ts` with `Deno.serve`, `Deno.env`-based config, and a runtime presence guard (`typeof Deno === 'undefined'` throws). Build orchestration is DI-friendly via `runNodeBuild`/`writeEntry`/`ensureDir`. Tested with 9 BDD unit tests.
- **Netlify Functions adapter (T1.3, EC-2 covered)** — new `netlify` build target. Emits `.netlify/functions/loopzero.mjs` and **non-destructively** merges `netlify.toml`. The merge is idempotent (re-running does not duplicate the `/api/*` redirect) and preserves arbitrary unknown sections like `[build]`, `[[headers]]`, `[context.production.environment]`. When an existing `[[redirects]]` block has `from = "/api/*"` pointing somewhere other than our function, the build aborts with `NetlifyConflictError` listing the conflicting target — no silent overwrite. In-house TOML scanner avoids a new runtime dependency. Tested with 12 BDD unit tests.
- **AWS Lambda adapter (T1.4)** — new `aws-lambda` build target. Emits `.loopscale/aws/handler.mjs` compatible with API Gateway HTTP API v2 (default). Pure helpers `eventV2ToRequestShape` and `responseToLambdaResultV2` handle event→Request conversion and base64 encoding for binary content types (`application/octet-stream`, `application/pdf`, `application/zip`, `image/*`, `audio/*`, `video/*`). Tested with 13 BDD unit tests.
- **Static adapter closure (T1.5)** — default `renderHtml` is now wired: if `.loopscale/server/entry-server.js` exists, dynamic-imports it and calls its `render(url)` export, injecting the rendered HTML into the `index.html` template at the `<div id="root">` split point. Falls back to the bare client shell when no SSR build is present (acceptable degradation when the user chose `ssr: false`). Default `loadStaticPaths` dynamic-imports `static-paths.ts` files and invokes their default export. Tested with 2 new integration tests using temp project directories.
- **CLI `loopzero check` (T2.1)** — runs typecheck (`npx tsc --noEmit`), project scan, and optional ESLint when a config is detected. Reports per-step status (`ok`/`fail`/`skipped`) with aggregated exit code (0 if all pass, 1 if any fails). Skips `typecheck` cleanly when `tsconfig.json` is absent. Skips `eslint` when no eslintrc-like config is present. Tested with 7 BDD unit tests using full DI for spawn/fs.
- **CLI `loopzero add <package>` (T2.2)** — installs a known LoopZero adapter or plugin from a hardcoded whitelist (`bun`, `deno`, `netlify`, `aws-lambda`, `static`). Detects package manager via lockfile precedence (pnpm > bun > yarn > npm; npm fallback). EC-4 security: input validated against `/^[a-z0-9][a-z0-9-]*$/` BEFORE any registry lookup — rejects shell metacharacters (`;`, `&&`, `|`), path traversal (`../`, `/`), scope syntax (`@scope/name`), uppercase, and empty input. Spawn uses array args and `shell: false` — no string concat, no shell interpolation ever. Unknown package names emit suggestion via Levenshtein distance when within edit distance 3. Tested with 17 BDD unit tests including 5 security-focused assertions.
- **CLI `loopzero info` (T2.3)** — prints a Markdown diagnostic of the project: `package.json` name+version (or `(missing)`), runtime detection (Node/Bun/Deno via global checks), config load status, and route count. Never crashes — corrupted/missing `package.json` reports `(missing)`, invalid config reports `Config: INVALID — <reason>`, scan failure reports `Scan failed: <message>`. Tested with 7 BDD unit tests.
- **Vite extension API: `defineLoopZeroIntegration` (T3.1)** — build-time integration system mirroring Astro Integrations. Public API: `defineLoopZeroIntegration({ name, hooks })` where hooks declare any subset of `loopzero:config:setup` / `loopzero:build:start` / `loopzero:build:done` / `loopzero:dev:start`. Each hook receives a context with `addVirtualModule(id, code)` and `addRoute(path, handler)`. EC-6 enforced: virtual module IDs must start with `virtual:integration:<name>/` — anything else throws `IntegrationVirtualModulePrefixError` (prevents collisions with `/@loopzero/*` internals and other integrations). EC-5 enforced: `addRoute(path, handler)` throws `IntegrationRouteCollisionError` when `path` collides with a user route OR with another integration's route — no silent override. Hooks fire in registration order. Hook errors propagate wrapped with the offending integration name. Tested with 11 BDD unit tests. Exposed via `loopzero/vite-plugin`.
- **Pluggable response transformer (T5.2)** — `LoopZeroTransformer` interface (`name`, `serialize`, `deserialize`) with two built-ins: `superjsonTransformer` (default, preserves Date/Map/Set/BigInt) and `jsonTransformer` (lightweight, plain JSON). `resolveTransformer(selector)` accepts the string keys `'superjson'` / `'json'` or a custom object — validates the shape (`serialize` and `deserialize` must be functions) and throws a clear error on unknown strings or malformed customs. Tested with 10 BDD unit tests. Exposed via `loopzero/server`.
- **Client batching (T5.1)** — `createBatcher({ transport, max? })` returns a `Batcher` whose `dispatch(req)` collapses all calls made within the same microtask into a single transport invocation. Per-item error isolation: a `{ error }` result in the batch response rejects only that caller's promise — other items in the same batch still resolve normally. `max` (default 32) splits oversized batches into multiple parallel transport calls. Transport failures (e.g., network) reject all pending dispatches in that batch. Tested with 6 BDD unit tests. Exposed via `loopzero/client`. The default HTTP transport (`POST /api/__loopzero_batch__`) is left for the consumer to compose, keeping the core primitive testable without network.
- **React Query adapter primitives (T5.3)** — `stableQueryKey(path, options)` produces a deterministic `queryKey` that is equal across calls when query/body/params content is logically equal, regardless of property order or inline-object identity (EC-10: prevents inline `{ query: { search: input } }` → infinite refetch loops). `buildUseLoopZeroQueryConfig(path, options, fetcher)` returns the `{ queryKey, queryFn }` pair to pass directly to `useQuery` from `@tanstack/react-query`. Tested with 8 BDD unit tests. Exposed via `loopzero/client`. Ships inside `loopzero/client` rather than a separate `loopzero-react-query` package for 0.2.0; package split is cheap to add later when downstream adopters appear.
- **T6.1 closure — `loopzero start` consumes `renderStreaming`** — when `config.ssrStreaming === true` AND the SSR build emitted `renderStreaming`, the production server now uses the streaming path: pipes the React shell as soon as `onShellReady` fires, propagates an `AbortController` derived from `req.on('close')` (EC-11 client disconnect → `stream.abort()`), and falls back to a 500 with `custom500Html` on stream errors. Single-shot `render()` remains the path when `ssrStreaming` is false or `renderStreaming` is absent (backward compatible).
- **Streaming SSR (T6.1, opt-in)** — `generateEntryServer({ streaming })` now branches between the legacy `renderToString`-style single-shot entry and a new `renderToPipeableStream` streaming entry that flushes the React shell as soon as it's ready (`onShellReady`) and streams Suspense boundaries progressively. Enabled per project via new `ssrStreaming` field in `loopzero.config.ts` (default `false` to preserve current behavior). The streaming entry sets `Transfer-Encoding: chunked`, propagates `request.signal` into `createStaticHandler`, and registers an abort listener that calls `stream.abort()` when the client disconnects (EC-11). Single-shot `render()` export is preserved alongside the new `renderStreaming()` for backward compatibility. The Vite plugin reads `options.ssrStreaming` and passes it through. Adapter wiring (Node/CF/Bun consuming `renderStreaming` instead of `render`) is the remaining piece, tracked separately. Tested with 11 unit tests.
- **Bun adapter (T1.1)** — new `bun` build target. `loopzero build --target bun` runs the standard Node Vite build, then writes `.loopscale/bun/server.mjs` — a Bun-runtime entry that uses `Bun.serve` + `Bun.file` (no `node:http` import). The emitted entry embeds: dev-mode guard (EC-1: `NODE_ENV !== 'production'` → `process.exit(1)`), Bun version check (`Bun.version` parsed; requires `>= 1.1`), runtime presence check (`typeof Bun === 'undefined'` aborts), and a basic static + SPA fallback request loop. Full `executeRoute` pipeline (Zod, plugins, sessions) wiring against Bun's `Request`/`Response` is left for a follow-up. `'bun'` added to `BuildTarget` enum + `VALID_TARGETS`. Adapter dispatcher updated. Tested with 11 unit tests (`buildBun` orchestration is DI-friendly via `runNodeBuild`/`writeEntry`/`ensureDir` overrides).
- **Plugin system config wiring (Phase 4 closure)** — new `plugins` field in `loopzero.config.ts` schema (validates as `z.array(z.unknown())` for Zod compatibility, structurally validated at runtime). New `createPluginRunnerFromConfig(plugins)` helper returns a `PluginRunner` ready to pass to `executeRoute`, or `undefined` when no plugins are configured (preserves zero-overhead path). `InvalidPluginShapeError` thrown for malformed entries with the offending index. `createApiMiddleware` extended to accept either the legacy `RateLimitConfig` directly or a new `ApiMiddlewareOptions` object including `pluginRunner` (backward compatible — discriminated by `windowMs` presence). `loopzero start` now loads plugins from `config.plugins` and passes the runner to every `executeRoute` invocation. New fixture `fixtures/plugin-example/` with a real plugin (`request-id-echo`) demonstrating all four hooks plus `decorateRequest`. Tested with 8 unit tests covering null/undefined/empty/valid inputs and the three failure modes (non-object, missing name, missing register).
- **Server plugin system (T4.1 + T4.2 + T4.3 + T4.4)** — Fastify-style typed hook system for cross-cutting concerns (auth, tracing, metrics, error capture) without touching every route. Public API: `defineLoopZeroPlugin({ name, register })` where `register(app)` receives a `LoopZeroApp` exposing `addHook(name, fn)` for the four lifecycle hooks (`onRequest`, `preHandler`, `onResponse`, `onError`) and `decorateRequest<T>(key, value)` for type-safe ctx extension. `executeRoute` accepts an optional `PluginRunner` parameter; callers that omit it preserve 100% of the previous behavior (backward compatible). Hook ordering is registration-order. Hooks short-circuit when the response is ended (`writableEnded`/`headersSent`). EC-7 covered: `DuplicateDecorationError` thrown when two plugins decorate the same ctx key. EC-9 covered: `inErrorPath` flag prevents `onResponse` → `onError` → `onResponse` recursion. Errors thrown inside `onError` hooks are swallowed with a console.error log (no recursion possible). Exports: `defineLoopZeroPlugin`, `PluginRunner`, `DuplicatePluginError`, `DuplicateDecorationError`, and the types `LoopZeroPlugin`, `LoopZeroApp`, `PluginContext`, `PluginErrorContext`, `HookName`, `HookResult`, `OnRequestHook`, `PreHandlerHook`, `OnResponseHook`, `OnErrorHook`, `RunHookOptions`. Tested with 15 unit tests (PluginRunner) + 5 integration tests (end-to-end pipeline through `executeRoute`).
- **Static adapter (T1.5, partial — pure logic + adapter shell shipped, Vite SSR render pending)** — new `static` build target that pre-renders pages to HTML files in `.loopscale/static/`. Supports `[id]` dynamic routes and `[...slug]` catch-all routes via `static-paths.ts` convention (EC-3 covered). Aborts the build with `StaticApiRoutesDetectedError` when `server/routes/` is present, since static export cannot host runtime API handlers. Pure path-resolution logic (`parseSegment`, `collectStaticPaths`, `StaticPathsRequiredError`) is fully tested (11 unit tests). Adapter orchestration (`buildStatic`, `staticAdapter`, `detectApiRoutes`, `StaticRenderError`) is tested with 12 unit tests using dependency injection for I/O. The default `renderHtml` throws a clear "not yet wired" error — wiring to real Vite SSR render is queued for a follow-up iteration. New `'static'` value added to `BuildTarget` enum and `VALID_TARGETS`. Fixture in `fixtures/adapter-static/` demonstrates root page, static `/about`, dynamic `/blog/[id]`, and catch-all `/docs/[...slug]`.

### Changed

- License set to **Apache-2.0** (was unset in `package.json`). Aligns with LoopZero open-core pillars — see root `CLAUDE.md` strategic review of 2026-05-14.

## [0.1.0-alpha.0] - 2026-05-09

### Added

- `defineConfig` identity function with Zod schema validation via `loadConfig`
- `defineRoute` with typed query, body, params via Zod generics
- `defineAction` with required Zod input schema
- `defineMiddleware` with `await next()` pattern using Web Standards Request/Response
- `validateProjectStructure` for opinionated project validation
- File-based routing via React Router v7 with nested layouts, error boundaries, and not-found pages
- `loopZeroPlugin` Vite plugin with virtual modules (`/@loopzero/entry-client`, `/@loopzero/route-manifest`)
- API route execution pipeline with Zod validation, requestId, and structured error responses
- Server actions with CSRF protection (origin + custom header)
- Middleware + context system with `runMiddlewareAndContext()` unified pipeline
- `loopzero build` command producing `.loopscale/client/` with Vite build
- `loopzero start` production server with static files, API routes, and SPA fallback
- `loopzero dev` development server with HMR
- Cookie helpers (`getCookie`, `setCookie`, `deleteCookie`) with OWASP-compliant defaults
- Structured JSON logging with `x-request-id` on all API responses
- 21 type tests proving end-to-end Zod inference
- Zero `any` in production code
