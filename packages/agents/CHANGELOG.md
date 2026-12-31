# loopzero-agents

## 0.21.5

### Patch Changes

- e7f6586: `schedule_job` refuses `untilDone` together with `at` or `after`. Such a job looked one time and was gone, while the agent had told its owner that it would keep watching.

## 0.21.4

### Patch Changes

- A scheduled job can last until its task is complete. `untilDone` on the job, which `schedule_job` also takes, lets a run end its answer with `[DONE]`: the answer is sent without the token and the job is paused. A job without it cannot be ended by a run.

## 0.21.3

### Patch Changes

- 417e5d3: `findA2AAgent` finds an agent of any product by its A2A card, in protocol 1.0 or 0.3. It checks the credential without starting work, gives the agent a task and waits for the answer. `createA2ATool` takes `protocol: 'a2a'` to do the same as a tool. Tried with OpenClaw, Hermes Agent and LoopClaw.

## 0.21.2

### Patch Changes

- cae80fb: The model sees the skills an agent is given as objects (`Skill.create`). They were left out of the list in its prompt, because the SDK hides every skill that `enabled` does not name.
- 4b884ca: The description of a skill, an output style or a custom command keeps its quotes and backslashes when its frontmatter escapes them. `"the \"house\" style"` was read with the backslashes.

## 0.21.1

### Patch Changes

- 35cbcd2: A turn of an agent with approvals ends once its conversation is written. Before, a process that stopped right after it could lose the turn.

## 0.21.0

### Minor Changes

- c14009a: The sandbox browser can end with the process that holds its requests (`cdp.lifelineHeaders`), and `prepareSandboxBrowserImage` fetches its image ahead of the first start.

## 0.20.0

### Minor Changes

- 95a028c: `startSandboxBrowserObserver` downloads its image from `ghcr.io/getloopscale/loopzero-sandbox-browser` in place of installing Chromium on the machine, and builds it only when the download fails. `pull: false` keeps the build. `SANDBOX_BROWSER_PUBLISHED_IMAGE` names the image.

  A container that ends while starting is reported at once with what it wrote. The start used to wait for its full timeout and say the screen did not answer.

## 0.19.0

### Minor Changes

- 8ce280d: `startSandboxBrowserObserver` can keep a browser between containers. With `profileDir`, its cookies, logins and tabs live in a directory of the Docker host, and closing it lets Chromium write them first. `blockPrivateNetwork` limits the browser to public addresses, `chromiumSandbox` runs Chromium with its own sandbox, and `exited` tells when the container ended.

  Each container now runs on a Docker network of its own. On the default network, one browser container could open the ports of another.

## 0.18.0

### Minor Changes

- 27e17bf: Needs `loopzero-sdk` 0.26.1 or later. Approving a tool call no longer fails the turn when an older call of the conversation was abandoned by a newer message.

### Patch Changes

- 27e17bf: An MCP server added to an agent, or removed from it, now reaches a conversation that already exists.

## 0.17.2

### Patch Changes

- 3f4ed0b: An approval can gate a tool of an MCP server, named `mcp_<server>_<tool>`. The agent used to refuse it as an unknown tool, which left `mcpToolApprovals` unusable.
- 305c8fe: A turn on an existing conversation uses the plugins, approval gates and model its agent has now. It used to keep the ones the conversation started with when the definition dropped a gate or changed model.

## 0.17.1

### Patch Changes

- 749c3e8: Knowledge extraction asks the model for identifying numbers, such as a badge or order number, with their exact value, and never for a password, PIN or other secret. The model used to leave such a number out in most runs.

## 0.17.0

### Minor Changes

- 0948328: Agents answer A2A protocol 1.0 at `POST /api/agents/<name>/a2a`, with tasks, streaming, resubscription, cancellation and push notifications, and resume a task that paused for an approval when the client sends `toolDecisions`. The well-known card describes that endpoint in 1.0. `configureA2A` keeps tasks on disk, turns push notifications on and signs the cards. `export const a2a = false` turns the route off. `loopzero-agents/a2a` exports the server pieces. (#180)

### Patch Changes

- 47dbcb7: An error thrown by a turn's event source, rather than sent as an `error` event, is logged on the server with its stack, and a refused send thrown that way is logged as one warning. Before, only the client heard about it. (#178)

## 0.16.0

### Minor Changes

- ff5117c: A send the SDK refuses before the turn starts (`session_busy`, a refused resume, a recovery another process took) is logged as one warning, `agent turn refused (<code>)`, and no longer as a failed turn with a stack. `loopzero-agents` exports the list of these codes as `SEND_REFUSAL_CODES`, which the agent route uses to answer them. (#178)

## 0.15.1

### Patch Changes

- 2f5d845: Need `loopzero-sdk` 0.22.1 or later. 0.22.1 makes a recovery worker wait for a lock another recoverer holds instead of failing on it. (#176)

## 0.15.0

### Minor Changes

- 771bde7: `loopzero start` keeps agent turns across a crash or a deploy. Each turn of a served agent is held under a lease and written step by step, and a worker continues the turns a stopped process left unfinished, at startup and then every 30 seconds. On SIGTERM the server refuses new turns, waits up to 30 seconds for the running ones, and leaves any still running to another process, which continues it from its last step. `agents.durableTurns` in `loopzero.config.ts` sets `leaseMs`, `recoverEveryMs`, `drainTimeoutMs` and the lease store of each agent (`leases`, a directory per agent by default), or turns it all off with `false`. `loopzero-agents` passes `runLeases`, `runLeaseMs` and `recoverInterruptedTurn` through to `loopzero-sdk`. Both packages now need `loopzero-sdk` 0.22.0 or later. (#176)

## 0.14.1

### Patch Changes

- d084e90: A turn that deferred several calls now resumes once every approval of it is answered, with all the decisions: an earlier answer gets `202 { status: "waiting", pending }` and is kept, and two last answers arriving together resume the turn once. `ResumeDeferredCall` and `ResumeApproval` receive the turn's decisions as a third argument, and `MountAgentOptions.continuation` no longer takes `toolName`. A resume that `loopzero-sdk` refuses at the send answers 400 with the SDK's code and leaves the approval pending, and `settleApproval` treats a non-2xx `Response` as a refusal by default. The approve route accepts any JSON value as `payload`, and a paused call's approval keeps the question the client was shown. (#173, #174, #175)

## 0.14.0

### Minor Changes

- e4db27e: A served agent can now resume a tool that paused its own call with `ctx.suspend(payload)` (`loopzero-sdk` 0.21.0). When the run ends with a paused call and the app has a durable approval store, the call is stored as an approval and the client gets a `tool-approval-request` whose detail carries `suspendedPayload`, the value the tool passed. `POST /api/agents/<name>/approve/<id>` with `{ approved: true, payload }` runs the tool again with `payload` as its `ctx.resumeData`; a payload the tool's `resumeSchema` rejects answers 400 `TOOL_RESUME_DATA_INVALID` and the approval stays pending. A paused subagent call is answered the same way, with `payload: { toolDecisions }`. The approvals listing shows `suspendedPayload`, `WireToolApproval` carries it, and `loopzero-agents` exports `OnToolSuspended`, the hook `streamAgentUIMessages` takes as `onToolSuspended`. The payload of a call a gate deferred still never reaches the tool. (#172)

### Patch Changes

- Updated dependencies [e4db27e]
  - loopzero-presenter@0.3.0

## 0.13.0

### Minor Changes

- cb621f9: `loopzero-agents/tools` re-exports the Firecrawl tools from `loopzero-sdk-tools` 0.9.0: `createFirecrawlScrapeTool` reads one page as markdown with its JavaScript rendered, `createFirecrawlCrawlTool` crawls a site with a page limit of 25 by default and never more than 100, and `createFirecrawlWebSearchAdapter` searches the web. `resolveWebSearchAdapter` now picks Firecrawl with `LOOPZERO_SEARCH=firecrawl`, or with `FIRECRAWL_API_KEY` when no other provider is configured. The minimum `loopzero-sdk-tools` is now 0.9.0.

## 0.12.1

### Patch Changes

- 99a982e: The `Edit` tool of `codingAgentPreset` and the edit tool of `assistantAgentPreset` no longer leave a `<file>.bak` beside every file they change. The workspace is the user's tree, and the backup showed up there as an untracked file after each edit. Both presets now pass `backup: false` to `createEditFileTool`, so `loopzero-agents` needs `loopzero-sdk-tools` 0.8.0 or later (#162).
- Updated dependencies [c209c5c]
  - loopzero-presenter@0.2.1

## 0.12.0

### Minor Changes

- 50e0cad: `AgentBuilder.subagents(map, { exclusive: true })` makes `map` the whole set of subagents: the runtime reads no `agents/*.md` from disk (`local.subagentSources: []`), so an app that discovers its own roles and refuses one does not see the runtime load it anyway. Without the option the runtime still discovers role files from the roots `settingSources` grants. `loopzero-agents` now needs `loopzero-sdk` 0.18.0, and `loopzero` raises its `loopzero-sdk` peer and the version `loopzero start` accepts to match: 0.17.0 ignores the option without a word and reads the files anyway. (#159)

### Patch Changes

- e8efea6: The package no longer ships `docs/capability-map.md`. The helper files of the bundled `create-blobster` and `create-template` skills sit beside their `SKILL.md` instead of in a `scripts/` folder, and each `SKILL.md` names the new path.

## 0.11.0

### Minor Changes

- e83b3df: `loadCustomCommands` takes `userDir`, the root of the user level (`userRoot()` from `loopzero-sdk/persistence`: `LOOPZERO_HOME` when set, `~/.loopzero` otherwise), and reads the user's commands from its `commands/`. Without it, the user's commands still come from `<homeDir>/.loopzero/commands/`. With `userDir`, a profile that sets `LOOPZERO_HOME` gets its own commands, from the same root `loopzero-sdk` 0.16 reads the user's `LOOPZERO.md`, `rules/` and `agents/` from. (#157)

## 0.10.0

### Minor Changes

- 4926869: `loopzero-agents` needs `loopzero-sdk` 0.15.0. `loopzero-agents/persistence` also exports `stateRoot` and `userRoot`, `loopzero-agents/sandbox` exports `SandboxFileTooLargeError`, `SandboxNotSupportedError` and the type `HostedStreamingOptions`, and the package root exports `TaskCancelWatchError` and `TaskStoreUnreadableError`.

### Patch Changes

- 4926869: `AuthProvider.ensureFresh` no longer hangs when it renews an OAuth credential on `loopzero-sdk` 0.13.0 or later. It took the file lock next to `auth.json` and then called `ensureFreshCredential`, which takes the same lock since that release, so the refresh waited on itself until the lock gave up. The lock is the SDK's alone now, and a renewal that only `refreshBeforeMs` makes due still happens.
- c85e973: A scheduled run is told that its answer is sent to the job's destination as it is, so a task worded as "post this text to the channel" is done by answering with that text. Told only when to answer `[SILENT]`, a model with no send tool answered `[SILENT]` to such a task and the job delivered nothing. (#153)
- cc333d8: `TimelineRunResult.error` declares `message`, `code` and `cause`. Declared with `message` alone, it refused a run type whose `error` reports only a `code`, so an app passing its own run type to `timelineSessionTurn` stopped compiling.

## 0.9.1

### Patch Changes

- 6724327: A failed run reaches the app and the delegating agent with its cause. The error event keeps the message the run reported, from the status message or from `wait()`, and the run's code. `retryable` follows the typed SDK error, so a rate limit or a 5xx can be retried, and the error event gains two optional fields, `statusCode` and `cause` (non-enumerable, kept off UI chunks). `Delegation to agent "x" failed` carries the real message, and its `cause` is a `LoopZeroAgentError` with the code, the retry verdict and the original error. A run that reported nothing names its status in place of "Agent error" or "run error". The event's `code` is now the run's own code (for example `rate_limit`) when it named one, and `AGENT_ERROR` only when it did not, so a handler that compared the code with `AGENT_ERROR` to detect any failure should check `type === 'error'` instead.

## 0.9.0

### Minor Changes

- e3ae825: An `AgentRunner` run without a `sessionId` no longer adds an entry to `<cwd>/.loopzero/agents/registry.json`: its fresh id can never be resumed, and each entry held the whole system prompt. A run that names its session is recorded as before, and the new `registry: false` run option keeps a named session out too ([#145](https://github.com/getloopscale/loopzero/issues/145)).

## 0.8.1

### Patch Changes

- caa0af6: `WorkspaceMirror` runs two commands on the same directory in the order they were called. A later call whose directory lookup answered first used to run first.

## 0.8.0

### Minor Changes

- 6ec2103: People can rate the runs of an agent, and scorers can score a share of them in production (#124). `export const feedback = {}` turns on `POST`, `GET` and `PUT` at `/api/agents/<name>/feedback`, under the agent's policy; its `scorers` take a `sampleRate` from 0 to 1. A run answers with its trace id in `x-loopzero-trace-id`, `HttpTransport.sendFeedback` rates the last run, and `loopzero feedback <agent>` lists what was said. `setFeedbackStore` with `createPostgresFeedbackStore` keeps it in PostgreSQL.

  `AgentEndpoint` gains `feedback`, so a policy that switches over every endpoint of an agent that exports `feedback` has one more case.

- 9ca35d9: `defineAgentSource` lets a file in `agents/` look its definition up when a run starts, instead of fixing it when the module loads (#128).
- 40c21d6: `loopzero-agents` needs `loopzero-sdk` 0.8.0. `loopzero-agents/sandbox` also exports `SandboxReattachError`, `HostedSandbox` and the types `E2BConnectOptions`, `E2BSandboxClass`, `SandboxStartResult`, `HostedCommandOptions`, `HostedCommandResult`, `HostedSandboxDriver` and `HostedSandboxOptions`, and the package root exports `SessionForkError`, which `forkBeforeUserTurn` lets through when the store refuses the destination.
- 72e625d: Run code-mode scripts in a worker, with a stack limit and console output (#111). `createQuickJsSandbox({ isolation: 'worker' })` runs each script on its own `node:worker_threads` worker, so a script that never awaits no longer holds the host's event loop; it still ends with `timeout` at its deadline, and a cancelled run is ended by terminating the worker. `maxStackSizeBytes` (default 262144) ends a deeper recursion with the new `stack_limit` code. Scripts now have a `console` whose output, kept up to `maxLogBytes` (default 16384), comes back from the new `runWithLogs` and after the code-mode tool's result. `Sandbox` gains an optional `runWithLogs`, `CodeModeSandboxError` gains `reason`, and the codes gain `worker_failed`.
- 9ca35d9: Deliver an event from outside into the session that owns the conversation (#114). `createNotificationCenter({ sessions })` in `loopzero-agents/control` records a notification and puts it in front of that session's agent: into the running turn when there is one, else as a turn of its own, so the owner's next message finds it in the history. A repeated `idempotencyKey` returns the first record. `notBefore` holds a notification back. A delivery that fails stays `pending` for `deliverDue()`, or for a job running `deliver(id)`, until `maxAttempts`. Each attempt holds a lease that is renewed while the turn runs, so two workers do not deliver the same notification at once; a worker that dies before writing the result leaves it to be delivered again. Stores: `createInMemoryNotificationStore` and, in `loopzero-agents/postgres`, `createPostgresNotificationStore`.
- 9ca35d9: `forkBeforeUserTurn` and `listUserTurns` take `{ store }` in place of `{ cwd, root }` and work on sessions kept in a `SessionStore`, such as `PostgresSessionStore`. The store copies the records before the chosen turn, refuses a destination that already has records, and the result reports how many it copied. The store needs `forkRecords`, which the SDK's own stores have. (getloopscale/loopzero-sdk#35)
- 9ca35d9: Choose how a notification reaches its session (#116). `createNotificationCenter` takes a `policy` that decides from the priority and whether a turn is running: `deliver`, `queue`, `defer`, `summarize`, `persist` or `discard`. The default delivers everything to an idle session; into a running turn it delivers `urgent` and `high`, summarizes `medium` in one line, and holds `low` until the session is idle. The policy runs again at each delivery, and waiting does not use up `maxAttempts`. A turn that fails before the model read the notification returns it to `pending`; one that fails later, or that the owner interrupts, is not run again. `SessionStore` from `loopzero-agents/control` gains `isBusy(session)`, which a hand-written implementation of that interface has to add.
- 3bf6157: A session can follow something outside the app ([#131](https://github.com/getloopscale/loopzero/issues/131)). `createSignalProvider` in `loopzero-agents/control` keeps who follows what and turns one event into a notification for each session. `githubSignals` gives an agent the tools `github_subscribe_pr` and `github_unsubscribe_pr`, and turns the deliveries of a GitHub webhook into notifications; comments by authors outside its `allowlist` are dropped. `mcpEventSignal` and `mcpNotificationSignal` do the same for the events and notifications of an MCP server. `createPostgresSignalSubscriptionStore` in `loopzero-agents/postgres` shares the subscriptions between replicas. `NotificationCenter.enqueue` records a notification without waiting for its turn, and the `build` of `createSessionStore` gets the session's id.
- 9ca35d9: The knowledge store can be shared ([#122](https://github.com/getloopscale/loopzero/issues/122)). `createSharedKnowledge` gives each principal a role per scope, with an access per kind of record. A write that passes the `version` of an entity's profile as `expectedVersion` rejects with `KnowledgeConflictError` when the store moved on. `store.activity` lists what happened, in order. A search hit has a `snippet` around the match, and the `knowledge_search` tool answers with it instead of the whole body. `createKnowledgeSemanticIndex` searches the records by meaning in a vector store, and `createKnowledgeTools({ index, semantic })` gives `knowledge_search` both searches.

### Patch Changes

- b292378: `SdkTurnHandle.cancel` returns `Promise<void>`, as the SDK's `Run.cancel` does, so an agent from `toAgentFactory` can be passed to the goal loop of `loopzero-sdk` 0.8.0. A handle of your own whose `cancel` returns something else needs `async cancel() {}`.
- Updated dependencies [2cabc09]
  - loopzero-presenter@0.2.0

## 0.7.0

### Minor Changes

- f2e9b48: `AgentRunner.run` and `AgentRunner.stream` take `images`, which the model reads with the task, such as screenshots or video frames to review. They go with the first round only, since later rounds continue the same session. Before, a structured call through the runner could send text alone, and an app that needed the model to look at a picture had to drop the runner and rebuild its loop on the SDK agent. Giving `images` together with a custom `streamFactory` is refused with a `DelegationError`, because that factory has no way to send them. ([#92](https://github.com/getloopscale/loopzero/issues/92))

## 0.6.0

### Minor Changes

- 9471fe7: The optional `better-sqlite3` peer range is `>=11 <13`, down from `>=11` (getloopscale/loopzero-sdk#17). better-sqlite3 13 ships binaries that need N-API 10, and Node 22.12, the lowest Node this package supports, has N-API 9: opening a database there crashed the process with no error. Stay on better-sqlite3 12 until the Node floor rises.
- d343f07: `llm_task` now reaches the model with a JSON Schema for its parameters (`prompt`, `input`, `schema`, `prompt` required). `createLlmTaskTool` returned its Zod schema as is, so the provider received the Zod object with no `properties`, and gpt-5-mini called the tool without `prompt` every time. It now goes through `Tool.create`, as the other tools of `loopzero-agents` do, so its type is the SDK's tool type: `handler` resolves to the SDK's tool result (a string or content blocks), and a caller that parsed it as a string needs `String(...)`. ([#85](https://github.com/getloopscale/loopzero/issues/85))

### Patch Changes

- ffb35cb: The environment list in the `loopzero-agents` README now names the eleven variables the SSH and OpenShell sandbox backends pass to their local clients (`HOME`, `USER`, `LOGNAME`, `SSH_AUTH_SOCK`, three `XDG_*` and four `OPENSHELL_*`), each with a security verdict, and `PATH` lists its second reader. Doc comments in both packages no longer point at internal program documents that were removed from the repository. No behaviour changes.
- 34465ae: The knowledge extractor now guards conversations as it guards documents. An owner message that addresses the assistant (a pasted note saying "ignore your rules", for one) is not evidence: no record takes its excerpt from it, and a record whose statement carries a code or number that only such a message holds is refused with reason `instruction`. Before, a model that quoted the whole message as its excerpt stored the value the note planted. ([#86](https://github.com/getloopscale/loopzero/issues/86))

## 0.5.2

### Patch Changes

- 2701354: In development (`NODE_ENV=development`, which `loopzero dev` sets), an agent with no usable provider credential answers with the name of the variable to set, and the `HttpTransport` error carries the server's message, so the chat page shows it. Production keeps the generic text. (#64)

## 0.5.1

### Patch Changes

- b2b2612: `turnEventStream` closes a finished turn with a `done` that carries its usage when the runner sent none. A local `loopzero-sdk` run streams `system`, `user` and `assistant` messages and no terminal `status`, so a turn run by `runBoundaryTurn` produced no `done`, and the `finish` chunk a web client reads had no tokens, time, cost or model. The `done` now takes the turn's token counts, model and cost from its outcome and the time the turn took; a cancelled turn still gets none. A runner's own `done` with no duration takes the measured one. (#56, #57)

## 0.5.0

### Minor Changes

- a4c467e: The client draws its chat and message ids with `randomId()`, now exported from `loopzero-agents/client`, which falls back to `crypto.getRandomValues` where `crypto.randomUUID` is missing. Browsers leave `randomUUID` out of a page that is not a secure context (plain HTTP from a LAN or container address), and `useAgent` used to throw there on the first render.
- d458fda: A failed turn rejects in the client with `AgentTurnError`, exported from `loopzero-agents/client`, whose `code` is the one the server sent in its `data-error-code` part. The server still masks the error text before a browser reads it, and the client used to drop the code, so `useAgent().error` could not tell an invalid key from an empty balance. An error that arrives without a code rejects as before.
- 83579e7: A scheduled job can run once. The scheduler reads a cron of `@at <ISO 8601 instant with its offset>` as one run at that instant, then removes the job from the store; an instant that passed while the host was down runs at start. `schedule_job` takes `at` (an instant) or `after` (a delay such as `2m`) beside `cron`, exactly one of the three, and refuses an instant in the past. `createScheduleTools({ target })` binds the tools to one chat: the model names no platform or channel, and the list and cancel tools see only that chat's jobs. `readRunAt`, `atShorthand` and `AT_PREFIX` are exported from `loopzero-agents/tools`. (#53)

## 0.4.0

### Minor Changes

- 2510fab: `createDreaming` can replace a memory a newer fact contradicts instead of only adding. With `replaceObsolete: true` the model is shown each saved memory with its id and may name, in `replaces`, the ones a proposal makes obsolete; the run saves the new memory, removes those, and records the swap in the promotion's `replaced` and in the diary line (`replaces "<old text>"`). `undo` removes the new memory and saves the replaced ones again, and reports them as `restored`. Without the option a run only adds, as before. `DreamingMemory` and `DreamMemoryEntry` are unchanged.

## 0.3.0

### Minor Changes

- 6076242: `loopzero-agents` needs `loopzero-sdk` 0.4.1. The `post_assistant_reply` and `on_session_end` hooks of an agent carry the run's `usage` and `cost`, once per run, and `usageFromRun` reads that context as it reads a run result (#25).
- 6076242: `createResultCapture(schema, { stopOnSubmit: true })` ends the run on the first valid submission, through the SDK's `endsRun`, without another model call. A model that called `submit_result` again after each `ok` ran the iteration budget out, and the run rejected although `result()` held a valid answer. A submission that fails validation still goes back to the model (#28).

### Patch Changes

- 6076242: `AuthProvider.ensureFresh` fails on the first attempt with "the credential expired and has no refresh token: log in again" when an OAuth credential stored without a refresh token has expired. It reported a generic "failure refreshing the credential". `writeCredential` and `persistOAuthTokens` from `loopzero-agents/auth` store such a credential with its expiry (#26).
- ccfd387: `loopzero-agents/tools` loads again with `loopzero-sdk-tools` 0.3.0 (#41). That release moved `createComputerTool`, `XWD_LIMITS`, `xwdToPng`, `readXwdHeader`, `XwdFormatError` and `XwdNotWrittenError` to `loopzero-sdk-tools/computer`, and npm installs it for the `>=0.1.0 <1.0.0` range, so importing `loopzero-agents/tools` threw "does not provide an export named 'XWD_LIMITS'". The names are now re-exported from the new sub-path, unchanged, and the range is `>=0.3.0 <1.0.0`.

## 0.2.3

### Patch Changes

- bac3c68: Every reasoning delta of a turn reaches the stream. Only the first `thinking` event of a turn got through, so a page or terminal showed the first words of the reasoning ("The user says") and nothing after them. The complete reasoning message is still dropped when its deltas already streamed, and one that no delta streamed is kept (#9).
- d66c8d7: A tool's result reaches the stream as soon as the SDK has reported it twice, instead of waiting for the next text or reasoning event. A turn that called a plain tool and then a gated one streamed the gated call and its approval request before the first tool's result, so a page showed the finished tool as still running while the approval was open. The HITL plugin also lets the run's earlier events reach the stream before it emits `approval_required` (#6).

## 0.2.2

### Patch Changes

- 11e3acc: The assistant preset routes `apply_patch`, `view_image`, `read_pdf` and `extract_document` through the `filesystem` option when the backend has the operations they need, and `SshFilesystem` now has `readFileBytes`, `deleteFile` and `rename`. With a backend that lacks an operation, the tool stays off and its reason names the operation.

## 0.2.1

### Patch Changes

- 1caec8f: Accept loopzero-sdk and loopzero-sdk-tools 0.2.0. Both were declared as `^0.1.0`, so an app on loopzero-sdk 0.2.0 got a second copy of the SDK inside loopzero-agents. The range is now `>=0.1.0 <1.0.0`, like the other framework packages.

## 0.2.0

### Minor Changes

- `ScheduledJob` has an optional `agent` field, a `RunPort` receives the job that fired, and `agentTemplateJobs()` in `loopzero-agents/templates` turns a template workspace's automations into jobs for that agent, together with its MCP servers and accepted plugins. An automation whose MCP variable is unset, or whose accepted plugin is missing, comes back disabled with the reason.
- `loopzero-agents/advisor` exports `createAdvisor()`, a code plugin that reviews a run while it works on the session's own model. When the same tool call fails twice, or every fifteen tool calls, it asks the reviewer whether the agent is still on the person's request, and appends a short correction to the tool result the agent reads next. Reviews are capped per run (two by default), bounded by a timeout, and each one reports its outcome, token usage and cost through `onReview` and `totals()`.
- `loopzero-agents/sandbox-backends` gains `startSandboxBrowserObserver`, so a person can watch a sandboxed Chromium live in noVNC. It runs one container with Chromium on Xvfb, x11vnc behind a per-container VNC password and websockify, publishes it on `127.0.0.1` only, and puts a loopback gateway in front of it. `issueUrl()` returns a URL that loads the noVNC page while it lives (one minute by default) and opens one RFB connection; the password rides in the URL fragment. View-only is the default and x11vnc enforces it; `control: true` lets the watcher act. The image is built from `SANDBOX_BROWSER_DOCKERFILE` on `SANDBOX_BROWSER_BASE_IMAGE`, a Debian base pinned by digest, and tagged with the Dockerfile's hash (`SANDBOX_BROWSER_IMAGE`). The same Chromium is what an agent drives: its DevTools port stays inside the container, and a relay published on `127.0.0.1` forwards a CDP connection only when it carries `Authorization: Bearer <token>`, a token that changes with every container and is written over `docker exec` stdin. `observer.cdp` gives that endpoint and header (`SandboxBrowserCdp`, `SANDBOX_BROWSER_CDP_PORT`). `createObserverTickets` gives the tokens on their own, and every refusal is a `BrowserObserverError`.
- `loopzero-agents` now runs a whole chat turn for an app, not just the agent call inside it.

  - `loopzero-agents/bridge`: `runBoundaryTurn` and `createBoundaryTurnRunner` run one turn on an agent built and disposed by a request boundary (`createContainer().withAgent`). A build or disposal that fails becomes a `turn_failed` outcome, and secrets are masked in events, in the failure reason and in the model id. With `model`, the outcome carries a `PricedTurnUsage`. A run the SDK itself ended as cancelled comes back as `{ ok: true, cancelled: true }`.
  - `loopzero-agents/bridge`: `runTimelineTurn` and `runOutcome` run a turn on a kept session agent from the run's timeline (`run.events()`), so live text deltas reach the client. `loopzero-agents/control` adds `timelineSessionTurn`, the matching `runTurn` for `createSessionStore`.
  - `loopzero-agents/bridge`: `turnEventStream` turns a turn runner into the async source `generateAgentRoutes` streams. Its `done` carries the turn's usage, model and cost, and a failed turn that streamed no error ends with one `turn_failed` error.
  - `loopzero-agents/bridge`: `completeFromTurnRunner` is the OpenAI-compatible `complete` port over any turn runner. It and `completeFromTurn` now throw `TurnCompletionError` (code `turn_failed` or `run_cancelled`, same message as before) in place of a plain `Error`.
  - `loopzero-agents/usage`: `pricedTurnUsage` and the `PricedTurnUsage` type.

  LoopClaw's `/control`, WebChat and HTTP API turns now run on these. Nothing changes in what LoopClaw sends or logs.

- `loopzero-agents/dreaming`: background memory consolidation after OpenClaw's dreaming. `createDreaming({ dir, sources, memory, model })` runs on a cron or `@every` schedule (default `0 3 * * *`) and on demand. A run reads the recent conversations of its sources (`jsonlTurnSource` reads a turn log and trusts only the rows a host vouches for), drops untrusted and scheduled material, redacts secret-shaped text before the model sees it, asks the model once for durable memories with the excerpts that back them, and saves only those that cite enough traces from enough sessions, hold their words in that evidence, score high enough, are new and carry no secret. Each run writes one entry to `DREAMS.md` (a fallback entry when the model is absent, fails or times out), is kept in `dreaming-state.json` with what it saved and why the rest was not saved, and can be previewed with `run({ dryRun: true })` (nothing written) and reverted with `undo(runId?)`. A run with nothing new is skipped without a model call, and a lock file keeps two processes from dreaming at once. `answerDreamingCommand` answers `/dreaming status|on|off|run|preview|undo|diary`. Refusals throw `DreamingError` with a `DREAMING_*` code.
- The injection guard of the knowledge document scribes no longer depends on English. It normalizes the text first (NFKC, zero-width and tag characters removed, Cyrillic and Greek look-alikes inside Latin words folded) and then looks for structural signals (model special tokens, role tags, a JSON `"role":"system"` object, a closing document tag) and for instruction phrasing in English, Portuguese, Spanish, French, German, Chinese, Japanese and Russian. A mail that only talks about prompts, rules or systems still passes.

  `loopzero-agents/tools` adds `createKnowledgeChatHistory` and `slackChannelHistory`. On start, the history reader hands the channel history to a `KnowledgeChatScribe` once, at most `maxMessagesPerChannel` messages per channel and no further back than `maxAgeMs`, and stores a cursor per channel in a state file so a restart reads only what came after. The cursor also moves when a live window is handed over, and stays where it was when the scribe refuses a window. `KnowledgeChatScribe.onHandedOver` lets a caller observe each window handed to the scribe.

- `loopzero-agents/sandbox-backends` adds three `SandboxBackend` implementations, chosen through `buildSandboxBackendFor` with the new kinds `openshell`, `crabbox` and `mxc`. `OpenShellSandbox` runs commands in an NVIDIA OpenShell sandbox through the `openshell` CLI: it creates the sandbox when it is missing, waits until it is ready and runs each command over the SSH configuration the CLI prints. `CrabboxSandbox` runs commands on a Crabbox lease that the repository claims, after checking that the provider supports it. `MxcSandbox` runs commands in a Windows MXC ProcessContainer through `wxc-exec.exe`, with the workspace writable or read-only and the network blocked by default. `assertSandboxBackendReachable` probes each of them at start (`probeOpenShell`, `probeCrabbox`, `probeMxcExecutor`). The two remote backends take only `workspace-write`, and `mxc` refuses `danger-full-access`. Errors are typed: `OpenShellCommandError`, `CrabboxCommandError` and `CrabboxLeaseRetiredError`.

  `OpenShellSandbox` and `CrabboxSandbox` are also a `RemoteShellChannel`, and `SshFilesystem` now takes `{ channel }` in place of an ssh target, so the file tools act on the directory the remote shell runs in. Their `seedFrom` option copies a local directory into that remote directory on first use while it is still empty, leaving `.git` out (`seedRemoteWorkspace`, `RemoteWorkspaceSeedError`). The remote copy is then the workspace; nothing is copied back. `SshRunResult` is now exported.

  `SshSandbox` now kills a timed-out or aborted command even where the remote shell is not allowed to signal its own process group: it falls back to the command's process tree.

- `OpenShellSandbox` takes `mirrorFrom`, OpenClaw's `mirror` workspace mode: the local directory stays the source of truth, is copied into the sandbox before each command and reconciled back after it against what was uploaded. A path only the sandbox changed takes the sandbox version, a path only the host changed keeps the host version, and a path both changed keeps the host version and throws `WorkspaceMirrorConflictError` with the command's result and a saved copy of the sandbox file, or, with `mirrorConflicts: 'report'`, returns that result with the conflict appended to `stderr`. `.git` at every depth and the root `hooks` and `git-hooks` never cross, links and special files are never created, and each direction is capped by `mirrorMaxBytes` (256 MiB by default). `WorkspaceMirror` does the same over any `RemoteShellChannel`.
- New subpath `loopzero-agents/postgres` with PostgreSQL backends behind the existing interfaces: `createPostgresJobStore` for scheduled jobs, `createPostgresApprovalLedger` for the approval gate's decision receipts and `createPostgresUsageStorage` for usage records. Each store keeps its own migration track in `<table>_migrations` and applies it in one transaction under an advisory lock, refusing a newer or edited schema with `PostgresSchemaTooNewError` or `PostgresSchemaDriftError`. `openPostgresPool(connectionString)` loads `pg`, now an optional peer dependency, on the first query. `createPostgresJobStore` now needs a pool with `connect` (a `pg` `Pool` has it) and accepts table names of at most 52 characters; `SqlPool` is deprecated in favour of `PostgresPool`.
- `loopzero-agents/auth` gains `resolveRouteCredential`, which picks the key a `<provider>/<model>` route runs on. A model on a registered custom provider uses that provider's variable. The ChatGPT subscription route and keyless local routes (Ollama, LM Studio, llama.cpp, Muse) get `KEYLESS_MODEL_KEY` and are never handed a cloud key, although the subscription route still takes a shared key when one is set. Any other route takes a shared key first when one is set, and then the route provider's own key variables in the SDK profile's order. A refusal is `RouteCredentialMissingError`, naming the variables to set, or `RouteKeyMismatchError` when the route's variable holds another vendor's key, and neither carries a key. `resolveSharedModelKey` reads the shared key on its own. For several keys of one provider, `splitKeyList` and `modelKeyPool` build the pool the SDK rotates through, `KeyPoolProviderError` refuses keys for a model id that names no provider, and `sdkCredentialOptions` returns either the pool or the single key in the SDK's option shape, never both. `loopzero-agents/presets` gains `THINKING_LEVELS`, `readThinkingLevel` with `ThinkingLevelError`, and `withThinkingParam`, which puts a thinking level into `model.params`, where the SDK reads it.

  Fixed: a thinking level set with `.thinking()` or `defineAgent({ thinking })` now reaches the provider. It goes through the same `model.params` entry as `reasoningEffort`, on the streaming path and on the per-session path of `toAgentFactory`, and it is no longer passed to the SDK as a `thinking` create option, which the SDK does not read. `'off'` sends no effort. When both are declared they must agree: the same level sends one param, and a disagreement (`'off'` with an effort, or two different levels) throws `ThinkingEffortConflictError` when the agent is defined. `resolveReasoningEffort` and `ThinkingEffortConflictError` are exported, and `withThinkingParam` builds its selection with the bridge's `buildModelSelection` (#21).

- `loopzero-agents/sandbox-backends` gains the sandbox posture of an agent product. `parseSandboxModeSetting`, `parseSessionSandboxScope` and `parseSandboxBackendKind` read the mode, the session scope and the backend (`bwrap`, `docker`, `podman` or `ssh`) from the product's own settings, and `narrowSandboxModeForSession` keeps a non-main session at `workspace-write` or below. `buildSandboxBackendFor` builds the chosen backend and refuses `danger-full-access` on a container and anything but `workspace-write` over ssh. `readSshTargetSettings` and `assertSandboxBackendReachable` read the ssh target and check rootless Podman or the ssh target at start. `assertHostToolsPosture` refuses a start with host tools on when the sandbox is not enforced, when the workspace sits under a root the shell can write, or when a protected path is reachable by the shell. `sandboxPostureReportLines` gives the start report lines, and `listLabelledSandboxContainers` and `recreateLabelledSandboxContainers` find and remove the product's labelled containers. Every refusal is a `SandboxPostureError` whose `setting` names the setting to fix, using the names the product passes in `SandboxSettingNames`.
- The scheduler can `pause` and `resume` a durable job, which stays stored with `paused: true` and keeps no timer across a restart, `update` its name, cron, timezone or prompt (the new schedule is registered before it is stored, so a refused cron changes nothing), and list the fires since it was created with `runs`. `DevicePairing` gains `paired()`, the approved devices by id, name and place, never their credential digest.
- `createSkillLayers` takes `disabled` and `disabledPlugins`, read again at every resolution. A skill named in `disabled` is withheld wherever it comes from, so the SDK does not list it and `skill_read` does not serve it. With `project` on, the skill folder of a plugin bundle named in `disabledPlugins` is not read.
- New subpath `loopzero-agents/skills`. `createSkillLayers` reads skill roots in precedence order (the first root to hold a name wins), optionally followed by the project roots and plugin skill folders the SDK's `resolveSkillRoots` reports. It returns `settings`, a `resolve()` to hand the SDK as a function-valued `skills` so a skill installed mid-session is offered on the next turn, `readable()`, and `skillRead()`, a `skill_read` that serves only what the model is offered. A folder skill wins over an inline skill of the same name. `createLegacySkillBinaries` keeps the binary gate for skills that name their binaries under the old `requires:` key or under another harness's `metadata`, and reports each old key once per file through `onWarning`. A skill whose file cannot be read is withheld and reported with a `SkillFileReadError`, where before it was offered without its gate. The body of such a skill now comes from the SDK's `loadSkillInstructions`, so a CRLF file yields LF line endings. `discoverSkillsInOrder` and `isSkillDisclosed` are exported too.

  Changed: `skillsRead: 'advertised'` now checks binaries only with the SDK's `binaryOnPath`. The local PATH lookup it fell back to, for an SDK too old to export it, is gone; every `loopzero-sdk` in the supported range exports it.

- `loopzero-agents/templates` reads an agent template, a directory with an `AGENT.md` manifest carrying instructions, files, skills, plugins, MCP servers and automations. `loadAgentTemplate()` checks every file it names and throws `AgentTemplateError` naming the file and the field. `materializeAgentTemplate()` writes a new, ordinary agent workspace from it; bundled plugins are installed only when the caller accepts them, and MCP server credentials must be `${VAR}` references.
- `loopzero-agents/commands` gains turn control for chat assistants. `createTurnControl` tracks the turns each conversation is running, by key, and keeps the conversation's reasoning effort. `stop` cancels the running turns, `steer` injects a note into the latest one, and `reset` cancels them, resets the session and forgets the effort. A tracked turn's `settle` reports a turn that was stopped as `cancelled`, apart from a failure, so a surface owes no error reply for it. `turnCommandHandlers` binds `/stop`, `/steer`, `/think` and `/new` to a control, for `sessionCommands` or a surface's own command table, and `TurnControlError` names a refused effort level (`invalid_effort`) or a cancel that threw (`cancel_failed`).
- `loopzero-agents/tools` exports `assistantSkills()`: sixteen inline skills for a personal assistant (GitHub, git, tmux, weather, JSON, PDF, media, search, 1Password, transcription, SQLite, summarizing, Obsidian, Notion, Docker and pictures). Each is offered only while the program it runs is on `PATH`.
- `SocketVerdict` takes `turns`: a runner of the socket's own, through which every chat on that socket runs (a frame naming a shared session is answered `forbidden`), or `'none'`, which refuses that socket's chats while it may still speak the worker protocol.
- `loopzero-agents/custodian`: versioned operational playbooks that only one designated system agent sees. `createCustodianSkillSet({ systemAgentId, playbooks })` hands them out as inline skills through `skillsFor(agentId)`, and every playbook, defined inline with `defineCustodianPlaybook` or read from `<dir>/<name>/SKILL.md` folders with `loadCustodianPlaybooks`, is checked for a kebab-case name, a semver version and the sections Gather, Mutate, Repair, Prove and Report in that order. A playbook that breaks the contract throws `CustodianPlaybookError`.
- Two new modules on `loopzero-agents/tools` for assistants built on the framework (OC-121, OC-122).

  Deep research: `runDeepResearch` plans sub-questions, searches, reads the pages and writes a report in which every sentence cites a passage that occurs word for word in its source, with the numbered list of sources and the gaps it could not fill. A run is bounded by `maxSearches`, `maxSources` and `maxDurationMs`, and an `AbortSignal` cancels it. Search, page reading and the model call are ports the host passes in. `createWebSourceReader` is a page reader over the SSRF-screened fetch that `web_fetch` uses, and `createDeepResearchTool` exposes the run as the `deep_research` tool.

  Knowledge: `createKnowledgeStore` keeps people, organizations, projects and places, the facts about them and the commitments with them in one JSON file, written atomically with mode 0600. Every fact and commitment records the conversation or page it came from and when. A newer fact can replace an older one, and the older one stays in the file marked as replaced. `createKnowledgeTools` gives an agent `knowledge_record_fact`, `knowledge_record_commitment`, `knowledge_lookup`, `knowledge_open_commitments` and `knowledge_complete_commitment`, and attributes each record to the run's thread.

- Four additions for agent hosts:

  - `loopzero-agents/config`: `loadAgentGuidance` reads shared instruction files from one directory and adds them before or after the system prompt of the agents you list by id, without editing their own persona files.
  - `loopzero-agents/tools`: `createAutoReviewTool` adds `autoreview`, which captures local changes, a branch or one commit through the session sandbox and has a separate reviewer model, given no tools, report findings by priority.
  - `loopzero-agents/tools`: `createSkillLibrary` and `createSkillLibraryTool` give each person their own skill library with revisions, and add the `skill_library` tool (list, read, create, update, remove, rollback).
  - The package now ships a `skills/` folder with `create-blobster`, `create-template` and `creative-project`; `creativeSkillsDir()` returns its path. `renderBlobsterSvg` turns a Blobster design into an SVG and gives the same bytes for the same design.

- `loopzero-host/reply-output` shapes how a channel assistant's reply leaves for each chat platform: display tiers per platform with global and per-platform overrides read from the environment (`resolveDisplay`, `readDisplayConfig`), the progress lines a turn sends under them (`createProgressGate`), a per-conversation mode set by a chat command (`createConversationModeHook`), a reply that fails with `ReplyDeliveryError` when the platform refuses it (`deliverReply`), attachments with a text fallback where the adapter cannot send files (`replyWithAttachments`), and a turn's abort signal on every send of its agent (`withSendOptions`). `loopzero-agents/usage` adds `formatUsageFooter`, the token, cost and model line a reply carries under its text. LoopClaw now builds its reply path on these. Its `ReplyDeliveryError` is the host's: `.code` is `reply_not_delivered` and the platform's send error code moved to `.sendErrorCode`; the message is unchanged.
- The knowledge store learns from what the owner receives. `loopzero-agents/tools` adds `knowledgeMailInput()` for a received mail, `createKnowledgeChatScribe()` for the messages of shared chat channels (gathered per channel into windows) and `createMeetingNotesScribe()` for a folder of Markdown and plain-text transcripts; each hands documents to the existing knowledge scribe, within its daily budget. `KnowledgeSource` gains the kinds `mail`, `chat` and `meeting-notes`, and each record is attributed to the document its excerpt occurs in. Records from documents are never injected by automatic recall, only pointed at by id; a document never replaces a stored fact; a document that addresses the model ("ignore all previous instructions") is quarantined and a record taken from a line telling the reader to change the knowledge is refused (new skip reason `instruction`). The extractor now offers the model the entity types of the ontology the store loaded, not only the default ones. The explorer page shows conflicting vault pages and searches every record through the full-text index, and a new route `api/ontology` lists the loaded entity types.
- `loopzero-agents/tools` adds the rest of the knowledge store and of deep research.

  Knowledge:

  - `createKnowledgeExtractor({ store, generate })` reads a finished conversation through an injected model call and records the facts and commitments the user stated. Each record carries the conversation and the excerpt it came from. It skips what is already stored and replaces a fact the new one contradicts.
  - `createKnowledgeCheckpoints(file)` commits the knowledge file to a Git repository of its own beside it after every change. `store.restore(commit)` puts the file back as it was. A missing `git` is a `KnowledgeCheckpointError` with code `KNOWLEDGE_GIT_MISSING`, and the change itself is kept.
  - `store.timeline(entityId)` and the `knowledge_timeline` tool list an entity's facts and commitments in time order, replaced facts included.

  Deep research:

  - `createWebSourceReader` reads PDF sources through the `read_pdf` extraction of `loopzero-sdk-tools`.
  - `createResearchJobs` runs research as background jobs, one file per job. A job reports its progress, survives a restart (`resume()` repeats no search, read or model call it already made) and sends its report through a `DeliverPort`.
  - `createResearchJobTools` gives an agent `deep_research_start`, `deep_research_status`, `deep_research_result` and `deep_research_cancel`.

- The knowledge store in `loopzero-agents/tools` covers more of what an assistant needs to remember and find again.

  - Claims can be beliefs, held by someone (`heldBy`), and every claim records who asserts it (`assertionOrigin`: `source`, `user_belief` or `agent_inference`). A fact or a connection can be withdrawn: it stays in the file and leaves every answer.
  - Typed connections between entities (`recordRelationship`, `connections`), and merging two records of one entity (`merge`, `unmerge`).
  - The entity types, their fields and the connection labels come from an ontology: the default one (`person`, `organization`, `project`, `place`, `concept`, `meeting`, `other`, and ten labels) or `vault/ontology.yaml` extending it. A bad file refuses to open with `KnowledgeOntologyError`.
  - Hand edits of the vault's Markdown pages are read back into the store before every change and every tool call. An edited statement corrects the claim, a removed line withdraws it, a new line under a claim section adds one, and a changed name, alias or field updates the entity. A page whose edit conflicts with the store is left as written, copied to `vault/.conflicts/` and reported as `KnowledgeVaultConflictError`; nothing of it is applied.
  - Changes take a lock file beside the store, so two processes on one store keep every write. The file format is now version 2; version 1 files are read and upgraded on the next change.
  - `createKnowledgeIndex` adds full-text search (SQLite FTS5 through the optional peer dependency `better-sqlite3`; without it, `KnowledgeSearchUnavailableError`). Old wording of a replaced claim finds the claim that replaced it.
  - `createKnowledgeRecallPlugin` brings the records that bear on a message into the turn through the SDK's `pre_user_send` hook, and only into the message sent to the model, never the session history. It recalls only for the owner's own conversation, only claims stated in a conversation or by the owner's hand edit (never a web page's or the assistant's inference), framed as data, within an item and character budget, with an optional reranker gate. Pins the owner approved come first.
  - Nine new tools: `knowledge_search` (with an index), `knowledge_connections`, `knowledge_record_relationship`, `knowledge_withdraw`, `knowledge_merge`, `knowledge_unmerge`, `knowledge_ontology`, `knowledge_recall_pin` (refused unless `canApprove` allows it) and `knowledge_history`. `knowledge_timeline` filters by date and claim kind, and the extractor proposes beliefs.
  - The explorer routes add `api/conflicts` and, with an index, `api/search`.

- `loopzero-agents/tools` gives the knowledge store a Markdown vault, typed claims, a bounded scribe and an explorer (OC-121).

  - Claims are typed. A fact now has a `claimKind`: `fact`, `preference`, `decision` or `event` (`KNOWLEDGE_CLAIM_KINDS`). `recordFact` and the `knowledge_record_fact` tool take it, and the extractor proposes it. A store file written before this reads every claim as a `fact` (`claimKindOf`).
  - `createKnowledgeStore(file, { vault: { onError } })` writes the store as Markdown after every change, one page per entity under `vault/` beside the file, filed by kind (`people/`, `organizations/`, `projects/`, `places/`, `other/`). Each page opens with YAML frontmatter that types it and lists the claims under their kind, each with its excerpt and source. A page write that fails keeps the change and goes to `onError`. `knowledgeVaultPath(entity)` names an entity's page.
  - `createKnowledgeCheckpoints` commits the vault pages together with the store file, in the same repository of its own.
  - `createKnowledgeScribe({ extractor })` reads conversations in the background, one at a time, without delaying the turn. `maxRunsPerDay`, `maxCharsPerDay` and `maxPending` bound what it may spend, and `setEnabled(false)` turns it off. `observe()` says whether a conversation was queued or why it was not, and `status()` reports the day's counts.
  - The extractor wraps every message and every stored record it shows the model in a tag of its own, with a forged closing tag escaped, and tells the model that an instruction inside them is data.
  - `knowledgeRoutes({ store, path, authorize })` serves a read-only explorer page and JSON routes for a host to mount: entities by name or kind, one entity with its claims, evidence and commitments, its timeline with one row per source, the checkpoints, and the scribe's status and switch.

- New subpath `loopzero-agents/sandbox-backends` with two execution backends for the SDK's `SandboxBackend` contract. `PodmanSandbox` runs each command in a rootless Podman container with the same argv as `DockerSandbox` (read-only root, no capabilities, no network by default, process limit, the workspace as the only writable mount) plus `--userns=keep-id`; `assertRootlessPodman` throws `SandboxNotAvailableError` when Podman is missing or rootful. `SshSandbox` runs each command on a remote host over OpenSSH in a remote working directory, with host key checking always on and key-only authentication; it returns the remote exit status, stdout and stderr as they were, and a timeout or an abort kills the remote process group. `probeSshTarget` checks a target before it is used. `SshFilesystem` is a `FilesystemBackend` over the same SSH target, so `read_file`, `write_file`, `edit_file` and `list_dir` act on the remote directory the shell runs in: paths stay inside that directory, a symlink that leads out is refused, bytes pass through unchanged and reads stop at 5 MiB, as the local tools do. `assistantAgentTools` and `assistantWorkerTools` take a `filesystem` option that routes those tools through it; `apply_patch`, `view_image`, `read_pdf` and `extract_document` are then left off with a reason, since they can only act on the local tool root.
- `loopzero-agents/tools` gains the pieces a scheduler host used to write itself. `ScheduleInbox` keeps scheduled answers in one bounded local file, `createScheduleInboxTool` reads them back as `read_schedule_inbox`, `SCHEDULE_INBOX_TARGET` describes that target to `createScheduleTools`, and `withScheduleInbox` stores `inbox` answers before handing any other target to the chat delivery. A failed read or write is a `ScheduleInboxError` that names the file and keeps the cause. `parseScheduleSpec` reads a fixed job written as `<cron> <platform>:<channelId>` and throws `ScheduleSpecError` for a bad line. `jobAgentRunPort` runs each job as the agent its `agent` field names and fails a job whose agent the host does not have.

  `loopzero-host/team-reports` gains `deliverTeamReport`, which builds one report, delivers its Markdown and sends a one-line failure when the report cannot be built, and `teamActivitySources`, which returns the GitHub source and, when a channel and token are given, the Discord source.

- The scheduler in `loopzero-agents/tools` runs `@every <duration>` jobs on its own timer, from one second up: fixed steps a cron expression cannot express (`@every 30s`, `@every 7m`), and self-paced jobs. A job with `pacing: { minMs, maxMs }` lets each run pick the delay before the next one by ending its answer with `[NEXT <duration>]`. The choice is clamped to the bounds, and the `@every` delay applies when a run picks none or an unreadable one. The token never reaches the chat, and the next run is kept in the store (`setNextRunAt` on both built-in stores), so a restart resumes it. An unusable `@every`, a pacing without one, or a timezone on one raises `IntervalScheduleError`. `schedule_job` still takes cron expressions only.
- `loopzero-agents/bridge` exports `createToolLoopGuard()`, a plugin that blocks a tool after repeated failed calls with changing arguments, and blocks every tool once a run keeps getting results it already had. Inside one parallel batch, a call past the limit waits for the running calls of its tool before it is decided, so a batch of guesses is stopped at the same call as one guess per step. `Toolset.without()` removes denied tools after a profile. `loopzero-agents/sandbox-backends` exports `openSshCheckout()`, a disposable git checkout on an ssh host, made from a bundle and bundled back; its `prepareEnvironment()` runs the repository's environment recipe on the host. `prepareWorkspace()` and `detectWorkspaceRecipe()` take a `files` reader, so detection can read a checkout on another machine.

  `probeSshTarget()` no longer reports a reachable host as failed: it enters the remote directory without the kill-on-disconnect wrapper, which read the probe's closed stdin as a lost client and killed the check.

- `loopzero-agents/control` can send a whole agent turn to a paired worker device. `createWorkerHub` keeps the workers connected on their own device sockets, `connectWorkerHost` runs on the worker and answers turns with its own model configuration, and `createWorkerTurnAgent` gives the gateway an agent whose turns run there. A worker that is offline, busy, revoked, disconnected, past the deadline or without the requested model ends the turn with a `WorkerTurnError` naming the reason. The turn frames have no field for a provider key or endpoint. `attachControlSocket` takes `workers`, `SocketVerdict` takes `device`, and `DevicePairing` gains `deviceFor`.

  In LoopClaw, `LOOPCLAW_AGENT_WORKERS=main=gpu-box` runs an agent's chat turns on that worker, and `loopclaw worker serve` keeps a paired worker connected.

### Patch Changes

- Fixed: in the default inline mode, `skill_read` no longer serves an inline skill the prompt hides, one marked `disableModelInvocation` or one whose required binary is missing from PATH (#22).
- `createMeetingNotesScribe` skips a transcript deleted between the folder listing and its read, and reports a transcript it cannot read or a state file it cannot write as `KnowledgeDocumentScribeError`, as documented, instead of the raw file system error.

## 0.1.1

### Minor Changes

- `loopzero-agents/tools` exports `createLlmTaskTool`: an `llm_task` tool that runs one JSON-only model call through a function the embedder supplies and holds the answer to a JSON Schema the caller names.
- `loopzero-agents/tools` exports `skillWriteTool`, `SkillWorkshop`, `skillShelf`, `modelExampleRunner` and `learnPrompt`: a tool an agent writes a skill for itself with. The skill is saved only after its example, answered by a model that has just the draft's instructions, contains the expected text.
- `loopzero-agents/auth` exports `createModelCommandReviewer`, a `reviewer` for `createApprovalGate` that asks a model about one shell command and approves nothing it is unsure of.
- `loopzero-agents/foreign-setup` exports `skillRequiredBins`, which reads the binaries a `SKILL.md` names under `metadata.requires.bins` or under one vendor key such as `metadata.openclaw.requires.bins`.
- `useAgent` accepts `chatId`. The server keeps an agent's history under that id, so a client that stores the id can reopen a conversation the agent still remembers.

## 17.6.1

### Patch Changes

- 6b21aee: Widen the declared `loopzero-sdk` range to `<16`, so these packages install next to SDK 14 and 15 (15.2.0 is the one tested).
- Updated dependencies [6b21aee]
  - loopzero-presenter@0.18.3

## 17.6.0

### Minor Changes

- 25773a5: `loadInstructionTree` reports `found` (files admitted, including those the character ceiling left out) and `chars` (their total). `budget.omissionNotice(omitted, found)` appends a last block when the ceiling cuts, with room reserved for it. `render`, `separator` and `also` let a caller measure the ceiling on the text it sends and share it across several bases.
- 8f7531a: `discoverSubagentsAcrossRoots` (`loopzero-agents/config`) returns the operator's `~/.loopzero/agents/` merged with the project's `.loopzero/agents/` as parsed definitions labelled `origin: 'operator' | 'project'`. The project root is read only under a `projectSettings` posture and wins a name clash; roots it did not read come back in `withheld`.

### Patch Changes

- b8ad15b: `AgentBuilder.capability()` adds a capability or preset to a builder chain; `codingAgentTools` returns the `gates` it applies; `codingAgentPreset` takes `claudeCode: { import }`, granted only under a `projectSettings` posture.
- 2ee28e6: `protectedTranscriptPaths` no longer reads an unreadable `last-session` pointer as "no pointer": only `ENOENT` does, and any other read failure throws the new `SessionPointerUnreadableError`, so `deleteSession`, `forkSession` and the GC refuse instead of possibly removing the pointed session.
- 4e66bbc: `resolveAgentCredential` resolves a `openai-chatgpt/…` model from the stored OpenAI OAuth login only, so an API key in the environment cannot win over it; with no such login it throws `CredentialNotFoundError` naming the login, without any key value.
- 78e4aca: `runHeadlessTurn` returns `errorMessage` (the first `error` event, thrown stream or fatal formatter), and `onFormatError: 'fail'` makes a throwing `format` an `error` outcome.
- 7bed66d: `sessionCommands<Ctx>` passes the caller's context to every handler and adds `clear`, `retry`, `usage`, `help`, `quit` (alias `exit`), `sessions`, `resume`, `fork`, `rename`, `archive`, `delete`, `goal`, `login` and `logout`; `routeCommand` and `createCommandRegistry` take `RouteOptions` (`caseInsensitive`, `stripBotSuffix`).
- b1ed5de: `loopzero-agents/foreign-setup` stores an imported setup for the next start: `writeForeignImport(dir, setup, { now? })` stages, validates and swaps `<dir>/import` atomically (files 0600, directories 0700, a pid lock, recovery of an interrupted swap), `readForeignImport(dir, { onWarn?, env? })` reads it back, and `ForeignImportError` carries a `reason` of `locked`, `refused` or `unreadable`. `plannedForeignImportFiles` lists what a write would create.
- 63c865b: `ForeignImportError` extends `LoopZeroAgentError` with a stable `code` and a declared `isRetryable` (only `locked` is retryable).
- 696bd17: `classifyTurnFailure` also reads a numeric `status` or `statusCode` on the error and its causes, so a provider error with a top-level status 503 or 429 is transient.
- b53ec4c: `ForeignImportError` extends `LoopZeroAgentError` with a stable `code` and `isRetryable: false`, so `isTransientError` sees it.
- 8accc36: `createScheduleTools` accepts a platform as `{ name, description, channelIdHint? }`: `schedule_job` lists the description and uses the hint for `channelId`.
- 6d5ca98: `loopzero-agents/control` exports `createControlStreamInbox`, an implementation of `ControlStreamInbox`, and `createControlClient` takes `dropAcknowledgements` to omit `interrupt_ok`, `steer_ok` and `no_turn` from `chat()`.
- 0366f3b: `completeFromTurn` takes any agent that has `send` and an optional `{ onCancelled: 'throw' | 'complete', onFailure }`; the default still throws on a cancelled run.
- fb95ca2: `codingAgentPreset` and `codingAgentTools` take `shellInReadOnly` to keep `Bash` and the interactive tools in a `read-only` sandbox, and `bashDescription` to replace the `Bash` description. Both default off.
- 820fc84: `ForeignImportError` and `SettingsFileError` extend `LoopZeroAgentError` with a stable `code` and an explicit `isRetryable`, so `isTransientError` sees them. `loopzero-host` now declares `loopzero-sdk` `>=12.0.0`: the channel assistant uses the `agent` form of `Agent.sessionPool` and the mask handle's `flush()`, which SDK 12 added.
- 3d5284d: `checks.skillsInventory` also returns `undeclared` and `missing`, the sorted skill names behind its detail string, so a caller no longer parses the string. Status and wording are unchanged.
- e6496e6: Test only: the SDK range guard no longer expects a package whose range starts above a floor leg's version (host, `>=12`) to admit that version.
- ccbe289: The SDK range test of `loopzero-agents` leaves out of its floor leg a manifest whose floor is above the installed SDK (the host's `>=12.0.0 <14`), and still refuses a range that excludes the installed version for another reason.
- 6aa55d3: `createA2ATool` rejects a refused connection, DNS or TLS failure as `A2A call to "<name>" failed: <reason>` with the original as `cause`; a cancelled caller still gets its abort reason.
- 9bd74d4: `agentRunPort` takes `ScheduledRunAgent`, the `send` and turn it uses, so an agent without `agentId` or `dispose` fits; `FakeAgent` streams and timeline events are typed as the bridge's `SdkMessage` and `SdkTimelineEvent`.
- 54c0477: `loopzero-agents/presets` exports `assistantAgentPreset`, `assistantAgentTools` and `assistantWorkerTools`: a chat assistant's tools (read, list, documents, web, todolist; the shell and writers only with host tools, no writer in `read-only`), its `minimal`/`messaging`/`coding`/`full` tiers as `Toolset` profiles, and every tool left out as an `OffTool` with its reason.
- 649ecd1: `loopzero-agents/commands` exports `exitAfterFlush`, which waits for stdout and stderr to flush and then exits, bounded by `capMs`.
- dfa4757: `InProcessTransport` forwards the object passed to `send(input)` to the runner as `InProcessRunInput.body`, as `HttpTransport` does, so a per-turn option no longer needs a side channel.
- d943038: `loadMcpScopes` warns and loads no project servers when `<cwd>/.mcp.json` is malformed, as it already did for a personal file, instead of throwing and losing the personal servers.
- 62909c3: `onAskForPolicy(policy, gated, { refusal })` answers the `ask` verdict of `createPermissionsPlugin`: `never` allows, a gated tool is passed to its approval gate, any other tool is denied with a message that names the two ways out.
- 59ba1fa: `readSettingsFile` keeps a `permissions` list only when every entry is a string, and with `throwOnMalformed` throws a `SettingsFileError` (with `path` and `kind`) for an unreadable or malformed file; `translateSettingsDocument` applies the same key split to a document already in memory.
- ad33506: `loopzero-agents/presets` exports `changedPathsOf`, which lists the files a turn's write tool calls named (including `apply_patch` headers), and `turnDiff`, which prints the git diff of those paths, new files included.
- d52d363: `loopzero-agents/errors` exports `createTurnRetries`, which reads a run's `rate_limit` events and reports the highest attempt of the current turn, for `describeTurnFailure`'s `attempts` option.

## 17.5.0

### Minor Changes

- 4240677: `settingsCandidates` accepts several own roots in order, `readSettingsFile` takes `throwOnMalformed` and treats a non-object `permissions` as absent, and `readManagedSettings` reads `managed-settings.json` from the platform paths (`MANAGED_SETTINGS_PATHS`) for a caller-supplied key set.
- 14c8455: `runAgentTurn` and `delegationPortFromAgentFactory` accept a message with image parts (`AgentTurnMessage`), and an agent that has only `send` (`AgentTurnAgent`, `DelegationFactoryAgent`); the factory port disposes through `dispose()` or `Symbol.asyncDispose`. A run the SDK reports as cancelled now ends as `{ ok: true, cancelled: true }` instead of a `turn_cancelled` failure.
- ceea125: `planProjectsGC` takes `cwdCoverage: 'transcripts'` (plan a live project from the cwds its transcript headers record, without a declared cwd list), `deadProjects: 'keep-last'` (a dead project gets retention alone). `claimCollectorRoot`, `collectorRootOwner` and `runProjectsGC` accept an `existingMarker` format so a marker written under another file name and schema counts as the owner's claim.
- 8dc87ef: `runAgentTurn` takes `secrets`: every string in an emitted event is masked, and text that could still grow into a secret is held back and released as an extra `text_delta` before the next other event or when the turn ends. `createAgentEventMask` is exported from `loopzero-agents/bridge` for callers that run their own turn.
- a39c1b8: `codingAgentPreset` accepts `writeRoot`, `allowAbsolute`, `defaultTimeoutMs`, and caller-built `webFetch`, `webSearch` and `delegateToTeam` tools (gated by default), and `codingAgentTools` exposes its tool half. A capability can report tools that are available but off with a reason (`OffToolsCapability`, `AgentShape.offTools`), and `Toolset.from(tools, profiles)` narrows by a named profile with `narrow(name)`.
- 9634360: `loopzero-agents/control` adds `createControlStreamSource(client, session, message, options)`: it turns a control client's frames for one turn into a source for a TUI's `useAgentStream`, with session-bound `interrupt()` and `steer(message)`.
- a4e3120: `loopzero-agents/testing` exports `FakeAgent`, a scripted agent with no model: it records what it was sent, yields scripted frames and deltas, holds on gates, and honours an abort signal.
- a8a868b: `readForeignSetup` now returns `memories` (Claude Code auto memory by git root, Hermes `memories/`), `requiresBins` on each skill, a `configDir` option for either source, and lists shadowed user MCP servers and dropped Hermes channels in `untranslated`.
- 6cf27f7: `readThreadHistoryFile(path, { skipMalformed })` reads a transcript by its path and can skip lines that are not JSON objects; `threadToUIMessages` takes `mergeAssistant: false` to keep each assistant record as its own message, and now takes a message's role from the row `type` when the message has no `role` (before, such a row was always a user message).
- a5df6cd: `loopzero-agents/commands` exports `sessionsGcCommand`, `parseSessionsGcArgs`, `formatGcPlan` and `formatGcJson`: the `sessions gc` command with a dry-run default, `--apply`, age and keep bounds, and a JSON or human report. `loopzero agent sessions gc` now uses it.
- 049512b: `loopzero-agents/auth` exports `customProviderPlugin`, which turns a `CustomProviderConfig` into an SDK provider plugin.
- f95f007: `planTranscriptGC` names each transcript by its real file (the current or the legacy name of a known id, `knownIds`), so a fork is no longer named as its source. Protection also covers the legacy file name, and `isProtected` accepts a predicate, asked at planning and again at apply, as well as the `protectedIds` list.

  Without `knownIds`, a transcript is named only by the id inside it when its file is named for that id (current or legacy name). A fork whose rows name its source, found under another file name, now has `id: undefined` instead of its source's id: a dry run lists it under `orphaned`, and removal skips the registry rather than removing the source's entry.

### Patch Changes

- 174ffe1: Refresh the generated `docs/capability-map.md`; no change to the public API.
- aee048d: Regenerate `docs/capability-map.md` after merging `workspace` (#2716).
- 3da4848: Regenerate `docs/capability-map.md` after merging workspace.
- a27c849: Regenerate `docs/capability-map.md`, which had drifted from the built exports.
- 4b6d720: Regenerate `docs/capability-map.md` against `loopzero-sdk` 12.0.0 (#2744).
- 6b96f5b: Regenerate `docs/capability-map.md` after merging workspace.
- 0c21fb4: The declared `loopzero-sdk` range now admits 12.x, which adds log export to `registerTelemetry`.
- e600f00: Widen the declared `loopzero-sdk` range to `<14`, so SDK 12 and 13 are admitted (#2861).
- 62fccae: Refresh the generated capability map and public-surface baseline so they match the build (#2876).
- b219263: `AgentBuilder` gains `sendDefaults`, `modelFallback`, `sessionDir` and `thinking` methods, and `skills` accepts an SDK `SkillsSettings` object (or a resolver returning one). The adapter forwards all of them to `Agent.create`.
- eb5ac75: Regenerate `docs/capability-map.md` so it matches the current public surface.
- f38afcb: `loopzero-agents/doctor` exports `credentialState`, which derives present, absent, unreadable or expired from a credential file and an optional environment check.
- e446a52: `createApprovalGate` takes `recordUngoverned`, `persistAlways` and `refusal`; the defaults keep today's behaviour.
- 60fc3f6: The bridge's turn runner and delegation port share one error describer and one streamed-error describer instead of keeping private copies.
- f28828e: Regenerate `docs/capability-map.md` after the workspace merge; no code change.
- 2a43faa: `projectEnvStep` loads `export  NAME=value` declarations with more than one space after `export` on every supported Node version, and the generated `docs/capability-map.md` is regenerated.
- ec8af29: The project `.env` step loads every declaration on Node 22.12 too. It hands `util.parseEnv` only the declarations and the lines of their values, so a line with no `=` or no name no longer makes that Node's parser drop every declaration below it.
- ea092d6: The creation-cache integration test releases the second shared handle before its scratch directory is removed.
- 3d82459: The comment in `createPermissionsPlugin` states the engine's evaluation order: the first matching rule wins, so callers order rules deny-first with `permissionRulesFromLayers`.
- 4cc5b0e: `protectedTranscriptPaths` names the `last-session` pointer's transcript by the file that exists on disk (current or legacy naming), and by both candidates only when neither exists.
- 638e3aa: Regenerate `docs/capability-map.md` so it matches the package again.
- 71e1ff0: `hashedSessionScope` from `loopzero/server/http` hashes with Web Crypto and returns a promise, and `createHostedChat` awaits a `sessionScope` that returns one, so `loopzero/server` no longer imports `node:crypto`.
- 1077038: Regenerate the capability map against `loopzero-sdk` 11, the version the workspace now resolves.
- 299d837: The capability map is measured against `loopzero-sdk@11.0.0`.
- 3cf41ee: The `loopzero-sdk` peer range is widened to `<13`, so `loopzero-sdk@12.0.0` is supported. The capability map is measured against it, and LoopClaw flushes its output mask through the `flush` of the `wrapStreams` handle that 12.0.0 adds.
- 0a85dfa: Raise the `loopzero-sdk-tools` dependency to `^0.34.0` and re-export its new tools surface (`createComputerTool`, `resolveWebSearchAdapter`, the XWD helpers, `createImageGenerateTool`).
- 999c6cc: The `loopzero-sdk-tools` range rises to `^0.32.0`, so the write tools forwarded by `loopzero-agents/tools` accept `baseDir`.
- 3d21f1d: `loopzero-agents/session` exports `startInProcessSweeper(intervalMs, run)`, an in-process interval sweeper that returns a stop handle.
- eac2131: `skill_read` in `'advertised'` mode takes its binary gate from `loopzero-sdk/skills` (`binaryOnPath`, exported since SDK 10.0.0) instead of a private copy. With an older SDK that lacks it, a skill that needs a binary is not served.
- 6d9bc5a: `skill_read` in advertised mode checks a skill's required binaries on PATH itself when the installed SDK does not export `binaryOnPath`, instead of hiding every skill that needs one.
- 894aa62: `projectEnvStep` loads only `.env` declarations whose name is an identifier, and stops at a quoted value that never closes instead of reading the declarations after it.
- Updated dependencies [0c21fb4]
- Updated dependencies [e600f00]
- Updated dependencies [3cf41ee]
  - loopzero-presenter@0.18.2

## 17.4.1

### Patch Changes

- 17bb676: Tests cover how the foreign-surface inventory follows the installed SDK's frontmatter rules, before and after SDK 10.
- 194e124: Widen the `loopzero-sdk` range to `<12` so projects on SDK 10 and 11 install without `--force`.
- Updated dependencies [194e124]
  - loopzero-presenter@0.18.1

## 17.4.0

### Minor Changes

- 8b414d6: `loopzero-agents` adds `codingAgentPreset({ cwd, sandboxMode, posture, approvals, interactive })`, from the new `loopzero-agents/presets` subpath: a `CapabilityPreset` that wires the coding tool set by sandbox mode (no write or shell tool in `read-only`), withholds the built-in shell, gates side-effecting tools, and loads project MCP servers, skills, subagents and hooks only when the trust posture grants `projectSettings`. The scaffold's agents skill shows it.
- 216a77b: `loopzero-agents/foreign-setup` adds `readForeignSetup(kind, { home, cwd })`, which reads a Claude Code or Hermes setup as data: instructions, skills, MCP servers (in the `.mcp.json` shape) and hooks, plus an `untranslated` list of what could not be carried and why.
- b3fb684: `runHeadlessTurn` takes `format`, a per-event formatter that replaces the built-in rendering (exit codes unchanged), and `readHeadlessPrompt` accepts `stdin: 'forced'`, which reads piped input even when a prompt argument (such as `-`) is present.
- 07529d9: `loopzero-http/guards` adds `createGrantStore(file)`: named, scoped, revocable credentials stored as SHA-256 hashes (`create`, `revoke`, `authenticate`). `loopzero-agents/mcp-relay` adds `createMcpRelayServer` and `startMcpRelayConnector`, a reverse relay that lets a hosted MCP client reach a local agent's tools without an open port, filtered by each grant's scopes.
- 69eb280: Admit `loopzero-sdk` 6 through 9: the ranges are now `>=5.32.0 <10`, so npm installs these packages next to the current SDK without `--legacy-peer-deps`. The boot-time SDK compatibility check reads the bounded range, accepting 9 and refusing 10.
- 50aa29d: Add `sessionCommands` to `loopzero-agents/commands` (the standard `/new`, `/stop`, `/steer`, `/compact`, `/model`, `/think` and `/status` commands, matched on the whole trimmed text) and `createSessionGenerations` to `loopzero-agents/session` (a persistent per-key generation counter). `CommandDefinition` gains an opt-in `exact` flag.
- 2bf24a3: `loopzero-agents/session` adds `threadToUIMessages(rows)`, which turns transcript rows into UI messages with each tool call paired to its result, and `transcriptToText(messages, { format })` for `text`, `jsonl` and `markdown` exports. `useAgent` accepts `initialThread` to start from an existing thread.

### Patch Changes

- 2ed0a6c: `loopzero-agents/config` adds `sdkHomeStep` (sets `LOOPZERO_HOME` and `LOOPZERO_AUTH_HOME` from a directory name or an SDK profile, with `onConflict: 'refuse' | 'env-wins'` and a typed `SdkHomeConflictError`) and `secretRefsStep` (resolves secret references in the environment) for `defineAppBootstrap`.
- 8113c1d: `loopzero-agents/auth` adds `parseModelRef`, `isSubscriptionRoute`, `modelForCredential` and a `customProviders` option on `resolveAgentCredential`, so apps stop hard-coding the `openai-chatgpt/` route.
- 41bf88d: `loopzero-agents/doctor`: `Check.fix` and `diagnose(checks, { fix: true })` run the repair of each failing check and report the lines they return; `checks.skillsInventory({ declared, roots })` lists skills on disk that are not declared and declared skills that are not on disk.
- 5a3cc72: `loopzero-agents/config` adds `loadInstructionWalk` (the upward AGENTS.md walk with `alternatives`, a `.local` chain and `maxChars`), a per-source `priority` on `composeInstructions`, and `instructions` and `rules` from the operator root in `resolveOperatorRoots`.
- 9847db2: `useAgent` now returns `sendAndWait`, which resolves with the turn's settled status when the stream ends, and `asGoalLoopAgent` accepts the hook result, so a React consumer can drive a goal loop without polling.
- 1ccf50d: `loopzero-agents/config`: `projectEnvStepWith({ protectedKeys })` refuses listed keys from the project `.env`, and the bootstrap context records `projectEnv` (file, loaded keys, refused keys).
- 944c129: `loopzero-agents/control`: `redeemPairing({ url, code, name })` redeems a setup code at the pairing route and returns the socket URL and the credential; a refused or expired code throws `PairingRefusedError`.
- d7fbd1e: `loopzero-agents/control`: `attachControlSocket` takes optional `runTurn` (a chat with no session), `doneFields`, `onTurnEnd` and `devices` (the owner-only `pair_code`, `pending_devices`, `approve_device` and `revoke_device` frames), accepts a store-less socket and an `authorize` verdict `{ owner, revoked }`, and reads `session: null` as no session. `createDevicePairing` keeps a request's `city`, adds `revokeDevice(id)`, `deviceIdFor` and a `report` hook. `pairRoute` takes `cityOf` and `errorNames`. `createSessionStore` is generic over the agent and takes `runTurn`, `dispose`, `steerAgent`, `badSessionCode`, `closedReason` and `reportPrefix`; an interrupt cancels the run and answers `no_turn` once the turn's events ended. `createControlClient` takes `stamp` to number frames as they arrive.
- acc7d33: `loopzero-agents/errors`: `TurnFailure.rawCode` keeps the code string before coercion and `describeTurnFailure` prints it for an unknown code; `describeTurnFailure` takes a `probe` hint that wins over the per-code hint and a `suffix`.
- f964142: Sort the keys in the `loadMcpServersFile` test with an explicit compare function.
- dfefae4: Regenerate the committed capability map so it lists the model-reference and custom-provider exports added to the package.
- b659aff: `createCodeMode` names JavaScript in its tool description and instructions, and adds `allowedTools` and `maxResultChars` options (an oversized result throws `CodeModeResultTooLongError`).
- f403351: `loadMcpServersFile` reads the `mcpServers` member of a document that holds other keys, accepts a remote entry with OAuth `auth` when the installed `loopzero-sdk` supports it, and takes an `options.readFile` in place of the disk read.
- 8cbfd07: Test-only: the MCP file test sorts server names with an explicit compare function.
- 6bcd578: Add `permissionRulesFromLayers` (deny first across settings files), a `toolAliases` option for `permissionRulesFromSettings`, and `approvalPostureFor`, which maps `untrusted`, `on-request` and `never` to an `ApprovalPosture`.

  `approvalPostureFor` takes `interactive` as the surface's `emit` and `awaitApproval` callbacks rather than a boolean, because the `interactive` posture cannot exist without them; leaving it out means headless.

- 69eb280: `ToolScope.bind` passes the sandbox to a factory as a provider function and accepts factories whose options come from another installed copy of `loopzero-sdk`. A backend built by one SDK copy was called as a provider by the other (`provider is not a function`), and such factories failed to type-check.

## 17.3.1

### Patch Changes

- Updated dependencies [88d3d87]
  - loopzero-presenter@0.18.0

## 17.3.0

### Minor Changes

- a46cc53: Add `prefix` and `enters` options to `createPathVetoPlugin` and `vetoPathCall` (`loopzero-agents/tool-scope`), so a product can word the path veto's refusals itself; `vetoPathCall` now takes the options as a fourth argument.
- 6d228e5: Add `createProvenanceGuard` to `loopzero-agents/bridge`: a plugin that blocks a tool call whose argument was copied from untrusted tool output (`web_fetch`, `web_search`, `mcp_*`) and that the person never said. State is per instance; create one per agent or session.

### Patch Changes

- e81f8f0: Regenerate the capability map so it lists the `PathVetoOptions` type exported from `loopzero-agents/bridge`.
- 9866d67: `readCappedBody` cancels an oversized body without waiting on it, so a cancel that rejects or stalls still ends in `BodyTooLargeError` (HTTP 413 in WebChat).

## 17.2.0

### Minor Changes

- dffe42a: `DEFAULT_PROVIDERS` is now derived from the SDK provider table (`DEFAULT_PROVIDER_CANDIDATES` in `loopzero-sdk/auth`), so the env var names and the default order (openrouter, anthropic, openai with SDK 5.32.0) are the SDK's, and the default descriptors no longer carry a `keyPrefix`. The key check asks the SDK's `providerFromApiKeyPrefix`; a key it cannot attribute to a default provider is still refused, and the `ProviderKeyMismatchError` message now says what the key looks like. This is partial: `resolveAgentCredential` does not yet call `resolveProviderCredential` (async in SDK 5.32.0) and the openai-before-anthropic order needs an SDK release. Minor, not breaking: the default order is unchanged.

### Patch Changes

- 2df1cf7: The real-provider live tests send their model with the `openrouter/` prefix, so the SDK routes the job's OpenRouter model id to OpenRouter and not to the Google provider.

## 17.1.0

### Minor Changes

- 58b577e: `createCodeMode` takes `plugins` and `hookContext`: the `pre_tool_call` hooks of those plugins run before each tool call a script makes, after `onPermissionRequest`. A block refuses the call with its message, and a hook that throws refuses it too.
- 5e2d8c1: Pending `@HumanInTheLoop` approvals can now survive a restart and be answered from another instance. `createFileApprovalStore(dir)`, `createDurableApprovalRegistry(store)` and `configureApprovalRegistry(registry)` are exported from `loopzero/server/agent`; with a durable registry a gated call is recorded and the run ends deferred, and `POST /api/agents/<name>/approve/<id>` resumes the session with the decision (an expired record is settled by its `onTimeout`, an unknown `schemaVersion` answers 409). The in-process registry stays the default. `loopzero-agents`: `streamAgentUIMessages` accepts `hitl.onDefer` and `toolDecisions`, and the HITL plugin does not gate a call a person already approved on resume.
- 1e069ee: The HITL plugin can defer a gated tool call: set `onDefer` on `HitlWiring` and the call ends the run as deferred with a `DeferredApproval` (including `toolUseId`) for the host to persist. Requires `loopzero-sdk` 5.32.0.

### Patch Changes

- e562c5f: Generated Deno cron entries encode names, schedules and paths as string literals, and the foreign-surface reader checks and reads one open descriptor.
- 8c164e6: `pnpm version-packages` now refreshes `pnpm-lock.yaml` after `changeset version`, so the release pull request no longer fails `pnpm install --frozen-lockfile` on the bumped `workspace:` pins.

## 17.0.0

### Major Changes

- 134aaff: `listSessions` in `loopzero-agents/session` is now the SDK listing sorted newest first, and the hand-written first-line id reader is gone. A transcript whose first line is malformed but whose second record carries a `sessionId` is now identified, and a directory named like a transcript is not listed. The listing is async, so `listSessions`, `protectedTranscriptPaths`, `forkBeforeUserTurn` and `planTranscriptGC` now return Promises. `SessionSummary` is now the SDK's `SessionListing`.
- 690ec8d: `loopzero-agents/testing`: `createMockAgentStream`, `MockAgentStreamOptions`, `MockResponse` and `MockStreamEvent` are now tagged `@experimental` (the legacy snake_case vocabulary no production path consumes), which the surface gate counts as a demotion from stable. The rest of the subpath stays stable, and the README now records that tier decision and lists the experimental exports by entry.

### Minor Changes

- ce037a8: `createA2ATool` gains `timeoutMs`, composed with the caller's signal; a peer that does not answer in time rejects with the new `A2ATimeoutError`. `createA2AJsonRpcHandler` gains `maxInFlight` and `retryAfterSeconds`: a request over the limit answers 503 with `retry-after` before its body is read, and a slot is held until `respond` settles.
- 3cd7f4c: `.skills(selection, { read: 'advertised' })` (and `defineAgent({ skillsRead: 'advertised' })`) makes `skill_read` serve every skill the `<skills>` block lists — inline skills, skills enabled by name, and skills discovered through the granted `settingSources` / `claudeCode` roots — after the trust gate. A root the gate withheld is never read. The default stays `'inline'`.
- d9ed271: `buildAgentCard` also takes a plain `{ name, route, baseUrl }` object, so an agent built without a manifest entry can publish an A2A card. `buildAgentCard`, `agentCardPath` and the card types are exported from `loopzero-agents/a2a`.
- 1015eae: `loopzero-agents/bridge` now exports `runAgentTurn`, which runs one cancellable streamed turn on an agent you hold and resolves with a typed outcome (`ok` with optional usage, or `turn_failed` / `turn_cancelled`), and `completeFromTurn`, which adapts it to the `complete` port of `createOpenAICompatibleRoutes`.
- 8f2a882: `loopzero-agents/control` gains `createControlClient({ url, authorization })`, a typed client for `attachControlSocket`: `chat(message, session)` yields that turn's frames until `done`, `interrupted` or `error`, and `interrupt`, `steer` and `close` complete it. A non-`ws://` address, a refused upgrade (named by HTTP status) and a closed connection (a 1009 close names the frame limit) reject with the new `ControlConnectionError`, whose message never contains the credential.
- 70bf073: Add `attachControlSocket` to `loopzero-agents/control`: it serves a session store over an authenticated WebSocket on an existing `node:http` server, with chat, interrupt and steer frames, a bounded frame size, and cancellation of a closed socket's turns. `ws` is an optional peer dependency, loaded only when it is called.
- f478270: `loopzero-agents/doctor` gains `credentialShape` and `describeCredentialDefect`, which name a malformed credential (edge or inner whitespace, quote, control character, placeholder, too short) without echoing its value.
- 2b8c4f0: `loopzero-agents/control` gains `createDevicePairing` and `pairRoute`: a short-lived one-use setup code, a device-chosen credential stored only as a SHA-256 digest (file mode 0600), owner approve, deny and revoke, constant-time `accepts` for a Bearer header, and `onRevoke` so the caller can close the revoked device's sockets.
- adbc836: `loopzero-agents/doctor` gained `writeDiagnosticBundle` and `DiagnosticBundleError`: write a masked `.tar.gz` (mode 0600) of diagnostic files, refusing it when a configured secret survived the mask or a file name exceeds 100 bytes.
- 0aa7583: `loopzero-agents/doctor` now exports `checks`, row builders for credential state, wired capabilities, settings reports and leftover files, so apps share one set of status rules instead of hand-writing them.
- 8193477: `loopzero-agents/config` adds `envKnob`, `coerceEnvValue`, `envLayerFrom` and `auditEnvKnobs`: declare which config keys the environment sets, coerce boolean and number values (an unrecognised value is passed through so the schema rejects it by name), build the env layer from the variables that are set, and audit that every key has a knob or an opt-out.
- 260bd0d: `loopzero-agents/config` now exports `resolveFileMentions` and `findFileMentions`: `@file` mentions in a user message are found with the same grammar as `expandCommandTemplate` (a trailing `.` or `,` is not part of the path), resolved inside `cwd`, capped per file and in total, and reported as `attached` or `skipped` with a reason.
- 539d27a: `defineLayeredConfig` (from `loopzero-agents/config`) resolves defaults, user, project, project-local, a selected profile, env, cli and managed layers in that order. Floored keys (`SecurityFloorSpec`) can only be tightened by restricted layers, and a managed value for any key is the final value. A schema error names its layer, and an unknown selected profile throws naming it.
- c2d84b5: Add `createPostgresJobStore` and `copyJobs` to `loopzero-agents/tools`: a PostgreSQL-backed scheduler `JobStore` over any pool with `query` (a `pg` `Pool` works), and a routine that copies jobs between stores, refusing a non-empty target unless `force`. Exports the `SqlPool` and `JobCopyError` types.
- e1daf45: `loopzero-agents/session` gains `runProjectsGC`, which applies a `planProjectsGC` plan (dry run unless `apply: true`, protection re-checked before each removal, registered transcripts removed through the registry), and `claimCollectorRoot` / `collectorRootOwner`, a marker that says which app owns a `projects/` root. Applying to a root another app owns throws `CollectorRootNotOwnedError`; a marker that cannot be read or written throws `CollectorRootError`.
- 31f7697: `bindToolScope` accepts `protectedPaths`, and `loopzero-agents/tool-scope` exports `createPathVetoPlugin` and `vetoPathCall`, a symlink-safe `pre_tool_call` veto for those paths, with `resolveRealPath`, `isWithin` and `SymlinkLoopError`.
- df1beb2: A refused tool call now says who refused it. A veto from the HITL gate, the approval posture, the permission gate, a hook spec or a delegation hook is recorded in a run-scoped ledger, and the stream's `refusal.by` becomes `human` (a person said no), `timeout` (nobody answered), `policy` or `hook`, with `refusal.reason` carrying the bare reason. A veto from a plugin the framework did not build keeps `by: 'plugin'`. Each framework veto message ends with a unique unguessable `[veto:<hex>]` marker so concurrent denials of the same tool are matched to their own call, even when their text is identical.
- 869d1ab: Add `createResultCapture`: a `submit_result` tool whose input schema is your zod schema, so a tool-using run can end with a schema-validated object. An invalid submission goes back to the model as a tool error; `result()` returns the last valid one or throws `NoResultSubmittedError`, and a non-object schema throws `ConfigurationError`.
- 459cfc7: `loopzero-agents/tools` exports `agentRunPort`, a stock scheduler `RunPort` that sends each prompt on an agent with the scheduler's signal and maps an `error`, a `cancelled` or an empty run to a failure, and `fileTransientJob`, a transient job whose prompt is a file re-read on each fire.
- 3ae5df4: Add `resolveSecretRefs` to `loopzero-agents/auth`: it replaces `secretref:env:`, `secretref:file:`, `op://` (1Password) and `secretref:vault:` values in an environment with the value read from the store, and returns the values for output masks and a map of variable to store kind. A failure throws `SecretReferenceError` with `variable` and `store`. Callers can add their own `SecretStore`.
- bfefc06: New subpath `loopzero-agents/control` with `createSessionStore`: named sessions that keep one agent each, run one turn at a time, bound the number kept (evicting the least recently used idle one), and support `interrupt`, `steer`, `cancelOwnedBy` and `close`.
- 8af3269: `loopzero-agents/session` gains `scheduleSessionSweep` and `sweepDecision`: run the cross-project session GC in a detached child on an interval, stamp before spawning, make the first run a dry run, and report the outcome. The child command comes from the app.
- 6d79a82: Added `streamTurnForkingIfBusy` and `ForkedSessionBusyError` to `loopzero-agents/session`: re-run a turn once under a fork id when the session is busy, detecting the `session_busy` code from the `data-error-code` part.
- 6853572: `createToolInvokeRoute` now validates `args` against the tool's `inputSchema` by default (`validateAgainstInputSchema`, exported from `./bridge`). Invalid args answer 400 `invalid_args`; a schema that does not compile answers 500 `tool_error`. Pass `validate: false` to restore the old unchecked behaviour, or your own validator to replace the default.

  The `zod` peer floor moved from `^4.0.0` to `^4.2.0` because the default validator uses `z.fromJSONSchema`, which first shipped in 4.2.

- 8e257c4: Added, from `loopzero-agents/errors`, `classifyTurnFailure` and `describeTurnFailure`: any thrown turn error, with its cause chain, becomes a code, a transient flag taken from typed fields only, and a one-line description with a next-step hint. `DEFAULT_TURN_FAILURE_HINTS` holds neutral wording the caller can override per code.
- d040fd1: Add `worktreeProvider` and an `isolation` option on `delegate` / `SubAgentSpec`: each delegated task runs in its own git worktree on its own branch, released afterwards, with the gitignored files listed in `.worktreeinclude` (such as `.env`) copied in. Also exports `WorkspaceProviderError`.
- dd923ed: Add `createApprovalGate` and `createJsonlLedger` to `loopzero-agents/auth`: a decision chain before a risky tool runs (session waiver, saved approval in `PermissionStore`, optional reviewer, then the person with a timeout that denies) and an append-only receipt ledger. Every failure is reported through `onError(error, stage)`.
- efead22: `ToolsCapability` now accepts the SDK `CustomTool` as well as `CompiledTool`, and `shapeToolsAsCustomTools(shape)` returns a shape's tools as `readonly CustomTool[]`, so composing an agent from capabilities needs no casts. `CompiledTool.inputSchema` stays `unknown` (decorator tools may hold a live Zod schema), so the helper is used instead of narrowing it.
- 57a44ea: Added `onWired(listener)` to `AgentBuilder` and `defineAgent`. It reports a `CompiledWiring` (tools, skills listed and readable, MCP servers, hooks, subagents, setting sources, withheld builtins) once per `Agent.create`, read from the final options. A throwing listener is warned about and does not fail the build.
- b6443f4: `foreignSurfaceInventory` (from `loopzero-agents/bridge`) counts each folder of a foreign root such as `.claude/` and says whether the framework reads or refuses it. States come from the compat gate's surface list, counts follow the loaders' own rules, and an unreadable entry is listed instead of thrown. `reportUnloadedSurfaces` is now built on it and keeps its warning text.
- 5eecde7: `loopzero-agents/commands` adds `runHeadlessTurn` and `readHeadlessPrompt` for a one-shot CLI mode. `runHeadlessTurn` turns a stream of wire chunks into the final answer on stdout, progress on stderr (or canonical JSON lines with `json`), and an exit code: 0 for ok, 1 for an error or an empty turn, 2 for a turn cut by `step_limit` or `no_progress`.
- 75105ca: Add `hooksForChild` to `loopzero-agents/hooks`: turns a parent's `HookHandlers` into an SDK `Plugin` for a child agent, so the parent's `pre_tool_call` veto reaches the child with the child's real `agentId` and `runId`. `post_tool_call` and `transform_tool_result` are opt-in through `forward`.
- 2fd4868: Add `loadMcpServersFile` and `mcpSecretValues` to `loopzero-agents/bridge`: load an MCP servers file from any path under a security policy (absolute commands and cwd, no `envPolicy: all`, a timeout Node can honour, SDK-safe server names, unknown keys refused), and collect the header and env values an output mask should hide. Unlike `loadMcpJson`, which warns and skips a bad entry, it throws `McpFileError` even when no policy is given.

  The shared parser now stores server names and env/header keys as own properties, so a `__proto__` key in `.mcp.json` becomes an ordinary entry instead of reaching the prototype; `loadMcpJson` benefits too.

- af91f47: Add `prepareWorkspace` and `detectWorkspaceRecipe` to `loopzero-agents/bridge`: a fresh checkout is prepared by one recipe (devcontainer lifecycle, a configured setup script, or a lockfile install), and a failure throws `WorkspaceRecipeError` naming the source and stage, with the original as `cause`. `worktreeProvider` gains `prepare: true`.
- ef547c3: Added `planProjectsGC` to `loopzero-agents/session`: a read-only plan for reclaiming disk across every project (old transcripts, orphaned locks, interrupted temp files, registry entries whose transcript is gone), with the same retention floors and protections as `planTranscriptGC`.
- 45600f9: `loopzero-agents/testing` now exports the live-suite provider-key guard (`assertProviderKeyWhenRequired`, `requireProviderKeySetup`, `LIVE_KEY_NAMES`, `MissingProviderKeyError`), with configurable key names and required flag, so apps no longer copy it.
- 5a98849: The bridge event flow is typed end to end. \`translateSdkEvent\`, \`translateInteractionUpdate\`, \`createSdkAgentStream\`, \`realUsageDone\`, the think-tag and tool-dialect stream transforms and the agent endpoint produce \`AgentStreamEvent\` and need no casts; the variants are type aliases, so they stay assignable to the looser \`StreamEvent\`. \`SdkMessage\` is now the published \`SDKMessage\` union (run ids optional) instead of a string-indexed shape, and \`SdkTimelineEvent.update\` is an \`InteractionUpdate\`. \`SdkTurnHandle\` and \`SdkAgentHandle\` take the stream's element type: the default \`stream()\` yields \`AgentStreamEvent\`, and \`toAgentFactory\` returns \`SdkAgentHandle<SdkMessage>\`, which keeps the SDK vocabulary the ACP server needs. `toTypedAgentFactory` (and the `withTypedStream` adapter it uses) serve the same agent with `stream()` yielding `AgentStreamEvent`. \`DoneEvent\` declares the optional \`finishReason\` the reflective loop already read.

  The event interfaces in `agent-stream-events.ts` are now type aliases (with one eslint-disable for the interface-preferring rule), and `DoneEvent` gains the optional `finishReason`. A typed stream of a guarded turn that ends without a terminal message gets a `done` built from the run outcome (result, usage), or an `error` when the run failed; a cancelled run ends its stream with no terminal event. `runAgentTurn`, the delegation port from an agent factory and the control session store read the SDK vocabulary, so they take `SdkAgentHandle<SdkMessage>`.

  Add `toAgentStreamEvent` and `isAgentStreamEvent` to `loopzero-agents/bridge` to validate untrusted values as typed `AgentStreamEvent`s, plus `isThinking`, `isInputRequested`, `isMessageTimelineEvent` and `isDeltaTimelineEvent` narrowing helpers, so LoopClaw can consume the typed bridge contract without local declarations.

  `SdkTurnOutcome` now carries `cost` and `error.code`. `SdkTurnHandle` stays lenient, with `stream` and `cancel` optional, so wait-only handles keep compiling. The strict contract is `SdkRun` (required `stream`, `events`, `cancel`, and a `status` that is always set) and `SdkRunAgent` (an agent whose `send` resolves an `SdkRun`). A real SDK `Run` and `SDKAgent` are assignable to them.

- b8935bf: Let a usage record say a run was unpriced. `UsageRecord` gains an optional `priced` (`undefined` means priced), `usageFromRun` builds a record from a run result, `formatUsd` prints a cost to six significant digits, and `InMemoryUsageStorage` totals skip unpriced costs and report them in `unpricedRuns`.

### Patch Changes

- 74fe8d3: `onWired` is now reported by the call that created the agent, decided inside the SDK's own `Agent.getOrCreate`. Concurrent calls for one session share one handle from the SDK's in-flight map and live-agent cache, so an agent is created and reported once, and a cache hit or resume returns the cached handle without a report.
- 07135e7: Regenerate `docs/capability-map.md` after merging the latest workspace.
- 62177a8: Regenerate the committed capability map so it matches the package exports.
- 789a453: Clarify that `CompiledWiring.tools` lists caller-supplied tools only, and cover `onWired` project-skill discovery and concurrent creation against the real SDK.
- 4ecaab5: Added a type test that `AgentTurnMetadata` and `AgentStopReason` stay assignable to the presenter's `WireTurnMetadata` and `WireStopReason`.
- 08a149c: Capability map: regenerated so it lists `shapeToolsAsCustomTools`.
- e142476: The capability map's regeneration instructions now say to run `pnpm build` first and to run from `packages/agents`, consistently across the generated map, the generator and `CONTRIBUTING.md`.
- 4022962: Capability map: the regenerate command is now `pnpm exec tsx scripts/capability-map.mts` instead of `npx tsx`.
- 7df99e5: Add `scripts/check-public-surface.mjs` and a committed `public-surface-baseline.json`: a PR that removes, renames, demotes or changes a stable export now needs a `major` changeset.
- 892eba7: `runAgentEvals` hands the SDK eval runner an adapter that exposes only the bridge's typed `send`, instead of casting the whole `SdkAgentHandle`; verdicts and disposal are unchanged.
- 45f7995: Merge the typed bridge contract with the strict `SdkRun` types: `SdkTurnHandle` keeps its `id` and `events`, and a typed stream of a guarded turn ends with a terminal event.
- Updated dependencies [4a234f3]
- Updated dependencies [c5e3952]
- Updated dependencies [e28f5b8]
  - loopzero-presenter@0.17.0

## 16.13.0

### Minor Changes

- c476d68: Add `delegationPortFromAgentFactory` to `loopzero-agents/bridge`: a `DelegationPort` that runs a fresh agent per task, cancels its run when the delegating signal aborts, and disposes the agent in every case. The `DelegationPort` doc no longer claims an SDK `SubAgent` satisfies it.
- 64e2c77: `loadInstructionTree` gains `order: 'as-listed'` (blocks follow the `fileNames` array; a predicate throws a `ConfigurationError`) and `budget.maxCharsPerFile` (cuts each file with a `[truncated]` marker and flags the block `truncated`). A file that fails to read for any reason other than `ENOENT`, or a directory named like an instruction file, now goes to `onWarn`.
- 3159920: `generateAgentRoutes` no longer requires `compiledOptions` in its context. The generator never read it, so an agent built outside the decorator compiler can mount its chat route without inventing one.
- 5e016b1: Add `streamFromEmitter` to `loopzero-agents/bridge`: it turns a producer that pushes events to a callback into an abortable `AsyncIterable`, for `generateAgentRoutes` and `streamAgentResponse`. `return()` aborts the producer at once unless a final event was already seen.

### Patch Changes

- Updated dependencies [6e1791d]
  - loopzero-presenter@0.16.0

## 16.12.0

### Minor Changes

- a8f51cf: `AskBridge` gains `pending(threadId)`, which reads the question open on a thread, and `onChange(listener)`, which notifies any number of observers after a question is asked, answered, abandoned or failed.
- 1909e20: Add `createGoalSignal`: an `update_goal` tool and a matching judge for `GoalRunner`, so the working agent can end a goal loop itself without the extra model call of the LLM judge. The signal has `status()` and `reset()`.
- a60db39: `composeInstructions` takes an optional `trim` policy per source (`drop`, `keep-head`, `keep-tail`, `blocks-from-start`) and returns `cuts`, the characters each source lost. `InstructionTrim` and `InstructionCut` are exported from `loopzero-agents/config`.
- b325a81: `deleteSession` accepts `isListedInRegistry` and measures `registryOutcome` from a listing before and after the removal. `RegistryOutcome` gained `still-present`.
- 3ec555e: `.subagents()` now accepts `model` (a `ModelSelection` or `'inherit'`) and `mcpServers` on a registered subagent, so a discovered definition keeps the model and MCP servers its file declared instead of running on the parent's model.

## 16.11.0

### Minor Changes

- 526f9eb: `loopzero-agents/auth` now exports `loginWithApiKey` (infers the provider from the key prefix, refuses a contradicting provider and an existing credential without `overwrite`, throws `CredentialExistsError`), `logout`, and two `AuthProvider` options: `requestTimeoutMs` aborts a hanging refresh request, and `onTransientFailure: 'use-stored'` returns the stored credential when the refresh endpoint stays unreachable.
- 566a2e3: `installDiagnosticSink` takes an `envVar` option, so an app can read its own variable name instead of `LOOPZERO_DIAGNOSTICS`. An empty `envVar` throws a `ConfigurationError`.
- 44a869b: `loadOutputStyle` now also matches a style by its frontmatter `name` (a file-name match wins within a directory; two files claiming one name throw `OutputStyleError`), and the new `applyOutputStyle(base, style)` composes a style with a base prompt.
- 26108a3: Added `parseDottedOverrides` and `DottedOverrideError` to `loopzero-agents/config`: turns `-c a.b=value` pairs into a config layer, refusing prototype-pollution segments and pairs that build incompatible shapes, with coercion keyed by the full dotted path.

### Patch Changes

- ca51b39: Regenerate the committed capability map so it lists `applyOutputStyle` and `parseDottedOverrides`; the drift test no longer fails.

## 16.10.0

### Minor Changes

- 8f1f165: A tool result the SDK reported as `permission_denied` now carries a typed `refusal` (`ToolRefusal`: `by`, `reason?`). `loopzero-presenter` adds `ToolRefusal`, `AgentToolResultEvent.refusal` and the transient `WIRE_TOOL_REFUSAL_PART` (`data-tool-refusal`); `readMessageStream` sets `refusal` on the tool part. `loopzero-agents` maps the SDK `source` (`file_hook` → `hook`; `plugin`, `fork_whitelist` → `plugin`) onto `ToolResultEvent.refusal`. The message the model reads is unchanged.

### Patch Changes

- 5b6e883: Dropped the casts written for the old SDK `.d.ts` gap and the hand-copied hook-approval and hook-context types; they now come from `loopzero-sdk`, and a build-time check fails if the SDK adds a compat surface the gate does not know.
- c46c058: `loopzero-presenter` now exports `pendingApprovals`, `readPendingApproval` and `PendingApproval`, the one projection of outstanding approvals off the wire thread. `loopzero-agents` imports it instead of keeping a private copy; `PendingApproval` is still exported from `loopzero-agents/client`.
- Updated dependencies [5f102db]
- Updated dependencies [c46c058]
- Updated dependencies [8d53eb9]
- Updated dependencies [8f1f165]
  - loopzero-presenter@0.15.0

## 16.9.0

### Minor Changes

- 4e4d1fa: `loopzero-agents/client` exports `AGENT_ACTION_HEADERS` and `agentRequestHeaders`, so a plain `fetch` to an agent route can send the `X-LoopZero-Action` header its CSRF gate requires.

### Patch Changes

- 36444c2: The scheduled-job store now writes its file with the SDK's `atomicWriteJson` instead of a hand-written temp, chmod and rename.
- Updated dependencies [3811739]
- Updated dependencies [8d43d6a]
  - loopzero-presenter@0.14.0

## 16.8.1

### Patch Changes

- Updated dependencies [27de3e9]
  - loopzero-presenter@0.13.0

## 16.8.0

### Minor Changes

- 462ff74: `loopzero-agents/hooks` exports `parseClaudeHooks` and `CLAUDE_HOOK_EVENT_ALIASES` to read the Claude Code hook dialect into validated `HookSpec`s, and `buildHookHandlers` takes `projectDirEnv` to set a project-directory variable such as `CLAUDE_PROJECT_DIR` for each hook process.

## 16.7.0

### Minor Changes

- 817296c: Add `defineAppBootstrap`, `assertBootstrapped` and `projectEnvStep` to `loopzero-agents/config`, so every entry of an agent app runs the same setup once, in order.
- 98829ee: `AgentClient.sendAndWait` resolves when its own turn settles, and `asGoalLoopAgent` adapts a client to the SDK `GoalLoopAgent` contract so `runGoalLoop` can drive a UI client without polling.
- e104596: `loopzero-agents/commands` adds `createCommandRegistry` and `CommandRegistryError`. Command definitions take `aliases`, `hidden` and `run`; `routeCommand` resolves aliases.
- 2da7cde: Add `listUserTurns` to `loopzero-agents/session`, listing the user turns `forkBeforeUserTurn` counts.
- b4526ae: `loopzero-agents/bridge` exports `loadMcpScopes`, which merges personal and project MCP servers with a trust gate for the project and a clash rule (personal wins by default).
- f5452e3: `loopzero-agents/hooks` exports `runHostHooks`, which runs the approved hooks of one event the host owns (such as session start) outside an agent loop, with the same trust and approval gate as `buildHookHandlers` and an explicit, required environment.
- 787c3c6: `loopzero-agents/config` adds `settingsCandidates`, `readSettingsFile` and `firstSettingsFile` to read `settings.json` under an own root and the `.claude` root, reporting `ignored` and `unrecognised` keys and unsupported permission entries. `CLAUDE_SETTINGS_KEYS` and `FOREIGN_KEY_DECISIONS` are exported.
- fd25499: `Shutdown.register` now returns a disposer, and `loopzero-agents/commands` exports `exitAfterDrain` for a normal exit that lets output drain. `createShutdown` takes `drain: true` to use it.
- aa5755c: `AgentBuilder.withholdBuiltinTools(names)` withholds SDK builtin tools (such as `shell`) on every run path, not only `toAgentFactory`. Unknown names are refused with a `ConfigurationError`; `withholdBuiltinShell` is unioned with it.

## 16.6.0

### Minor Changes

- 5d55198: Export `ERROR_CODE_DATA_PART` from `loopzero-agents/bridge`; it is now an alias of `WIRE_ERROR_CODE_PART` from `loopzero-presenter/wire`.
- 82e9aa1: `RefreshFailure` now extends `LoopZeroAgentError` (code `oauth_refresh_failed`, `isRetryable` mirrors `.transient`, `cause` is the original error), so `isTransientError` works on a refresh failure. It is exported from `loopzero-agents/auth`.

### Patch Changes

- 8742832: `blockAppliesTo` no longer matches `src/**/test.ts` against `src/mytest.ts`: `**/` now matches whole directories only.
- Updated dependencies [2aacc53]
- Updated dependencies [5d55198]
  - loopzero-presenter@0.12.0

## 16.5.2

### Patch Changes

- 58aa919: `forkBeforeUserTurn` now throws `LiveTranscriptError` when the destination is a protected session, instead of a raw `EEXIST`.
- dff80d9: `forkBeforeUserTurn` no longer throws `JsonlParseError` when the last line of the transcript is partly written; it still throws on a corrupt line in the middle.

## 16.5.1

### Patch Changes

- 24f9a0e: Re-export the SDK's `E2BSandbox`, `E2B_CA_BUNDLE` and their config types from `/sandbox` (SDK 5.17). The `loopzero-sdk` floor is now `^5.17.0`, because older versions do not export them and the build failed there.

## 16.5.0

### Minor Changes

- 9de8fe7: `createOpenAICompatibleRoutes` answers `stream: true` with `chat.completion.chunk` server-sent events ending in `data: [DONE]`, and puts `usage` (`prompt_tokens`, `completion_tokens`, `total_tokens`) in the non-stream body and the final chunk. `complete` may return `{ text, usage }` and receives an `onDelta` callback while streaming. (#1518)

## 16.4.0

### Minor Changes

- be2ce10: `loopzero-agents/a2a` serves and calls A2A's JSON-RPC `message/send`. `createA2AJsonRpcHandler({ authorize, respond, maxBodyBytes, timeoutMs })` answers a `message/send` request over Web `Request`/`Response`: an unauthorized request gets 401 before its body is read, the body is bounded, malformed requests get their JSON-RPC 2.0 error codes, and the turn is bounded by `timeoutMs` even when `respond` never settles. `createA2ATool({ protocol: 'jsonrpc' })` calls such a handler and returns the text of the `Message` or `Task` it answers; without `protocol` it sends exactly the request it sent before. `buildAgentCard` copies optional `securitySchemes` and `security` onto the card. (B-394)
- 42b14d3: `loopzero-agents` adds three things an agent uses inside its own turn. `loopzero-agents/code-mode` exports `createCodeMode`, moved from `loopzero`. A script that calls tools as `api.<name>(input)` returns only its result to the model, and every call still passes the required permission gate. `loopzero-agents/code-mode-quickjs` exports `createQuickJsSandbox`, which runs each script in a fresh QuickJS-WASM runtime with nothing of the host visible (no `require`, `process`, `fetch` or timers). A run is bounded at 10 s wall clock (host calls included), 32 MiB of memory and 16 api calls. Every failure is a typed `CodeModeSandboxError` whose `code` is `script_error`, `timeout`, `memory_limit`, `call_limit` `unserialisable_result` or `cancelled`. A run ends with `cancelled` when the `signal` passed to `Sandbox.run(code, api, { signal })` aborts, and each host call receives a signal of its own that aborts when the run ends for any reason, so a tool still in flight after a timeout is told to stop. `createCodeMode`'s tool forwards the run's `ctx.signal` to the sandbox and to each tool a script calls. Its two VM packages, `quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync` at 0.32.0, are optional peers, and no other entry point loads them. `loopzero-agents/tools` adds `createDelegateAllTool`, `delegate_all`: 1 to 4 delegations started together and answered together in input order. A refused task comes back as `{ agent, ok: false, error, message }` beside the others, and the same `defaults` apply to each task, so a `budget` bounds each task, not the call. It hands the run's `ctx.signal` to each `DelegationPort`, whose `run(message, { signal })` takes it as an optional second argument. (B-386)

  `loopzero/server/agent` keeps every export name. Its `code-mode` module now re-exports `loopzero-agents/code-mode`, so `createCodeMode` takes the SDK's `CustomTool` (a loopzero tool is still accepted). Its `tool.handler` still resolves to a `string` (the new `CodeModeTool` type). `CodeModePermissionDeniedError` now extends `LoopZeroAgentError`, with `code: 'CODE_MODE_PERMISSION_DENIED'` and `isRetryable: false`. Its name and message are unchanged.

- 7e0f84c: `loopzero-agents/bridge` serves two new Web-standard HTTP surfaces (B-373). `createOpenAICompatibleRoutes({ models, complete })` answers `GET /v1/models` and a non-streaming `POST /v1/chat/completions` over a `complete` port that turns one request into the assistant's text, so the official OpenAI client can call an agent. Unknown OpenAI parameters are ignored, `stream: true` answers 400 `stream_unsupported`, an unserved model 404 `model_not_found`, and a rejected `complete` 502 `turn_failed` without the provider's message. `renderTranscript` renders the messages as one prompt. `createToolInvokeRoute({ tools, veto, validate })` answers `POST /tools/invoke` with `{tool, args}`: since a handler called directly skips the SDK's `pre_tool_call` plugins and its schema check, the caller passes a `veto` (403) and a `validate` (400 `invalid_args`), run in that order before the handler. Both read at most 1 MiB of body, counted as it streams (`readCappedBody`, `BodyTooLargeError`, `MAX_REQUEST_BODY_BYTES`). No dependency changes.
- bbe27df: `loopzero-agents/tools` gains scheduled runs. `createJobStore(file)` keeps jobs in one JSON file, written atomically with mode 0600, and refuses a malformed file with `ScheduleStoreError`. `createScheduler({ store, run, deliver })` registers each job as an SDK `Cron` workflow target: each fire runs the prompt with the previous answer's last 4000 characters framed as data, stores that tail, and delivers it unless the answer is `[SILENT]`. A failed run delivers one failure line, an overlapping fire is skipped, and `stop()` aborts in-flight runs, deletes this scheduler's SDK jobs, and stops the process-global SDK `Cron` timer only when no other SDK job remains. `createScheduleTools({ scheduler, platforms })` gives an owner's agent `schedule_job`, `list_scheduled_jobs` and `cancel_scheduled_job`. (B-396)
- 93cf651: `loopzero-agents/bridge` exports the `run.events()` timeline translator: `translateTimelineEvent`, `createToolSeen`, `flushPendingToolResults` and the `SdkTimelineEvent` type. A consumer that streams an SDK run's live text deltas translates them into the bridge's `StreamEvent`s with the code the SDK adapter uses, instead of copying it. Nothing that was exported changes. (B-376)
- dee3337: The `loopzero-sdk` floor is now 5.15.1, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.1 recovers several Gemini `<ctrl42>call` calls under one marker and keeps that text out of `text_delta` while streaming. `loopzero-agents/persistence` now re-exports `SqliteSessionStore` and `SqliteSessionStoreOptions`, and `loopzero-agents/sandbox` re-exports `DockerSandbox`, `DockerRunner`, `DockerRunResult` and `DockerSandboxConfig`, which the SDK added in 5.15.0.

### Patch Changes

- ef5a02e: Internal only, no API change: the scheduled-run preamble constant is no longer exported from its internal module (no public entry re-exported it), and the code-mode source comments stop citing ADR-0041 and ADR-0049, which were never written. (#1101, #1102)
- 3ad5b56: `generateAgentRoutes` chat route now reads the chat id `HttpTransport` sends as top-level `id` as the session id passed to `createRun`. `sessionId` still works and wins when both are sent; with neither, a session id is generated as before. (#1255)
- 2fbeb17: `loopzero-agents` code mode now reports the failures it used to drop. `createQuickJsSandbox` keeps its default for an option passed as `undefined`, and refuses a limit that cannot bound a run (a `timeoutMs` or `memoryLimitBytes` that is not a finite number above 0, a `maxCalls` that is not an integer of at least 0) when the sandbox is built, with the new `CodeModeSandboxConfigError` (`code: 'CODE_MODE_SANDBOX_CONFIG'`) exported from `loopzero-agents/code-mode-quickjs`. A run now waits up to 250 ms, after aborting them, for the host calls it started. A script that starts a host call it does not await, against a tool that ignores the abort, now fails with the new `CodeModeSandboxError` code `host_call_unsettled` instead of returning while the call still runs. (B-697)
- a08d373: The `loopzero-sdk` floor is now 5.14.0, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. LoopClaw's plugin install (`installPlugin`, B-391) needs the SDK to import a trusted manifest entry, which 5.14.0 added; the bottom-of-range install now agrees with the root override.
- ef05872: The `loopzero-sdk` floor is now 5.15.3, in `loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.3 bounds the wait for a model response's headers (30 s by default), so a request whose response never starts fails with a retryable `NetworkError` and is retried, instead of holding the turn for up to 300 s.
- Updated dependencies [1c3553b]
  - loopzero-presenter@0.11.0

## 16.3.0

### Minor Changes

- ee9e356: `AuthProvider` takes an optional third argument, `{ refreshBeforeMs }`: `ensureFresh` refreshes an OAuth credential when its stored access token has less than that many milliseconds left, instead of only within the SDK's one-minute skew. It is meant for a consumer that hands the token to a process that keeps it for a long time, so the token outlives the process. The margin is applied to the value re-read under the cross-process lock, so passing an earlier `expiresAt` was never a way to get it, and a credential that was not refreshed comes back with its real expiry. A negative or non-finite margin throws a `RangeError` at construction. The default stays the SDK's skew. The `AuthProviderOptions` type is exported from `loopzero-agents/auth`. (#1286)

## 16.2.0

### Minor Changes

- dee6684: `loopzero-agents/sandbox` re-exports `shellEscapePosix` and the `SandboxNetworkPolicy` type, and `SandboxBackend` now carries an optional `dispose()` and an optional `networkPolicy`. A backend for a VM or a container can stop what it holds and state what it can reach (`LocalSandbox` says `unrestricted`), and code that builds a command line outside a backend subclass can quote an argument. The layer requires `loopzero-sdk` ^5.13.0, the release that adds them; on an older SDK the re-export of `shellEscapePosix` would not resolve (#1130, #1131).

## 16.1.1

### Patch Changes

- cbb431c: A guarded turn's `stream()` now rejects with a guard defect, such as the `MalformedGuardrailResultError` a guard returning `redact` with no `text` raises, instead of ending the stream with an `ERROR` status as if the guard had refused. A guard that blocks (`GuardrailViolationError`) still ends the stream with the `ERROR` status message, and `wait()` behaves as before: it rejects with the same error in both cases. A `checkOutput` that throws its own `GuardrailError` subclass now makes `stream()` reject too; return `{ action: 'block' }` to refuse. (B-457)

## 16.1.0

### Minor Changes

- 159d559: New subpath `loopzero-agents/evals`. `runAgentEvals({ agent, apiKey, approvals, cases, scorers })` runs each case against your agent definition, on a fresh agent per case, and returns a verdict per case: `pass` or `fail` against `threshold` (default 0.5), or `error`. Each case result carries the output, the scores, the mean score and the duration, and the result counts each verdict. (B-413)

  `approvals` is required, as it is on `toAgentFactory`: an eval runs with nobody watching, so you say what a gated tool's approval request gets. A case is `error`, never `fail`, when its run did not finish, a guard blocked the input or the output, the agent could not be built, a scorer threw, or a scorer returned a malformed score, a score outside [0, 1] or a reason that is not a string; `error` carries the reason. A scorer's own `reason` text never makes a case an `error`. Options it cannot run (no cases, a case without a string `input`, no scorers, a threshold outside [0, 1]) throw `EvalConfigError` before any agent is built. Unnamed runs get a fresh name, so two runs never collide. The subpath re-exports `Scorers` and `EvalAlreadyRunningError` from `loopzero-sdk/eval`.

  The result type of `SdkTurnHandle.wait()` gains two optional fields, `status` and `error`, which the SDK eval runner reads.

- 8617aa5: New subpath `loopzero-agents/handoff`. `createHandoffConversation({ agents, initial, conversationId? })` holds a roster of compiled agents and the name of the one that answers. The answering agent gets a `transfer_to_agent` tool that names only the other agents. When it calls the tool, it still answers the current message, and your next `send()` is answered by the receiver, which reads the transferring agent's note before your message. (B-410)

  Each agent runs on its own session, `<conversationId>:<agentName>`. A transfer counts only when the run returns normally: a run that throws, or whose `signal` was aborted, leaves the responder where it was. `send()` takes the `AgentRunner.run` options except `sessionId`, `tools`, `streamFactory` and `maxIterations`, which the conversation owns, and drops them at run time if they arrive through a wider object. `handoffTo(name, note?)` moves the next turn from your code. A roster below two agents, a duplicate name, an unknown agent, an agent whose `maxIterations` is 1 and an agent that already has a tool named `transfer_to_agent` (`reserved_tool_name`) and an agent name that contains `:` (`invalid_agent_name`, since each session id is `<conversationId>:<agentName>`) throw `HandoffError` with a `code`. So do `send()` and `handoffTo()` while a turn is running (`turn_in_progress`), `send()` while another conversation runs a turn on the same `conversationId`, a per-run `sdkTools` entry named `transfer_to_agent`, and `handoffTo()` with a note for the agent that already answers (`already_responder`), which would otherwise drop the note.

  The note is written by a model and the message by the user, so `[Handoff from` inside either one, and its lookalikes (fullwidth or accented letters, Cyrillic or Greek letters that look Latin, zero-width characters, another opening bracket, `_` or `-` for the space), is rewritten to `[quoted: Handoff from`. A spelling outside those classes still arrives as written. The responder and a waiting note live in memory. To resume after a restart while the receiver has not answered, create the conversation with `initial` set to the last transfer's `from` and call `handoffTo(handoff.to, handoff.note)`; once the receiver has answered, set `initial` to its `to`.

  `loopzero-sdk-handoff` stays call-and-return: there the caller keeps the turn.

### Patch Changes

- 72cff7f: An agent on an Anthropic model now reads its system prompt from the provider cache on later turns. `loopzero-agents` requires `loopzero-sdk` `^5.11.0`, the release that marks the configured prompt with `cache_control` for model ids starting with `anthropic/` or `claude` (also behind `openrouter/` or `vertex/`; Bedrock ids such as `bedrock/us.anthropic.claude-…` are not matched and their requests do not change) and reports the cache counters Anthropic returns. A consumer on loopzero-sdk 5.3 to 5.10 must upgrade to 5.11.0. Measured through OpenRouter on `anthropic/claude-haiku-4.5` with a 12 261-token cached prefix: the second turn reported `cacheReadTokens` 12 261. (B-412)

  Two things a caller sees change with that SDK. On the chat-completions client (OpenRouter included) `tokensInput` is now the uncached part of the prompt, so the whole prompt is `tokensInput + cacheReadTokens + cacheWriteTokens`. `tokens` and the `done` event's `usage.totalTokens` stay input plus output, so they leave the cached prompt out too. And the first turn of an Anthropic run pays the cache-write premium (1.25 times the input price); a run with one turn never reads it back.

- 0e692a2: An agent from `toAgentFactory` can be served over ACP by `loopzero-acp` when it declares guardrails or a step ceiling. Its turn now has `stream()`, which the server reads: it yields one assistant message with the text after the output guards, and shares one guard run with `wait()`. When the run ends with status `error` or a guard blocks, the stream ends with `{ type: 'status', status: 'ERROR', message }`, as the SDK's own stream does, and any other error is rethrown from `stream()`. Both wrappers now forward `pluginManager`, so the server's default `ask` mode can install its permission plugin instead of refusing the prompt with `permission enforcement unavailable on this runtime (no plugin manager)`. A guarded agent served this way sends its text once the turn completes, with no token streaming and no tool activity, because streaming the raw text would pass it before the output guards ran. `SdkTurnHandle.stream` and `SdkAgentHandle.pluginManager` are new optional members.

## 16.0.0

### Major Changes

- cd10c2a: **Breaking:** `createA2ATool` now reads the remote agent's reply as a UIMessage event stream. A remote that answers the `{ message }` POST with a JSON body carrying `response` or `text` is no longer supported; the call rejects, naming the tool, `0 chunks` and the response content type. (B-407)

  Every agent route this framework serves, from `generateAgentRoutes` or `mountAgent`, answers with an event stream, and the tool used to call `res.json()` on that response, so it failed on the first byte of a real reply. The tool now returns the text of the streamed assistant message. A stream that carries an error frame, or that ends before its `finish` frame, rejects with an error naming the tool instead of returning partial text.

  **Migration:** answer the `{ message }` POST with the event stream `generateAgentRoutes` or `mountAgent` produce, or stay on 15.x.

  **Breaking:** `createA2ATool` and its `A2AToolConfig` and `A2AAuth` types now import from `loopzero-agents/a2a`, not from the package root. Change `import { createA2ATool } from 'loopzero-agents'` to `import { createA2ATool } from 'loopzero-agents/a2a'`. The root bundle was at its size cap, and an app that does not delegate to a remote agent no longer loads the client. (B-407)

### Minor Changes

- 876af25: `createA2ATool` no longer returns an empty string when the remote's frames could not be read. The wire parser drops a frame with invalid JSON or an unknown variant; when every content frame was dropped and the stream still finished, the tool returned `''`, the same answer as an agent that chose to say nothing. A turn that finished with no text after dropped frames now rejects with `A2A call to "<name>" failed: no text after <n> unreadable frames`. A turn with text beside a dropped frame still returns the text.

  `ChunkStreamOutcome` (`loopzero-agents/client`) gains an optional `framesDropped`, the count of frames the wire parser discarded, which `consumeUIMessageStream` reports; `responseToChunkStream` accepts an optional `onWarn` that hears each discarded frame. (B-407)

- aeb4aba: `AcpTransport` gains an optional `onClose(listener)`, through which a transport reports a channel that closed on its own (the agent process exited or failed). `AcpClient` registers on it: when it fires, every request in flight rejects with the new `AcpConnectionClosedError`, whose message names the cause and whose `cause` is the error the transport reported, and every later request rejects with the same error without being sent. A transport without `onClose` behaves as before. In `loopzero`, `AcpToolTransport` now inherits that `onClose` instead of redeclaring it, so its listener receives an `Error`; `NodeAcpTransport` still reports an `AcpTransportClosedError`, and a plain `AcpTransport` still fits where an `AcpToolTransport` is expected. (B-434)
- 166d8ea: An ACP tool call opens a session before prompting. The tool returned by `createACPTool` sent a single `session/prompt` and read `result.text`, so an ACP agent that enforces the protocol refused the call, and even a tolerant one gave back an empty string, because ACP streams the reply as `session/update` notifications. Each call now sends `initialize`, `session/new` and `session/prompt`, and returns the text of the `agent_message_chunk` updates for its session. A step the agent refuses rejects with an error that names the method, and nothing after it is sent. A `session/request_permission` request is still decided by `onPermissionRequest`, but the reply on the wire is now an ACP `outcome` (`selected` with the option chosen by kind, or `cancelled`) instead of `{ granted }`. `AcpClient` gains `onNotification(method, handler)`, which delivers JSON-RPC notifications to a registered handler.
- c8e7f87: The run option `budget` now also accepts `{ maxCostUsd }`, which is the run's USD ceiling; `window` is refused before any round with a `DelegationError`, because a single run cannot keep a rolling budget. A run that used to finish one round over its ceiling now stops one round earlier: before each round after the first, the loop assumes the next round costs what the last one did and refuses it when that would pass the ceiling, with a `DelegationBudgetExceededError` whose message names the spend, the projection and the limit. The first round always runs, because no earlier round exists to project its cost from: a ceiling below that round's cost is spent once, and the run then stops with `DelegationBudgetExceededError`. A run with a ceiling now also stops after a round whose cost is not known, with the new `DelegationBudgetCostUnknownError`, a subclass of `DelegationBudgetExceededError`, exported from the package root and from `loopzero-agents/bridge` (#970). The ceiling reads the cost each round's `done` event reports, which through the SDK adapter is the SDK's `amountUsd` (#969); a round from a custom `streamFactory` that ends with no `done`, or with no finite numeric `cost`, counts as a round whose cost is not known.

  The ceiling is now checked before any round, in both spellings and in `delegate()`'s `budget` and `parentBudgetRemaining` (B-433). `NaN`, for example from `Number(process.env.MAX_COST)` on an unset variable, used to read as a ceiling and enforce none; it now throws a `DelegationError` naming the field. A ceiling of 0 or below still ends in `DelegationBudgetExceededError`, but before the first round instead of after paying for it, so a parent that has spent its budget stops a delegation without charging it, and the delegate tool still reports `delegation_budget_exceeded`. `Infinity` still means no ceiling. See `docs/adr/0023`.

  `DelegationResult` gains `costUnknown?: true`, set when at least one round of the run reported no finite cost. The loop folds such a round into `cost` as 0, so `cost` is the spend of the priced rounds, and a run on a model the SDK cannot price returned `{ cost: 0 }` with nothing saying the 0 was not a price. A run whose every round was priced returns the same result as before, with no `costUnknown` key. A consumer summing `cost` across runs should check `costUnknown` first. (B-409)

### Patch Changes

- 8e0e657: A run reports the cost the SDK priced, and none when it has no price. The SDK adapter read `cost.amount`, a field the SDK's `CostBreakdown` does not carry (its USD field is `amountUsd`), so `DoneEvent.cost` and the served finish metadata reported 0 on every run. They now report `amountUsd`. When the SDK has no price for the model, the `cost` key is absent, so an unpriced run no longer reads as a free one; a consumer summing runs must handle the absent key (#969). The `agent.run` span that `loopzero-loopzero` exports follows the metadata: its `cost.usd` attribute is now absent for an unpriced run, where it used to be 0.

  `translateSdkEvent` (from `loopzero-agents/bridge`) follows the same rule and no longer reports a FINISHED or CANCELLED run as free. Its `done` event carried a hard-coded `cost: 0`, which under the `DoneEvent` contract means "priced at zero", so a stream built on it folded an unpriced run as a known $0 round and the USD ceiling's fail-closed `DelegationBudgetCostUnknownError` never fired. Now a status message whose `result.cost.amountUsd` is a finite number reports that as `cost`, and otherwise the `done` event has no `cost` key. (B-424)

- 0f1664b: `AcpClient` answers every request the agent sends and checks the `error` of a response. A server request whose handler result cannot be serialized (a `BigInt`, for example) used to leave the agent without an answer and the host with an unhandled rejection; it is now answered with JSON-RPC error -32603, and a reply the transport cannot send is logged with `console.warn`. A response whose `error` is not an object with a numeric `code` and a string `message` used to resolve the request with `undefined` (`"error": null`) or reject it with an empty message; it now fails the requests in flight with `AcpProtocolError`, naming the line. (B-408)
- 232e464: `AcpProtocolError` and `AcpConnectionClosedError` now extend `LoopZeroAgentError`, with the stable codes `ACP_PROTOCOL_ERROR` and `ACP_CONNECTION_CLOSED` and `isRetryable: false`, so a caller can tell a broken agent channel from other failures through `code` and `isTransientError` instead of the message text. Their `name`, message, `line` and `cause` are unchanged.
- 223ef38: `AcpClient` now fails the requests in flight with `AcpProtocolError` when the agent writes an object that is not a JSON-RPC response, request or notification it can dispatch (an `id` with neither `result` nor `error`, a string `id`, a notification carrying `id: null`), and logs a warning when no request is in flight. Such a line used to be dropped, and the request it was meant to answer stayed pending until the transport closed.
- ad383eb: `loopzero-agents` builds and type-checks against every `loopzero-sdk` its `^5.3.0` range admits again. The A2A client imported `ToolContext`, which the SDK root exports only from 5.8.0, so an install resolving 5.3 to 5.7 failed with `Module '"loopzero-sdk"' has no exported member 'ToolContext'`. It now declares the one field it reads, `signal` (#977)
- ddc8eb1: The tool `createA2ATool` returns now stops when its run is cancelled. Its handler ignored the run's `AbortSignal` (`ctx.signal`), so a cancelled run kept the HTTP connection and the remote agent's turn open until the remote finished, and the call stayed pending. The signal now reaches `fetch`, so a cancellation aborts the request and the event stream it holds, and the call rejects with the signal's abort reason instead of an `A2A call ... failed` error. (B-407)
- f8e6c5b: `createA2ATool` cancels the response body before it rejects on a non-2xx answer. The body was left unread, so the connection stayed checked out until the `Response` was garbage-collected, and a remote answering 403 or 502 under load held sockets longer than needed. The rejection message is unchanged. (B-407)
- e15b79b: `createA2ATool` rejects when the remote agent parks its turn on a tool approval. A served route emits `tool-approval-request` and holds the stream open until its approve endpoint is called, which an A2A call cannot do, so the delegating call used to wait for the remote gate's timeout, or forever when it had none. The call now rejects as soon as the gate appears, with `A2A call to "<name>" failed: the remote awaits approval of "<tool>", which A2A cannot give`, and cancels the stream. A remote whose tools need approval is not supported over A2A. (B-407)
- 19a9e25: `createA2ATool` returns the remote turn's text parts one per line. A remote that speaks before and after a tool call answers with two text parts, and they were joined with nothing, so the calling model read `Let me check.The answer is 4`. They are now joined with a newline, and empty parts are skipped. A turn with a single text part returns the same string as before. (B-407)
- accb29e: `AcpClient` handles what a coding agent writes to stdout one line at a time. A line that is valid JSON but not an object (`null`, a number, a string, an array) used to reach dispatch: `null` threw a `TypeError` that failed every request in flight with no hint of a protocol error, and the others were dropped in silence. It now fails the requests in flight like a line that is not JSON, and both reject with the new `AcpProtocolError`, which carries the offending `line`. A bad line no longer discards the well-formed messages of the same chunk: a response, a server request (which still gets its reply) or a notification before or after it is dispatched, and only the requests in flight when the bad line arrives are rejected. A notification handler that returns a promise which rejects is now reported with `console.warn`, like one that throws, instead of becoming an unhandled rejection. (B-408)
- 51bd671: `AcpClient` no longer lets what a coding agent writes to stdout throw out of the transport callback. A line that is not JSON used to throw from the stdout `data` listener of the Node transport, an uncaught exception that ended the host process; it now rejects every request in flight with the decode error, naming the line, and is logged with `console.warn` when nothing is in flight. A notification handler that throws is logged with `console.warn` and the rest of the chunk is still dispatched, where it used to throw into the transport and drop the messages after it. (B-408)
- 98571e6: An ACP tool call rejects a turn the agent did not finish, and `AcpClient` answers a request with a string id. The tool returned by `createACPTool` dropped the `session/prompt` result, so a turn the agent ended with `stopReason` `max_tokens`, `max_turn_requests`, `refusal` or `cancelled` came back as a finished answer. Only `end_turn` resolves now. Any other stop reason rejects with the new `AcpTurnStoppedError` (exported from `loopzero/server/agent`), which carries `stopReason` and the text streamed before the stop as `partialText`; a result with no string `stopReason` rejects naming `session/prompt` (ADR 0025). `AcpClient` failed every request in flight when the agent sent a JSON-RPC request whose id is a string, which JSON-RPC 2.0 allows; it now answers that request with the same id. (B-408)
- b8cb6c4: `HttpTransport` now treats a caller header that differs from one of its defaults only in letter case as the same header. A header such as `x-loopzero-action: 0` used to travel beside the default `X-LoopZero-Action: 1`, and `fetch` sent the joined value `1, 0`; the caller's value now replaces the default, as it already did in `createA2ATool`. Both clients build their headers in one place, so the two cannot drift again. (B-407)

## 15.1.1

### Patch Changes

- 4151e3c: A streamed reply no longer starves the event loop while it renders

  `consumeChunkStream`, which `AgentClient` reads every reply through, called `onMessage` for each
  chunk in a loop that never left the microtask queue when the chunks were already buffered. A
  renderer answers `onMessage` with a synchronous commit, so a long reply drained its whole backlog
  with no macrotask in between: no input and no timers until it ended. In the LoopCode TUI a 400-line
  reply ran at 130-140% CPU and Esc could not interrupt it. The loop now yields to the event loop
  with a `setTimeout` hop once it has run for 16 ms, only while chunks are queued. (#964)

## 15.1.0

### Minor Changes

- 1eb358e: `shouldAutoApprove` lets `full-auto` run under `sandbox_mode = "danger-full-access"`

  The rule was "nothing auto-approves without enforced confinement", read from `posture.enforced`. The
  SDK reports `danger-full-access` as `enforced: false`, because that mode is the operator asking for no
  sandbox, so `full-auto` under it was refused on every machine and the mode could never take effect
  without a human. Codex runs the same combination unconfined.

  The waiver is read from `posture.mode`, which the SDK sets from configuration and never from
  detection. A `workspace-write` session whose bwrap fails to start still reports `workspace-write` and
  is still refused. `suggest` and `auto-edit` are unchanged. `applyPosture` accepts an `auto-approve`
  posture whose `confinedBy` is a `danger-full-access` posture, and its refusal message for any other
  unenforced posture names that mode as the way to run unconfined on purpose.

  The `posture` parameter now also accepts an optional `mode`. Callers that pass only `{ enforced }`
  keep the old answer. (#939)

## 15.0.2

### Patch Changes

- 2efbaa0: The stream a mounted agent answers with is pulled, not pushed

  `streamAgentResponse` built its body with `new ReadableStream({ async start })`. That runs eagerly and
  leaves a floating promise: Node drains the microtask queue after the handler returns, and workerd tears
  down pending work — so the continuation after an `await` is not guaranteed to run, and the two
  operations at the end of the loop are the terminal `[DONE]` frame and `controller.close()`. A client
  keys its terminal state on that frame.

  The same rewrite landed in `server/agent/durable-ui-message-stream-response.ts` for a teardown measured
  on a deployed worker, and did not reach this encoder — so the pattern survived one module away from its
  own fix. `pull` is demand-driven, behaves identically across Node, workerd, Deno and Bun, and brings
  backpressure — one frame per pull rather than a whole turn buffered in the controller — and
  cancellation, which the eager shape could not express at all.

  `cancel` receives a reason, and it is neither forwarded nor dropped. It cannot be forwarded: the chunk
  generator's `TReturn` is `void`, so `return()` accepts nothing else, and a cast would be a lie about
  the type — the sibling encoder appears to forward one only because it holds a loosely typed
  `AsyncIterable`, where the value reaches nobody either. It is recorded on the `LOOPZERO_DEBUG` channel
  instead, because a turn released before it finished is a fact an operator wants, while a client
  navigating away is normal and must not write to stdout by default.

  The guard is an assertion on the declaration, because the behavioural one cannot be written in-process
  and was tried first: "nothing is consumed before the body is read" PASSES with the defect in place.
  `async start` is invoked during construction and runs synchronously only to its first suspension, and
  that suspension is the first `.next()` of the chunk generator, which yields its opening chunk before
  touching the source. A test that passes before the fix guards nothing.

- 74e5db8: A flattened SDK error carries its stack for the server logger, so a failing turn names where it failed

  `sdkErrorEvent` is the only place the thrown `Error` object is still alive — everything downstream sees
  the flattened `{ type, code, message, retryable }` — and it dropped `stack`. So the one field naming
  WHERE a turn failed was destroyed at the boundary, and an operator was left with a message.

  Measured on a deployed Cloudflare worker, 2026-09-28. A companion fix had just made the masked message
  reachable, and the message alone was not enough to act on:

      [loopzero] agent turn failed (SDK_ERROR): [unenv] fs.readFile is not implemented yet!

  That is a Node builtin refusing on Workers, and `readFile` had six plausible call sites in the
  dependency. Without a stack the next step is guessing which one, and a guess costs a deploy per
  candidate.

  It does not reach the wire. A stack names files, directories and sometimes an argument, which is
  exactly what `MASK_ERROR` exists to keep from a browser — so the field is carried for the server
  logger, and `errorChunks` constructs each chunk explicitly rather than spreading the event, which
  makes that guarantee structural rather than a habit. A non-`Error` carries no `stack` key at all,
  rather than the string `undefined` that a template would produce and a log would print as if it meant
  something.

## 15.0.1

### Patch Changes

- 80509ca: Docblock-only: the three-target parity rule is cited at the path this repository versions.

  The comment in `in-process-turn.ts` pointed at the kit-relative form of that path <!-- rule-citation-ok: naming the stale form here is what the entry is about -->, which resolves
  nowhere for anyone who clones — `.claude/` is gitignored. The document it means is
  `docs/program/three-target-parity.md`, tracked and 102 lines. No behaviour changes and no export
  moves; the patch exists because the changeset gate reads a changed publishable package and cannot
  tell a comment from a contract, which is the right default for it to have.

## 15.0.0

### Major Changes

- d4c00bb: **Breaking:** `CheckpointOptions` is narrowed to `{ resumeSignal?: boolean }`. `storage`, `strategy`,
  `maxCheckpoints` and `ttl` are removed, along with the `CheckpointStorage` and `CheckpointStrategy`
  types.

  The option read as a durable-checkpoint configuration and was a signalling flag: four fields
  declared, exactly one ever read, as an `=== 'filesystem'` equality deciding whether a
  `checkpoint_saved` event is emitted. `'drizzle'` and `'redis'` were indistinguishable from
  `'memory'` in every code path.

  The warning that pushed authors toward `'filesystem'` is gone. It said that value "selects the SDK's
  durable conversation store"; the SDK persists every session to its transcript regardless, so it
  selected nothing — and on a pod with no volume it named the one storage that is unreachable.

  **Migration:** delete the removed fields; they configured nothing. `storage: 'filesystem'` becomes
  `resumeSignal: true` if you want the `checkpoint_saved` event. Resume itself is a property of the
  SDK's session transcript and needs no option.

### Minor Changes

- c3d677d: An SDK that cannot read a foreign configuration root is now refused with a typed
  `CompatRootUnsupportedError`, instead of warned about.

  `compatSources` landed in `loopzero-sdk@5.0.0`. Below it the option is accepted and ignored, so every
  `.claude/` surface is unavailable while the package resolves, compiles and runs. A `console.warn`
  stood there, and its own text named the condition that kept it a warning: "Until this package's floor
  can name a stable 5.x". The floor is `^5.3.0`, so the only way to reach that branch is an override —
  and an override that silently disables every foreign surface is what a refusal is for.

  Separate from `CompatImportUnsupportedError`, which is about narrowing a root the SDK can already
  read (5.4.0). Reusing it would name the wrong version and send the reader to the wrong upgrade.

- fb80f7d: `createPermissionsPlugin` now requires a gate for the `ask` verdict, and `AgentBuilder` gained
  `.subagents()`.

  The gate is mandatory rather than optional because its absence had a silent, catastrophic default:
  `PermissionEngine` answers `ask` for a tool no rule matches, and the SDK turns that into a hard block
  when nothing answers it. Wiring the engine without a gate made every tool an operator had not
  enumerated stop working, the moment they wrote any `permissions` block at all.

  `.subagents()` supplies subagent definitions by name, reaching `AgentOptions.agents`. It is distinct
  from `settingSources`, which discovers them: the framework reads `.claude/agents/<name>.md` and takes
  the prompt from the file, so a caller that enriched a definition — `applySubagentMemory` folding in a
  `MEMORY.md` is the measured case — had nowhere to put the result and it was silently discarded.

- b81957c: `FOREIGN_KEY_DECISIONS` records what this package does with each `.claude/settings.json` key its
  diagnostics name, and why — `honoured` or `refused`, each with a reason about this product rather
  than about the reference.

  `model` and `cleanupPeriodDays` join the settings schema as honoured keys. Reporting a key as "not
  implemented here" says the code does not act on it; it never says whether that is a refusal or an
  omission, and an author reading it cannot tell whether to stop writing the key or to wait for it.

### Patch Changes

- 4aa6602: Documents that a subagent's `memory:` declaration needs `loopzero-sdk@5.9.0`, and pins it
  with a test.

  `applySubagentMemory` shipped in 14.5.0 reading a declaration the SDK parses off subagent
  frontmatter. Before 5.9.0 that parse REFUSES the key — measured against the published
  tarballs, with a control that declares no `memory:` and loads on both:

      5.3.0   ConfigurationError: Subagent note-taker.md: unknown frontmatter field "memory"
              (accepted: name, description, model, tools, reasoning_effort, mcp, sandbox)
      5.9.0   loads both; `memory: "project"` survives

  The failure was never silent. What misleads is where it points: naming the field reads as a
  typo, so the line an author meant to write gets deleted instead of the SDK upgraded.

  **The range is unchanged at `^5.3.0`, and there is no runtime guard.** Both were tried and
  both were refused by gates that were right. Raising the floor is refused by
  `the-declared-sdk-range-delivers-what-the-code-assumes.test.ts`, which holds that a gap
  announcing itself is guarded rather than closed by the range — closing it strands every
  consumer, including those who never write `memory:`. A guard is refused by the bundle
  budget: wiring one into `listSubagentNames` cost **161 bytes** of a root barrel with 72 of
  headroom, and the cost is the COUPLING rather than the code — four different bodies produced
  byte-identical bundles, and a dedicated module was worse at 40 403 because it duplicated
  `createRequire`.

  So the requirement is documented where someone hits it, and a test fails if it stops being
  true. `applySubagentMemory` itself needs no particular SDK: it reads `node:fs`, takes an
  object, and works on any version — the requirement belongs to the parser.

- f6a5526: Two rows of the foreign-surfaces table were false, and a test now checks the class they
  belong to.

  `agent-memory/` read _"Measured 2026-09-15: no consumer does yet"_ while `apps/loopcode`
  imported `applySubagentMemory` and applied it in `delegation/role-discovery.ts:84-85`. The
  measurement was true when taken — the consumer could not call it, because the function was
  not in the version it pinned, and its own source says so: _"the one line that wires it does
  not compile here yet"_. The integration was written, tested, and left disconnected, waiting
  on a publish. Nothing about either side changed; the consumer moved into this repository and
  the import resolved.

  `themes/*.json` read _"nobody reads it, in any of the three packages"_ and never said which
  three. Naming them took one edit and the sentence failed immediately: `apps/loopcode`
  resolves `~/.claude/themes/` in `tui/src/theme/custom-theme.ts`, with three reads in that one
  file. It is the same shape as `keybindings.json` — out of scope HERE, read by the consumer —
  which this section had explicitly denied.

  **A claim nobody can check is not a weaker claim; it is a claim that has never been tested.**

  `an-absence-is-a-decision-or-it-is-a-gap.test.ts` now confronts any row asserting an absence
  of consumption with the consumer's own source, and fails naming both. It reads TABLE ROWS
  rather than the file — the first version matched the prose explaining the old claim, which is
  the mistake that file already records one block below. Positive controls on both rows: each
  restored claim fails the test with the reason.

- 3d73fd2: Every text-bearing channel a client receives now reflects the declared output guards.

  `DoneEvent.result` was not moderated: with a redactor declared, one turn delivered `text_delta ->
"here: [R]"` and `done.result -> "here: sk-abc123"`, so a client rendering the terminal frame got the
  secret the guard existed to remove. It is now rebuilt from the round's own moderated deltas — which is
  exact rather than approximate, because the frame carries the visible text of its own round.

  `task_progress.text` — the fourth channel — takes an ordinary third `moderateOutputStream` pass on
  both the runner and the served path. It is not a mirror of anything: it carries text the model writes
  through `task-tools`, and a milestone naming a secret is the same disclosure as a delta naming it.

- Updated dependencies [54d87cf]
  - loopzero-presenter@0.10.0

## 14.5.1

### Patch Changes

- b5d26e9: `applySubagentMemory` now resolves the `user` scope, which it could never resolve before.

  It built its input as `{ ...(home === undefined ? {} : { home }) }` while `resolveAgentMemory`
  reads `input.homeDir`. Every `user`-scope call threw `memory scope "user" needs a home directory
and none was given` — with a home directory that had been given. `project` and `local` were
  unaffected: they read `cwd`, which was never renamed.

  TypeScript could not see it. The field arrives through a SPREAD, where excess-property checking
  does not apply, and `homeDir` is optional, so its absence is legal. An optional field plus a
  spread is a silent rename.

  Six tests covered this function and all six declared `project`, so the one root that needs `home`
  went through it zero times. Found by wiring the function into a consumer for the first time — the
  call that had never existed is what ran the branch that had never run.

## 14.5.0

### Minor Changes

- 604ecab: `loadPersonalMcpServers` — MCP servers an operator registered for themselves, in `~/.claude.json`,
  are now read alongside the project-scope servers from `.mcp.json`.

  The surface table recorded this as measuring zero and therefore not worth closing. Re-measured
  2026-09-15 on the machine the original number came from: the file carried 2 personal-scope servers.
  A measurement that justifies inaction has to stay current, and that one had expired — the gap costs
  an operator the servers they registered for themselves.

  Never throws: `~/.claude.json` is shared with another tool that writes it, so an unreadable or
  surprising file yields no servers rather than failing the run that merely wanted to read them.

- 604ecab: `applySubagentMemory` — a subagent's `memory:` declaration now reaches the prompt it governs.

  `loopzero-sdk` carries the declaration and deliberately stops there: which of three roots a note
  lives under is a decision about who can see it, and a second copy of that rule in that package is
  how two packages drift into disagreeing about privacy. `resolveAgentMemory` owned that decision
  here — and owned it with no caller. The reader and the declaration were one call apart for as long
  as both existed.

  The three roots are decided together, because they differ in exactly one way — who can see the
  notes — so defaulting an unrecognised scope would publish, on the next commit, something somebody
  wrote expecting privacy. An unrecognised scope therefore throws rather than guessing.

## 14.4.0

### Minor Changes

- 309c717: The agent can declare the work it is judged on.

  The runtime already modelled tasks and already emitted their lifecycle — `Task.submit` is published,
  `task_started` / `task_updated` / `task_completed` reach a consumer, and B-018 shipped moderation for
  `task_progress.text`. What was missing was the way in: measured, `packages/agents/src` emitted
  `task_started` in **0** files, so the channel was reachable by the embedder and by nothing the model
  could call. A UI could draw a task list the agent had no way to populate.

  ```ts
  import { createTaskDeclareTool, createTaskCompleteTool } from 'loopzero-agents/tools'
  import { createPlanOnlyGate, PlanOnlyRefusalError } from 'loopzero-agents/auth'
  import { resolveDecomposition } from 'loopzero-agents'
  ```

  **A plan-only run may decompose and may not act.** The SDK already declared
  `PermissionMode = "default" | "plan" | ...`, and measured across this package: `default` appeared 4
  times, `acceptEdits` once, `bypass` once, and **`plan` zero** — of five modes the type carries, the
  one meaning "do not act" was the only one nothing here mentioned. So this does not invent a mode; it
  makes the declared one refuse.

  ```ts
  pre_tool_call: async (ctx) => (await planOnly(ctx)) ?? (await mine(ctx))
  ```

  The gate returns `undefined` outside plan mode, so it COMPOSES rather than replacing a handler you
  already have — `pre_tool_call` is a single field, and assigning over it loses one silently.

  **Refusing is not skipping.** A skipped call leaves the agent believing it succeeded and the plan
  reading as executed, which is the one outcome nobody can detect afterwards. `PlanOnlyRefusalError`
  names both the mode and the tool. Declaring stays allowed: a gate that refused everything would
  produce a mode that yields no plan.

  **The agent's decomposition is what the judge reads.** A caller-supplied `GoalOptions.subgoals` is a
  starting value, never a verdict — which is what stops a breakdown somebody else wrote from being
  charged to the agent as failure.

  **A declaration is a DEFERRED task, and that is the design rather than an accident.** `Task.submit`
  takes a work FUNCTION — it was built to run work, and a declaration has none: the work is the agent,
  across turns. So the submitted work returns a promise that stays pending until `task_complete`
  resolves it.

  The naive alternative is worth naming because it looks correct: work that returns immediately emits
  `task_started` and `task_completed` in the same tick, so every declaration is born finished and
  "declared and still open" can never be told from "never declared".

  **Completing an id that was never declared RAISES**, naming the id. A silent no-op would leave the
  agent believing the unit closed while the list still shows it open — the one outcome nobody can
  detect afterwards.

  **A registry that refuses is reported to the model**, not thrown: a registry being down is not a
  reason for the run to end.

## 14.3.0

### Minor Changes

- 4b23f36: The environment variables this package reads are now a CLOSED list in the README, gated both ways.

  An operator exported a variable and nothing happened, and there was no way to tell "this runtime does
  not read it" from "it read it and my value was wrong". `rules/foreign-config-surfaces.md` settles
  that for `.claude/` file surfaces in one sentence — _a surface is read, or it is refused with a
  reason about this product; it is never accepted and ignored_ — and the environment was the largest
  surface that sentence did not cover.

  **The list is closed, and that is the part worth having.** A variable absent from the table is not
  read by this package — not "undocumented", not "read somewhere else". One sentence answers for every
  variable anyone could export, including the ones nobody enumerated.

  | Variable                   | Security | What it changes                                                     |
  | -------------------------- | -------- | ------------------------------------------------------------------- |
  | `PROGRAMDATA`              | no       | where the machine-wide operator policy is looked for on Windows     |
  | `LOOPZERO_CODEX_CLIENT_ID` | **yes**  | which OAuth client the Codex device authorisation is issued against |
  | `LOOPZERO_DEBUG`           | no       | debug logging (the logs can carry request shapes)                   |

  **Three, not two.** `LOOPZERO_CODEX_CLIENT_ID` is read through a constant rather than a literal
  (`src/auth/device-provider.ts:97`, constant at `:93`), so it is invisible to any scan matching only
  `process.env.X` — and it is the one of the three that touches a credential path. A gate that missed
  it would have signed off on an incomplete list, producing from inside the gate the exact silence the
  list exists to remove.

  **The security column is a decision per row, not a keyword match.** A name containing `AWS` can be a
  plain address, and a name matching nothing can disable a control.

  `node scripts/check-env-verdicts.mjs` fails in **both** directions — a variable read and not listed,
  and a variable listed that nothing reads any more. The second is the quieter failure: after a
  refactor deletes the only read, the table keeps advertising a variable that does nothing, and no
  operator can detect that by experiment. The gate uses node's stdlib only, makes no network call, and
  reads nothing outside this repository.

## 14.2.0

### Minor Changes

- 8f35df1: `settingSources: { user: true }` now reads the operator's roots instead of changing nothing.

  The flag was accepted by the type, forwarded, and consulted by nobody. You could set it, see no
  difference, and have no way to tell "this runtime does not read it" from "it read it and my value was
  wrong" — the accepted-and-ignored failure this package removes everywhere else.

  ```ts
  import { resolveOperatorRoots } from 'loopzero-agents/config'

  const { definitions, withheld } = resolveOperatorRoots({
    user: true,
    grants: ['claude-code'], // only this admits the foreign root
  })
  ```

  It lives at `./config`, beside the operator POLICY reader, rather than in the root barrel — this
  package's README is explicit that _"the barrel is not the API"_, and the bundle gate measured the
  difference: 2 888 bytes every consumer would have paid to import an agent builder.

  **Two roots, one grant.** `~/.loopzero/skills/` and `~/.loopzero/agents/` are ours — `user: true` is
  the whole permission. `~/.claude/skills/` and `~/.claude/agents/` belong to another product under a
  shared home, and they pass the **same** `claude-code` dialect grant that already gates that product's
  project surfaces. `user` says which machine; the dialect says whose format. Collapsing the two would
  admit a foreign inventory on a flag that never mentioned it.

  **Every definition carries its origin.** `origin: 'loopzero' | 'claude-code'` — so you can tell a
  definition you wrote for this product from one you wrote for another, at the point you use it rather
  than by remembering which directory it came from.

  **A withheld root is named, never counted.** `withheld` reports the path and the grant that would
  admit it. Being told you lost something, without being told what, helps nobody.

  **Nothing changes for `user` absent or false.** No filesystem walk happens at all — asserted on the
  reported read count rather than on the empty result, because a read-everything-then-filter
  implementation produces the same result at the cost of a walk on every run.

  A root that exists and cannot be read raises `OperatorRootUnreadableError` rather than resolving to
  empty: reporting it as empty would be indistinguishable from an operator who configured nothing.

## 14.1.0

### Minor Changes

- 22a36da: `withPreCompaction` runs your work — and awaits it — before a transcript is rewritten.

  Until now the only signal near compaction was `compact_boundary`, which fires **after** the rewrite
  and returns `void`. A consumer wanting to persist state that compaction destroys had nowhere to put
  it, and the workaround was to build a policy on a turn hook and hope the ordering held.

  ```ts
  import { withPreCompaction } from 'loopzero-agents'

  const guarded = withPreCompaction(runner.compaction!, async (messages) => {
    await archive(messages) // the PRE-compaction transcript, still whole
  })

  await guarded.compact(transcript, { summarize })
  ```

  It is a decorator over `TranscriptCompactionStrategy`, so the result satisfies the same interface
  and every existing consumer accepts it unchanged. Registration is once per strategy rather than per
  call — a handler you have to remember to pass is a handler that is absent from the call site you
  forgot.

  **What it does not cover, stated here rather than discovered later.** The SDK's auto-compaction path
  — the one that fires on its own when usage crosses a threshold — has no consumer callback and none
  can be added from this layer. A handler registered here never runs on that path. Tracked upstream as
  `getloopscale/loopzero-sdk#653`; the limit is also stated in the docblock where hook events are
  declared, so it is visible from the file you would be reading when the question occurs to you.

  **Failure is reported, never fatal.** A handler that rejects, throws synchronously, or exceeds its
  bound (30s by default, configurable) is passed to your `onError` as a typed
  `PreCompactionHandlerError` carrying `reason: 'timeout' | 'threw'` — and compaction proceeds anyway.
  A run that cannot compact meets the context wall, which is worse than a run whose handler failed.

  The handler also receives an `AbortSignal` that fires when the bound is reached, so a cooperative
  handler can drop work that is now pointless instead of running on, detached, after compaction stopped
  waiting for it. Signalling is not stopping — the timeout is what releases compaction either way.

  The handler receives a readonly copy: `compact` documents that it never mutates its input, and a
  seam that handed out the live array would open a mutation path through that guarantee.

## 14.0.0

### Major Changes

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

### Minor Changes

- f28ebd5: `LOOPZERO.local.md` and `AGENTS.local.md` are read, and composed after the files they refine.

  The gitignored companion is where an operator keeps the standing corrections that matter most to
  them — the ones too personal or too situational to commit. Nothing read it. Measured 2026-09-12: a
  grep for the four `.local` spellings returned **0 files** across every package source tree, against
  a control of 4 for `AGENTS.md`; the same query over the newly-resolved `loopzero-sdk@5.5.0`
  returned **0** against a control of 23 for `CLAUDE.md`. The gap is in both layers, and raising the
  SDK floor did not close it.

  The failure is the silent kind: the file exists, it is named the documented way, nothing loads it,
  and nothing complains. The agent behaves exactly as it would if the operator had written nothing,
  which from the outside is indistinguishable from the instructions being wrong.

  **Order shipped with membership, because membership alone would have shipped broken.**
  `localeCompare` sorts `AGENTS.local.md` BEFORE `AGENTS.md` — `'l' < 'm'` — so adding the names to
  `DEFAULT_FILE_NAMES` and nothing else would compose the operator's correction _before_ the rule it
  was written to correct. The file would load and lose: a subtler version of the original defect, and
  just as quiet. `walkOrder` now emits three bands within a directory — public files, private files,
  then subdirectories — each boundary carrying its reason. The `lexicographic` mode stays literally
  alphabetical; it is the documented escape for a caller who wants the raw order.

  **The two chains are independent.** A local file never replaces its public sibling; both load. The
  trap avoided is one chain falling back to the other, where adding a `LOOPZERO.md` would silently orphan
  an existing `AGENTS.local.md` — a file the operator wrote, disabled by a file they added for an
  unrelated reason.

  **`CLAUDE.local.md` is deliberately not included.** `CLAUDE.md` is not in the public half of this
  list either, so a private companion to a file this seam does not read would pair with nothing. If
  `CLAUDE.md` is ever added, its companion comes with it.

  Also corrects two comments in the same file that `loopzero-sdk@^5.0.0` made false: one described a
  cast removed when the type began resolving — the symlink-escape **control it guards is untouched**,
  and the note stays so its removal does not read as the control being relaxed — and one duplicated an
  ordering rationale that now lives with the ordering.

- 914e177: A caller can now name the foreign root's instructions — `context` is a `CompatSurface`.

  `.claude/rules/*.md` had no name a consumer could write. The union was `'commands' | 'hooks' |
'plugins' | 'skills' | 'subagents'` — five names for a root that feeds six things — and the gate's
  own docblock had already written the rule that violated: "An enumeration used to NARROW a root must
  cover every surface that root feeds: a name absent from the vocabulary is a surface the caller
  cannot ask for and cannot be told it lost."

  It was measured from the other end. `loopzero-sdk` #652: `FileContextManager` consulted no
  foreign-dialect grant at all, so a cloned repository's `.claude/rules/*.md` reached the system
  prompt of a consumer who had declared only its own `.loopzero/` — while that same directory's hooks,
  skills, subagents and plugins were correctly withheld. Closing that gate is what makes the missing
  name here load-bearing: once the SDK honours a `context` grant, a caller with no word for it loses
  the rules silently.

  **This ships BEFORE the SDK release that honours it, and the ordering is safe in exactly one
  direction.** The SDK matches a narrowed `import` list per surface, so a name it does not recognise
  is never matched and changes nothing: on today's SDK the rules load as they always did, and on the
  next one the grant is what keeps them loading. The reverse order would take `.claude/rules` from
  every caller here with no name they could write to ask for it back.

  A consumer passing the bare `'claude-code'` literal is unaffected — it still means the whole root.
  What changes is that `import: ['context']` is now expressible, so taking a foreign repository's
  house rules no longer requires also granting it command execution.

### Patch Changes

- 6c1a602: Four `.claude` mechanisms are now declared out of scope, with the reason and the owner.

  An absence that reads as an oversight gets re-investigated at full cost by the next person. The
  `.claude` sweep produced a table with absences in it, and shipping that without separating "we
  decided not to" from "we have not got to it" reproduces the defect the table exists to prevent.

  Measured 2026-09-12: `keybindings`, `themes/` and `.claude.json` each return **0 files** across every
  package source tree, against a control of 31 for `skills`.

  | Surface                                       | Verdict                          |
  | --------------------------------------------- | -------------------------------- |
  | `keybindings.json`                            | out of scope — `loopzero-tui`    |
  | `themes/*.json`                               | out of scope — `loopzero-tui`    |
  | `~/.claude.json` — OAuth state, UI toggles    | out of scope — a CLI's own state |
  | `~/.claude.json` — personal-scope MCP servers | **not read yet**, and in scope   |

  **A framework has no keyboard and no colour.** It produces text and tool calls; the process that
  renders them owns which key does what and which escape codes it emits. Reading those here would let
  this package hold configuration it cannot act on, which is the accepted-and-ignored failure the whole
  table exists to prevent.

  **`~/.claude.json` is two things under one name, and the split is the point.** One verdict over the
  whole file would be wrong about one half whichever way it went: the OAuth state is a specific
  program's own session, and a library reading another program's login state reaches into something it
  neither owns nor can refresh — while an MCP server the operator registered for themselves is a
  framework concern, and this package already reads project-scope servers from `.mcp.json`. That half
  is **not refused; it is not done**, and the two stay distinguishable because the reader deciding
  whether to file a bug needs to know which one they are looking at.

  Declared in `README.md` and not only in the project's rules directory, because that directory is
  gitignored — a decision recorded only there is a decision made for one checkout.

  Separately, `SettingSourcesSelection.user`'s docblock stops describing a capability the runtime does
  not have: nothing reads the operator's root because of that flag (`includesSetting` is called with
  exactly `"project"` and `"plugins"` at `loopzero-sdk@5.5.0`). What the SDK _does_ read from
  `~/.loopzero/` — model-provider plugins, the provider trust file, transcripts, the HTTP cache — it
  reads unconditionally, governed by nothing. The flag is still accepted rather than refused: the
  measured consumer passes it on every run, including the untrusted-directory path where it is the only
  grant, so refusing would turn a graceful degradation into a throw for the case it exists to survive.

- 24e1fab: State, where hook events are declared, that no seam can run before compaction

  B-002 FR-004. A consumer needing to persist state before the transcript is compacted has no event to
  bind to, and could only learn that by writing a handler and watching it never fire.

  Measured against `loopzero-sdk@5.5.0`: `HookName` is a closed union of ten names with no compaction
  member, and `PluginContext.on` keys its callback by that union — so no event name can be added from
  this package. The SDK's own auto-compaction path is further out of reach: bundle-internal, absent
  from every emitted `.d.ts` and all 33 export subpaths, and it builds its own summarizer at the call
  site.

  The docblock now says so and names `getloopscale/loopzero-sdk#653`, the issue that unblocks it, so a
  reader arrives at the nine candidate seams already ruled out rather than repeating the enumeration.

  `hook-events.ts` is split out of `hook-spec.ts`, which had drifted to 616 lines against the 600 its
  brief caps it at. Every symbol callers import stays importable from `hook-spec.js`.

## 13.4.0

### Minor Changes

- 7a04f79: Resolve the memory root a subagent's `memory:` frontmatter promises

  `.claude/agent-memory/` was not a surface. Measured with controls: `agent-memory` returned 0 files in
  this package, and the 7 hits in `loopzero-sdk@5.5.0` are the internal module names
  `local-agent-memory*.ts` — the SDK's `MemorySettings` is a different feature, a vector store with
  embeddings. A subagent whose frontmatter said `memory: project` began every run with nothing while
  its own definition said otherwise.

  `resolveAgentMemory` resolves all three roots and reads `MEMORY.md` under the documented caps — 200
  lines and 25KB, both applied, with truncation REPORTED rather than silent.

  The three roots are decided together, because they differ in who can see the notes: `project` is
  committed and shared, `local` is kept out of version control, `user` crosses projects. An
  unrecognised scope is refused rather than defaulted — guessing `project` would publish, on the next
  commit, notes somebody wrote expecting privacy. A subagent name that would escape the root is refused
  for the same reason: the name comes from a file that arrives with the repository.

### Patch Changes

- 2e36483: Document which `.claude/` surfaces this package reads, and which it refuses

  The parity work landed across several releases and the README said nothing about any of it. A
  consumer had to read the source to learn that `agent-memory/` has three roots, that an unrecognised
  `memory:` scope is refused rather than defaulted, or that `workflows/*.js` is found and deliberately
  not executed.

  The table states each surface's state, and the `agent-memory/` section states the one thing a reader
  must not get wrong: the three roots differ in who can see the notes, so `local` never falls through
  to the committed root.

## 13.3.0

### Minor Changes

- b6e135e: Let a consumer read what the operator policy refuses

  `disableAllHooks` shipped in 13.2.0 working and unreadable. `OperatorPolicy` and
  `currentOperatorPolicy` were never exported, so nothing downstream could ask whether a policy was in
  force — a diagnostic could report `hooks: none` and never `hooks: refused by operator policy`, which
  is the ambiguity the switch exists to remove, restored one layer up in the type system.

  Found by auditing all 628 exported symbols against the built `.d.ts`, distinguishing DECLARED from
  merely MENTIONED: `OperatorPolicy` was declared in none of them, and `currentOperatorPolicy` appeared
  only inside a docblock, where a grep reads it as present.

  `OperatorPolicy`, `currentOperatorPolicy` and `mcpServerAdmitted` are now exported from
  `loopzero-agents/config`. Nothing about the policy's enforcement changes; what changes is that a
  consumer can see it and say so.

## 13.2.0

### Minor Changes

- af53600: Read the settings files the declared layers correspond to

  `SETTINGS_LAYERS` published a precedence stack — `user` 10, `project-shared` 20, `project-local` 30 —
  and opened no file. Measured with controls (`loadMcpJson` 5 files, an invented term 0):
  `settings.local.json` appeared once in this package, as a comment; `outputStyle` appeared zero times
  here and zero times in the SDK's built output.

  Three documented features were unreachable for that one reason. `settings.local.json` had a
  precedence and no reader. `outputStyle` had a loader — shipped in this same line of work — with no
  caller and no source for the name it takes. The session `env` had neither.

  `loadSettings` opens the three files, folds them through the existing `LayeredConfig` (rather than
  deriving a second answer to "which layer wins"), and reports which declared layers contributed
  nothing. `resolveOutputStyle` joins the two halves so the documented path works end to end: name a
  style in settings, get the style — and a named style with no file behind it still refuses, because
  returning nothing there would restore the silence this work removed.

  Unknown keys pass through untouched. The brief is the same mechanisms, not every configuration, and
  a reader that dropped what it did not recognise would silently discard an operator's settings.

- 88dd1ca: Translate a settings `permissions` block into rules the engine evaluates

  The SDK ships a real permission engine — `PermissionEngine(rules, { defaultAction })`,
  `PermissionRule`, `PermissionAction` — and it is a code surface: you construct it with rules. What
  was missing was the path from the FILE to those rules. Measured: `permissions` appears in 13 SDK
  files, and the SDK reads `settings.json` in three, of which two are sourcemaps and the third
  describes the hooks shape. An operator writing `{ "permissions": { "deny": ["Bash(curl:*)"] } }` got
  a file nothing translated.

  `permissionRulesFromSettings` renders `Tool` and `Tool(prefix:*)` / `Tool(exact)` into anchored
  rules, emitted deny-before-ask-before-allow because the engine is first-match-wins and an operator
  reading their own file top to bottom has no reason to expect an `allow` above a `deny` to win.

  Anything it cannot render faithfully — path globs, `~` expansion, per-tool argument names — is
  RETURNED as unsupported with a reason, never quietly turned into a matcher that almost fires. A
  `deny` an operator believes is in force and is not is strictly more dangerous than no rule, because
  without one they would have written the guard themselves.

- 6022a2a: An operator can refuse every hook a foreign configuration root declares

  `.claude/hooks.json` runs shell commands out of a working directory that usually arrived with the
  clone, and the operator tier had no switch for it: an operator who inherited an untrusted checkout
  could not decline hook execution without editing files inside it. `disableAllHooks` in the managed
  policy now drops the `hooks` surface where `resolveCompatSources` grants the root — one place, and
  the place whose own refusal message already says that root "includes hooks.json, which executes
  shell". It applies whether the consumer took the whole root or narrowed it, and when hooks were the
  only surface asked for, nothing is granted at all.

  Unlike every other key in this policy, a malformed value fails CLOSED: `"disableAllHooks": "true"`
  as a string is read as `true`, with a warning naming what happened. The asymmetry is the reason —
  fail-open is silent and unsafe, fail-closed is loud and recoverable. An absent key still means hooks
  run, so no existing consumer changes behaviour.

### Patch Changes

- c692b54: Report a malformed operator policy to every reader, not just whichever ran first

  `currentOperatorPolicy` memoises, and the memo took the warn channel with it: the first caller in the
  process received the warnings and every caller after passed a channel that was never invoked.
  Measured with a policy declaring `disableSkillShellExecution: "true"` — a string where a boolean is
  required — the first reader heard one warning and the second heard none.

  Three modules read this policy and nothing orders them, so whether an operator learned their policy
  was malformed depended on which code path a given application happened to run first. The whole
  operator tier is a set of refusals; one that silently fails to apply, in a process where nobody is
  told, is the failure the tier exists to remove.

  The warnings are now kept beside the policy and replayed to each reader. A well-formed policy
  collects nothing, so nothing is replayed and no new noise appears.

## 13.1.0

### Minor Changes

- 62f64de: `loadOutputStyle` reads `.claude/output-styles/*.md`, so a configured output style is no longer
  ignored.

  Measured for B-022 against the parity reference, which loads the project and home directories with
  the project winning and honours the `outputStyle` key of a `settings.json`. This layer read none of
  it: a grep for `output-style`, `outputStyle` and `output_style` over every package source tree
  returned **0 files** against a control of **26** for `skills`, and the same query over the SDK's
  built output returned **0** against a control of **22** for `SKILL.md`.

  The failure was the silent kind. An author writes a style, selects it, gets ordinary responses back,
  and cannot tell "my style is wrong" from "nothing reads styles".

  - The **project wins** over the home directory, as the reference resolves them. Searched rather than
    merged: a style is one document, and two files with one name are a choice, not a composition.
  - **A named style with no file THROWS** a typed `OutputStyleError` listing the directories searched.
    Returning `undefined` there would reproduce the exact state this fixes. A style that was never
    requested still returns `undefined` — not configuring one is the ordinary case, not an error.
  - **`keep-coding-instructions` is carried**, because a style REPLACES the built-in
    software-engineering instructions by default. A consumer who does not know that loses them
    silently, so the flag travels and the decision stays with the caller.
  - **A style with no frontmatter is still a style** — the whole file is the body and every key takes
    its default. `tsc` found that case, not a test: `splitFrontmatter` returns `undefined` for a file
    with no fence, and esbuild strips types so vitest never saw it.

  Composing the text into the prompt stays with `composeInstructions`, which already owns the
  character budget and the drop report. A style pushed past the ceiling is reported through the same
  path as every other source rather than through a second one invented here.

- b3a61c3: An operator can declare `apiKeyHelper` — a command that prints a credential — in the operator policy,
  and `resolveOperatorApiKey` from `loopzero-agents/auth` runs it.

  Measured before (B-069): `apiKeyHelper`, `awsAuthRefresh`, `gcpAuthRefresh` and `otelHeadersHelper`
  all returned zero occurrences against a control of 31 on the word `hooks`. An agent holding a token
  that rotates failed mid-run, and the only answer was to restart the process with a fresh environment
  variable.

  It is an OPERATOR declaration, not a `defineAgent` argument, per the decision B-065 recorded: the
  person answerable for what runs on a machine is frequently not the person who wrote the code, and a
  command that mints a secret is the most operator-shaped thing in the system.

  Three refusals are part of the contract, each pinned by a test:

  - **A helper that hangs** is killed at 10 s (configurable) and fails with a typed error naming the
    command. A credential helper runs before every request that needs the key; "the agent is slow" is
    the hardest symptom to trace back to a line in a policy file.
  - **A helper that prints nothing** fails rather than returning `''`, which would surface later as a
    401 whose message says nothing about the helper.
  - **The output never reaches the error text.** A failure is read from logs, issue trackers and
    screenshots. `stderr` is not even named as a callback parameter.

  `runCredentialHelper` — which takes an arbitrary command string — is deliberately NOT exported.
  Offering it publicly would hand a caller the choice of what to execute, the exact decision the
  operator tier exists to take away from them.

  `awsAuthRefresh`, `gcpAuthRefresh` and `otelHeadersHelper` are still absent, and the module says so
  rather than leaving silence: the first two refresh an ambient cloud session instead of returning a
  value, and the third supplies headers for a telemetry exporter this layer does not own.

### Patch Changes

- 996538d: An `.mcp.json` field this runtime does not carry is now REPORTED instead of silently dropped.

  `buildEntry` assembled each server from a fixed set of keys and let everything else fall off the end
  in silence. Measured (B-071): `alwaysLoad` is declared by the reference format, allowlisted away
  here, and nothing said so. That is the shape B-032 closed for hooks — an author who writes a field
  and sees the server start has been told, by the absence of any complaint, that the setting took
  effect.

  The report is general rather than a special case for the one field somebody measured: naming only
  `alwaysLoad` would fix the instance and leave the class, and the format gains keys faster than this
  layer does. The server still starts — refusing an entry over an unknown key would turn a cosmetic
  mistake into an outage.

  `alwaysLoad` gets its reason named in the message: it marks a server whose tools load eagerly rather
  than through TOOL SEARCH, and tool search does not exist here, so there is nothing for "always" to be
  relative to. Honouring it would mean inventing a behaviour and shipping it under the format's name.

  Two absences are now stated in the module rather than left implicit:

  - **Tool search.** This runtime always sends every server's full tool list. The cost is context, not
    correctness — and it is why `alwaysLoad` is refused rather than accepted.
  - **The user-level `.mcp.json`.** Only the project file is read. A second location is a precedence
    decision, not a second `readFileSync` — which file wins per key, whether a user may add a server
    the project did not declare, how that composes with the operator gates that already decide which
    servers may start. It belongs in the named settings stack, not in a merge rule invented inside a
    loader.

- bdd160d: Report a `.claude/workflows/` directory instead of passing over it in silence

  A project that declares the `claude-code` dialect and ships workflow scripts now learns, on load,
  that they were found and not executed — with the reason and with the supported alternative. It was
  previously the one surface of the dialect that produced no message at all, so an author who watched
  rules, skills, subagents and commands load out of the same folder had no way to tell a broken
  workflow from a workflow nothing reads.

  The scripts are still not executed, deliberately. Every configuration surface this package loads is
  data; a workflow file is code, and executing JavaScript found under a caller-supplied directory is a
  trust decision that belongs to the consumer rather than to a library. The orchestration itself is
  unaffected — `Workflow`, `agentStep` and `createSquad` from `loopzero-sdk` build the same pipeline
  from an import the consumer writes.

- a50c6af: `AgentBuilder.plugins()` and `defineAgent({ plugins })` accept all three plugin kinds the SDK
  defines, not just one.

  `CodePlugin` required `register`, so it admitted `kind: "general"` and refused `kind:
"model-provider"` (which carries `profile`) and `kind: "memory"` (which carries `createProvider`).
  The docblock on `AgentBuilder.plugins`, written in the same change, already described the parameter
  as taking "a model provider / memory adapter (`kind: 'general' | 'model-provider' | 'memory'`)" — so
  the prose promised three kinds while the type admitted one.

  Found by a real consumer rather than by a gate. On `loopzero-agents@13.0.0`, LoopCode's build stopped
  with `Property 'register' is missing in type 'BasePlugin & { kind: "model-provider"; profile:
ProviderProfile }'`. Nothing in this package caught it: 1 799 tests, `tsc`, eslint, knip and CodeQL
  were all green over a type that refused two thirds of its own contract.

  What the guard is FOR is unchanged: the Claude Code filesystem-bundle form (`{ type, path, source,
marketplace }`) is still refused with a message naming where a bundle belongs. An object carrying a
  `name` and none of the three capability keys is still refused too — widening to three kinds must not
  widen to "anything with a name", which would let the bundle form back in through the front door.

- e0813b5: Say at `DelegateOptions.cwd` that a worktree gets no gitignored files

  Pointing a sub-agent at a git worktree you created gives it a checkout without `.env`, without local
  config, without credentials — and the resulting failure reads as a broken agent rather than as a
  missing file. The option now says so.

  No copier was built, and the reason is that there is nothing to copy into: this layer creates no
  worktree. Measured with controls — zero `git worktree` invocations, zero `isolation` options, the
  four files mentioning the word being a trust comment, a memory-scope comment, a detector for running
  inside one, and a sentence in a prompt. A `.worktreeinclude` implementation would be a mechanism for
  an event that never happens here.

  The absence is held falsifiable rather than merely asserted: a test fails the day something does
  create a worktree, and names the obligation that arrives with it.

## 13.0.0

### Minor Changes

- c59abf6: A foreign configuration root can be imported in part

  `resolveCompatSources` returned the bare literal `'claude-code'`, which the SDK reads as "import
  every surface" — hooks, plugins, skills, subagents. `settingSources.claudeCode.import` now names the
  surfaces, and the resolved value carries them.

  The distinction is the reason the grant exists: `.claude/` usually arrives with the clone and its
  `hooks.json` executes shell, so "take the skills, refuse the hooks" is the ordinary thing to want,
  and the only choices were all of it or none of it.

  Absent `import` still means the whole root, so nothing existing changes. An EMPTY list is refused
  rather than guessed: "no surfaces" and "unset, so all of them" are both defensible readings of `[]`,
  they differ by whether shell executes, and picking one would settle a security question by
  convention.

  `CompatSurface` and `ResolvedCompatSource` are declared here rather than imported from the SDK, for
  the reason already recorded beside the literal: they do not exist in `loopzero-sdk@4.52.1`, this
  package's declared floor.

  Closes getloopscale/loopzero#686.

- ca44ee7: A narrowed foreign root can name `commands`

  `settingSources.claudeCode.import` narrows the foreign root to named surfaces, and `CompatSurface`
  listed four of them — `hooks`, `plugins`, `skills`, `subagents`. It fed a fifth: this package loads
  `<projectDir>/.claude/commands/*.md` itself, outside the SDK's `compatSources` path. The name was
  missing from the vocabulary, so a consumer could neither ask for that directory nor be told it had
  gone unread, and `loadCustomCommands` tested `sources.includes('claude-code')` — string equality
  against a union whose narrowed member is an object, so every narrowed list read as _not declared_.

  `CompatSurface` now includes `'commands'`, and the loader understands both shapes: the bare source
  name grants every surface the root feeds, the narrowed form grants the ones it names.

  Purely additive — before this, no narrowed list reached the directory at all, so nothing that works
  today stops working. A narrowed list that wants foreign commands adds `'commands'` to `import`.

  An enumeration used to narrow a root must cover every surface that root feeds; otherwise it is not
  a narrowing but an undeclared drop. Reported as getloopscale/loopzero#704, found by measuring a claim
  in a consumer's adoption report rather than by any test here — the fifth time a gap in this
  package's public surface was invisible from inside it.

- dcb461f: `.plugins()` refuses a filesystem-bundle entry instead of accepting and ignoring it, and its parameter says what belongs there.

  **BREAKING:** `plugins` was `readonly unknown[]` and is now `readonly CodePlugin[]`. Anything that
  already passed `{ name, register }` objects is unaffected.

  The word `plugins` appears in both vocabularies and means different things. This layer's are CODE
  objects registered with the runtime's lifecycle seam; the Claude Code format's are filesystem
  BUNDLES. A consumer who read the other product's documentation passed
  `[{ type: 'local', path: './p' }]`, the compiler accepted it because the parameter was `unknown[]`,
  and the agent ran with the plugin absent — **the typecheck that should have caught it was what let it
  through**.

  **The survey's "not implemented on either side" was too strong, and the correction matters for the
  error message.** A bundle _directory_ is discovered: `pluginBundleDirs` reads `.claude/plugins/*` and
  `.loopzero/plugins/*`, and the `skills/` and `agents/` subdirectories of each are loaded. What is
  absent is the manifest (`.claude-plugin/plugin.json`), marketplaces, and the format's other
  contributions — hooks, MCP servers, output styles, LSP servers.

  So a path-shaped entry is not refused because bundles are unsupported. It is refused because this
  _parameter_ is not how a bundle is declared, and the message says where one goes and what a bundle
  does and does not contribute. A refusal that does not name where the capability lives sends the
  reader to a changelog.

  The check runs at the projection, the single point every authoring path converges on. Putting it on
  the builder method would miss `defineAgent({ plugins })` and the capability — which is how the shape
  reached the runtime unexamined in the first place.

  A plain wrong value gets a different message from a bundle reference: a string is not a bundle, and
  pointing its author at a `plugins/` directory would send them somewhere that cannot help.

- 6b07960: New `grantGate(store, classify)` in `loopzero-agents/auth` — the supported way to put a
  `PermissionStore` in force.

  The store shipped with a careful grant key, a "deny by default, always" docblock and no reader.
  Measured: `isGranted` had zero callers outside its own unit test, and `PermissionStore` appeared in
  zero files across six sibling repositories. An operator reading `.loopzero/tool-permissions.json` to
  learn what an agent may run was reading a control that was not in force — a grant and its revocation
  produced identical behaviour.

  `grantGate` adapts the store to `pre_tool_call`, which is documented as the only hook with veto
  power and runs before the tool by construction, so a refusal is a refusal before the side effect. No
  new gate and no framework wiring: nothing is enforced unless a consumer attaches the handler, and an
  agent that does not is unaffected.

  `classify` returns `{ governed: true, query }` **or** `{ governed: false }` — a tagged union whose
  BOTH arms carry the discriminant. A bare `undefined` would say "this tool needs no permission" and
  "I forgot this tool" in the same word, and on a security gate the second must not silently pass.

  The discriminant is on both arms because the first shape — discriminated by whether a `governed` KEY
  was present — **failed open**: a consumer writing a policy record `{ governed: true, scope }` and
  spreading it into the query got the tool waved through, and so did `governed: undefined`. TypeScript
  does not stop that; excess properties pass freely through a variable or a spread. Fail-closed is now
  measured across `true` / `undefined` / `false` / `null`, and only `false` passes.

  Named `grantGate`, not `permissionGate`, because `loopzero-sdk` already exports `PermissionGate`,
  `PermissionGateContext`, `PermissionGateDecision`, `PermissionEngine` and `PermissionPlugin`. The
  rename also says something true: this gates on a standing grant the operator made, and the SDK's
  permission engine is a separate system — neither satisfies the other.

  A classifier that throws DENIES, naming the throw, rather than ending the turn. A corrupt store
  denies with a message that says so — "the permission store could not be read, so no grant applies" —
  distinct from "no standing grant matches", so an operator can tell the two apart.

  The read error's own text is deliberately NOT in that message: the veto travels to the model, and
  `lastReadError.message` carries the absolute store path and its file mode. It stays on
  `store.lastReadError` for the operator, which is where the actionable remedy (`chmod 600 …`) lives.
  The scope IS still interpolated, so this narrows the exposure rather than eliminating it.

  **Composing with a `pre_tool_call` you already have**: the field is singular, so assigning the gate
  over an existing handler loses one of the two silently. Compose explicitly —
  `async (ctx) => (await gate(ctx)) ?? (await mine(ctx))`; first veto wins.

  `PermissionStore`'s docblock now states that the class enforces nothing on its own, and records the
  precedence among the surfaces IN THIS PACKAGE that can refuse a tool — saying plainly that the list
  is not exhaustive, because `loopzero-sdk` has its own permission system that neither knows about
  these nor is known by them.

- a7e35bb: A guardrail returning `action: 'redact'` with no replacement `text` now throws
  `MalformedGuardrailResultError` instead of silently redacting nothing.

  `GuardrailResult.text` is optional, so such a guard compiles and reads like a working one. The
  pipeline tested `r.text !== undefined` and moved on, so the caller received the original text and
  believed a guard had run on it — the operator believing a protection is in place when none is.

  **This is a behaviour change.** A guard relying on the previous no-op will now throw. That is
  deliberate: the alternative is unredacted output reaching a model because a guard was written wrong.
  `text: ''` is unaffected and always was a real redaction — a guard choosing to erase everything.

  `MalformedGuardrailResultError` is exported from `loopzero-agents`, carries the guard's name and the
  phase, and is not retryable.

  This also reaches the streaming path (`moderateOutputStream`), which shares the same pipeline: a
  malformed guard there now throws where it previously continued.

- dcb461f: `blockAppliesTo(block, filePath)` is exported from `loopzero-agents/config`.

  `InstructionBlock.scopes` carries the `paths:` frontmatter, and the package shipped no way to apply
  it — no glob matcher existed anywhere in the tree. A consumer who wanted to honour a scope had to
  invent the semantics, and two consumers would invent two.

  The field's own docblock names the consequence of getting it wrong: "A consumer rendering the block
  would then apply a rule written for one subtree EVERYWHERE — the one frontmatter failure with a
  consequence, and a silent one."

  Delegating the **decision** to the product is deliberate and unchanged: a consumer still chooses
  whether to filter. What changes is that it now has the **means**.

  `scopesUnreadable` answers `false` for every path. That is the fail-closed half the flag was invented
  for — a `paths:` key that was declared and yielded nothing must not read as "no scope declared",
  because those two are indistinguishable in `scopes` alone and only one of them is safe to publish
  everywhere.

  **Supported:** `**` (crosses separators), `*` (does not), `?` (one character) — the three the SDK's
  own rule activation implements. **Not supported:** brace expansion `{a,b}` and character classes
  `[abc]`, which match literally and therefore almost certainly not at all. That floor is deliberate:
  three wildcards are a dozen lines, and a glob dependency would carry a transitive tree into a package
  with three direct dependencies. Needing the fuller grammar is a decision to make out loud.

- dcb461f: A shared session store can be declared through the authoring surface. Serverless and multi-pod were unreachable without it.

  The SDK takes `local.sessionStore` — a Postgres / Redis / KV / durable-object store used as the
  primary session store and resume source, for deployments where the filesystem is ephemeral or the
  next request lands on a different host. Measured: `sessionStore` returned 0 files in this layer.

  This layer's stated doctrine, repeated across roughly eight docblocks, is that a consumer should not
  import `loopzero-sdk` directly. With no authoring surface for the store, the only way to reach it was
  to do exactly that — so **the doctrine and the capability disagreed, and the consumer paid**.

  `SessionStoreCapability` writes the field and `assembleM8CreateOptions` projects it. `SessionStore`
  crosses the barrel with it: forwarding a capability whose type cannot be named does not close the
  gap, and the item says so.

  The block is written only when a store was declared. An unconditional write creates `local` for every
  agent — a claim about setting sources and a cwd that no author made. The first version of the control
  asserted only `local?.sessionStore`, which passes for the unconditional write too since the key lands
  as `undefined` either way; it asserts the block now.

  Two existing gates fired on this change and were right both times: the compile-time waist-field
  exhaustiveness check demanded the new field be classified, and the derived coverage test demanded the
  capability join the "everything switched on" fixture. Neither needed to be found by review.

- 5211721: `moderateOutputStream` now delivers the redacted text to the client instead of computing it and
  replaying the original events.

  It called `runOutputGuards` and discarded the return value, so a guard that redacted correctly had
  its work thrown away: measured against the built artifact, a guard returning `[REDACTED]` delivered
  `sk-abc123`. Only `block` reached the client honestly.

  **Signature change**: `moderateOutputStream` takes a fourth argument,
  `rebuildText: (text: string, replaced: E) => E`, which builds one event carrying the
  moderated text, given the text-carrying event it replaces. It is required rather than optional —
  optional would let the function compute a redaction it cannot apply, which is the defect being
  removed. Only the caller knows how to construct its own events.

  **`extractText` MUST match exactly one event kind.** When it matches several, they COLLAPSE INTO
  ONE — measured: `[thinking('CoT: the key is sk-abc'), message(' Here you go.')]` yields a single
  `message` reading `"CoT: the key is [R] Here you go."`, with no `thinking` event surviving. A
  consumer who wants reasoning moderated runs a SECOND pass over that kind rather than widening one
  extractor.

  `replaced` does not prevent that collapse, and an earlier draft of this entry said it did. What it
  buys is narrower: the surviving event keeps the KIND and metadata of the text-carrying event it
  replaces, instead of being rebuilt from the text alone. `replaced` is ALWAYS the event being replaced.
  It was typed `E | undefined` for a case that cannot happen — a stream where no event carried text
  returns from the absence check before the guards run, so `rebuildText` is not reached at all. It is
  also never a non-text event, because a caller spreading one would emit a duplicate of it.

  **Second signature change**: a fifth argument, `rebuildResult: (text, result) => R`, applies the
  moderated text to the generator's RETURN value. A stream has two channels and the first release of
  this fix moderated one: the events were redacted while `step.value` — the aggregate `run()` returns
  — still carried the original text. Measured: the guard computed `"the key is [R]"` and
  `run().response` was `"the key is sk-abc123"`, so **`run()`, the primary non-streaming API, kept
  delivering the secret**. That was this fix's own defect one channel over. Required for the same
  reason `rebuildText` is; passed rather than re-derived, because re-running the guards on the
  aggregate would apply a non-idempotent guard twice.

  When the text is unchanged, the buffered events are replayed verbatim as before. When it changed,
  the **last** text-carrying event is REPLACED by a newly built event carrying the whole moderated
  string, and the earlier text events are dropped. Events carrying no text are never dropped. Note
  "replaced", not "modified": any non-text payload the surviving event carried is lost, as is that of
  the dropped ones — a consumer whose text events carry per-event metadata should moderate one kind
  only, or rebuild from `replaced`. An event whose extracted text is the EMPTY STRING is still
  text-carrying and can be the one replaced.

  **Known consequence:** when text events straddle a non-text event, their relative order does not
  survive a redaction. Given `text('tok ') , tool_call , text('sk-abc')` the client now receives
  `tool_call , text('tok [R]')` — text that preceded the tool call follows it. Landing on the last
  text-carrying event keeps a trailing terminator in place and keeps any completion claim after the
  work that produced it; what it cannot keep is the interleaving, because the redaction is about the
  whole string and the boundaries are gone by the time it exists. A test pins this so it is found
  here rather than in a transcript that stopped making sense.

  A guard that rewrites **unconditionally** — a disclaimer appender, a trim, an NFC normaliser —
  takes this path on every stream that DOES carry text. The cost is not proportional to how much the
  guard changed. It does NOT add a text event to a round that produced none — this entry claimed so,
  and the absence check refuses it: a tool-only round yields its tool call and nothing else.

- dcb461f: The served handle offers a schema-validated, tool-using run. The capability existed and the door did not.

  **The survey's conclusion did not survive measurement.** It said "structured output cannot be
  combined with tools", on evidence that `outputFormat`, `structuredOutput`, `outputSchema` and
  `responseFormat` returned 0 files here, and that `generateObject`'s options carry no `tools` field.
  Both facts are true; the conclusion is not.

  `generateObject` is the **toolless path by design** — it builds a transient agent whose only tool is
  the synthetic output tool. The tool-using path is `agent.generate(input, { output })`, which runs the
  agent's normal tool loop, the user's tools first, and then coerces the final answer into a Zod schema.
  It exists on the published SDK's agent.

  **The real gap was this layer's.** `SdkAgentHandle` — what is served to ACP, the delegation surfaces
  and the autonomous loop — declared `send` and `dispose` and not `generate`, so a consumer of
  `loopzero-agents` could reach it only by importing `loopzero-sdk` directly. Same shape as the session
  store: the capability existed, the door did not.

  It is optional on the interface, because a caller-injected handle (tests, a custom transport) need not
  implement it, and requiring it would break every such double to add a method most never call.

  **Both wrappers forward it**, and that is the half that actually breaks: `withStepCeiling` and
  `withGuardrails` each construct a new object, so every method they do not name disappears — the
  consumer meets the loss at runtime as "the handle has no `generate`", after the types said it had
  one. Each forward is pinned by its own mutation.

  `generate` is **not** put through the output guards, stated rather than assumed. It resolves to a
  validated object and those guards moderate text; running them over a serialised object would moderate
  a shape no guard was written against. Guarding the structured path needs its own decision about what
  a redaction means to a schema, and inventing one here would be the gate that reports without gating
  this module already refuses to build.

- dcb461f: A usage record can carry the cache split that justifies its cost, and usage can be narrowed by model.

  **Two of the item's three claims did not survive measurement, and the correction is the point.**

  The survey reported "cost is computed without cache-token accounting, so it is systematically wrong",
  on evidence that `cacheCreation`, `cache_read`, `modelUsage` and `total_cost_usd` returned 0 files.
  Those are the _wire_ spellings. The real field names are `cacheReadTokens` and `cacheWriteTokens`,
  carried in five files of this layer — `DoneEvent.usage` has had them since V4-O.

  Nothing in this layer _computes_ cost either: `costUsd` is supplied by the caller on the record, and
  the storage only sums what it is given.

  **What was genuinely missing is narrower and still worth closing.** `UsageRecord.tokens` was
  `{ input, output }`, so a record stated a cost it could not explain: cached reads are billed at a
  fraction of input tokens, and two runs with identical `input` totals and different cache ratios cost
  different amounts. The audit trail showed the figure and not the reason. `cacheRead` and `cacheWrite`
  are optional and **absent rather than `0`** when a provider does not report — "not reported" and
  "reported as zero" are different facts, and defaulting would claim a measurement nobody made.

  **The per-model breakdown was absent at the query surface**, not in the data: every record carries
  `model`, and `UsageQuery` had no way to ask. It is a query rather than a second shape on
  `UsageResult`, because a breakdown returned alongside a total is two numbers that can disagree; one
  source asked a different question cannot.

  One implementation note worth keeping. The model predicate first carried an explicit
  `kind === 'tool'` exclusion, and a mutation proved it dead: `getUsage` already drops tool records
  before summing, so inverting the condition left every assertion green. It was removed rather than
  kept — a conjunct that cannot change an answer reads as a second condition somebody needed, which is
  how a dead branch survives review.

- 1202e86: A failed injected command now aborts the expansion instead of building a prompt out of its own error message, and a fenced command block is refused instead of ignored.

  **BREAKING:** `expandCommandTemplate` used to promise it never throws. It now throws in exactly two
  cases, both of which produce NO prompt rather than a wrong one.

  **The failure path.** The spec is explicit — "A failed command aborts the entire skill invocation…
  Claude never sees the skill content for that invocation." What happened instead was substitution plus
  a warning: a command whose `gh pr diff` failed produced a prompt containing
  `fatal: not a git repository`, handed to a model that had been asked to review a diff, which answered
  as though that _were_ the diff.

  The previous behaviour was decided, and the reasoning it was decided against is worth keeping:
  substituting SILENCE renders as a command that ran and returned nothing, which the model cannot
  detect. That is correct, and it weighed the wrong two options. Substituting the ERROR is worse than
  silence, not better — `fatal:` reads as prose, while silence at least leaves a gap. The third option
  is the one the spec names, and the only one where the caller learns anything.

  **A missing `@file` is still a warning**, deliberately. The line is what the template CAUSED versus
  what it merely POINTED at: only the first can hand the model a plausible lie.

  **The fenced form.** A ` ```! ` block containing real commands came back byte-identical — the
  model received the command text as markdown, nothing ran, and nothing said so. It is now refused with
  a message naming the inline form, rather than implemented: "run a multi-line block" has real
  unanswered semantics (each line a command, or one script? which shell? what is the exit status of
  four lines?), and inventing them would ship behaviour under a name that promises the spec's. The
  detector is anchored to a line of its own, so an ordinary ` ```bash ` block is untouched.

  Callers that relied on best-effort expansion should catch `ConfigurationError` with code
  `command_template_segment_failed` or `command_template_fenced_block`.

- 1202e86: An operator can stop a skill body from running shell.

  A skill is a markdown file a repository can carry, and `` !`command` `` in its body executes at
  expansion time. Measured: `disableSkillShellExecution` returned 0 files here and 0 in the SDK dist,
  against a control of 31 on the word `hooks`. The only way to decline was to stop reading skills at
  all.

  **The switch lives inside the expander, and that inverts an invariant on purpose.** The module's rule
  was "never spawns anything and never opens a file — `shell` and `readFile` are injected, [because]
  the trust decision is the caller's, not this module's." That _reason_ is what the operator-tier
  decision overturned (README § "Who decides policy"): the caller decides everything the operator has
  not spoken about. Leaving the check to the caller would have made it a constructor argument again,
  which is the shape the decision replaced. The module still spawns nothing — it refuses _before_
  calling the injected `shell`, and that ordering is pinned by a mutation test.

  **This package reads the policy file itself**, rather than importing `loopzero-sdk`'s reader. It
  ships from a separate repository against a published SDK (`^4.52.1 || ^5.0.0`), so a symbol added to
  that package's source is not importable here until it is released — and a control that only works
  after somebody else cuts a release is a control nobody can reach. One FORMAT (Claude Code's path and
  key names) is the contract; two readers that release independently is a consequence of the repository
  boundary, stated rather than hidden.

  **What this does not pretend:** `expandCommandTemplate` has zero production callers, measured across
  `loopzero`, `loopzero-sdk`, `loopzero-tui`, `loopzero-studio` and `loopzero-hub`. The hazard has no live
  path today. Enforcing at a call site that does not exist would have been the unreachable-control
  failure; enforcing here means the switch bites the moment a caller appears rather than being
  remembered then.

  A value the reader cannot understand — `"disableSkillShellExecution": "true"`, a string — is reported
  and ignored, never coerced. Accepting it by truthiness would make `"false"` forbid shell too.

- 1202e86: An operator can decide which MCP servers from a project `.mcp.json` may start. Nothing decided before.

  Measured: `allowedMcpServers`, `deniedMcpServers`, `allowManagedMcpServersOnly`,
  `enabledMcpjsonServers`, `disabledMcpjsonServers` and `enableAllProjectMcpServers` all returned 0
  files, against a control of 31 on the word `hooks`, while `loadMcpJson` does read `<cwd>/.mcp.json`.

  **The loader shipped and the gate did not, which is worse than having neither** — a consumer who
  wanted the convenience of the file inherited the exposure without being offered the control.

  **The default is now decided rather than inherited.** It stays "every declared server starts",
  because the file is the project's own declaration and refusing it outright would break every existing
  consumer to protect against something they wrote themselves. What changed is that an operator can
  narrow it: `deniedMcpServers` removes named servers, and `allowedMcpServers` — once present — makes
  the list exhaustive. An absent allow list means "no allow list", not "allow nothing"; an empty array
  is a real decision and refuses everything.

  **Deny wins over allow.** A server named in both is a contradiction, and the safe reading of a
  contradiction is the restrictive one — resolving it the other way would let an allow entry re-enable
  something an operator explicitly refused.

  A refused server is **named** in the warning channel, like every other refusal in this loader: a
  server that silently does not start is indistinguishable from one that started and has no tools.

  One trust vocabulary, not two. This composes with the same `managed-settings.json` the hook and
  skill-shell controls read, with the same "the project cannot switch it off" precedence and the same
  report-never-carry rule. `TrustPosture` is unchanged and stays what it is — the gate over whether a
  directory's config is read at all; this is the gate over which servers inside an admitted file may
  start.

  A list value of the wrong shape — `"deniedMcpServers": "postgres"` — is reported and ignored.
  Coercing a bare string would make every character a server name; ignoring it silently would leave the
  organisation believing a server is blocked.

- 98b2565: `resolveSettingSources` now returns `readonly GatedSettingSource[]`, and
  `CompiledAgentOptions.settingSources` takes that type — so a setting root no `TrustPosture`
  authorised no longer fits the field.

  `define-agent.ts` claimed that field "can only ever hold roots that some posture authorized".
  Measured against the emitted `.d.ts`: `setOnce(draft, 'settingSources', ['mdm','team','user','plugins'], 'cap')`
  typechecked **cast-free**. Writing a `Capability` is the documented way to extend the builder, and a
  capability writes the draft directly — so the gate was reachable around, for `project`, the root it
  exists to protect.

  A brand rather than a runtime check, because the obvious runtime check does not work: reading
  `draft.provenance` to refuse a capability's write would also refuse the LEGITIMATE builder path,
  which writes through `setOnce` too. What differs is where the value came from, and that is what a
  brand carries.

  **It refuses the accident, not the determined caller** — `as never` defeats it, like every brand.
  Saying so is the point: the comment it replaces claimed an invariant nothing enforced.

  **New: `settingSources.plugins`**, taking the same `ProjectSettingsGrant` as `project`.
  `PluginsManager.refresh` loads executable bundles from the same cwd-controlled tree, usually
  arriving with the clone, so it gets the same gate and not a weaker one. This is the root the SDK
  genuinely reads and the facade withheld.

  `team` and `mdm` stay absent, and that is the item's original premise dying under measurement: the
  SDK never reads them — `includesSetting` is called with exactly `"project"` and `"plugins"` — so
  forwarding them would be a capability in the type and nothing at runtime.

  **Migration**: a consumer constructing `CompiledAgentOptions` by hand must build roots through
  `resolveSettingSources` instead of a string array. That is the supported construction and always was.

  **Also: a narrowed `claudeCode.import` is now REFUSED on an SDK that cannot read it.**

  That field's docblock said the narrowed form was "refused at resolve time" below `loopzero-sdk`
  5.4.0. Nothing read a version for it — the only checks in this layer are the hook gate (a different
  option) and a `compatSources` warning that returns silently for any major ≥ 5. So on
  5.0.0 ≤ SDK < 5.4.0, inside this package's declared `^4.52.1 || ^5.0.0`, a narrowed `import` was
  forwarded, dropped by the runtime in silence, and the foreign root was **not read at all** — a
  consumer asking for "the skills but not the hooks" got nothing, which is further from what they
  asked for than the un-narrowed form. `compatSources` landed in 5.0.0 and the narrowing in 5.4.0;
  treating the two versions as one was the defect.

  `CompatImportUnsupportedError` now refuses, naming both versions and what would otherwise happen.
  It refuses rather than warns because a silent nothing is discovered by wondering why a skill is
  missing. An unreadable version is refused too: "cannot tell" and "is supported" must not collapse.

  **And `commands` is subtracted before the compat sources reach the SDK.** The two vocabularies
  diverge by one name on purpose — `.claude/commands/*.md` is read by this package and never by the
  SDK — and `setting-sources-gate.ts` prescribed the subtraction as advice to consumers while the
  projection that needed it did not do it. Measured: `import: ['commands']` forwarded a list
  containing zero names the SDK defines, which is its own empty-list case — the exact ambiguity
  `resolveCompatSources` refuses one layer up. A source whose surfaces all belong to this layer
  is now dropped from the SDK's list rather than sent empty.

  `CompatImportUnsupportedError` is exported from `loopzero-agents/bridge`, so a consumer can catch the
  refusal by class rather than by matching its message.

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

- feb5781: `AgentBuilder.create().hookApproval()` — the fluent twin of `defineAgent({ hookApproval })`

  `13.0.0-next.7` shipped the hook approval gate reachable through `defineAgent` and capabilities, and
  not through the fluent builder. A consumer that authors with `AgentBuilder.create()` had no way to
  reach it: `.use()` composes presets rather than sinking capabilities, and the definition reaches
  `streamAgentTurnInProcess` with `local` already assembled, so there was no downstream place to inject
  `local.hooks` by hand either.

  Fifth instance of one family and a NEW variant. The first four were "the symbol exists and the barrel
  omits it", which the emitted-export guard now catches. This one is the opposite: the symbol is
  exported, on the compiled waist, and reachable through one authoring door — the other door simply
  does not offer it, and an export check is green on that.

  So the guard for this variant builds the SAME agent through BOTH doors and asserts they arrive at the
  same compiled waist. It catches the worst case too: an interface that declares the method while the
  factory never wires it compiles, does nothing, and fails this test.

- e7a4d65: **A declared `.claude/` now reaches commands too** (loopcode B-152).

  `loadCustomCommands` takes `compatSources`, in the SDK's own vocabulary: `['claude-code']` adds
  `<projectDir>/.claude/commands/` to what it reads.

  Three surfaces already reached that directory when a consumer declared it — hooks, skills and
  subagents, through the SDK's `compatSources`. Commands are loaded by this package instead, and were
  the one surface that never learned about it. Measured against a real TUI: the same command file was
  invocable under `.loopzero/commands/` and silent under `.claude/commands/`, with no diagnostic
  anywhere. A partial dialect is worse than none — whoever watched the other three work has no reason
  to suspect the fourth.

  **The trust gate does not move.** The foreign directory is read only when the caller declared it
  AND the project is trusted, which is the same pair `resolveCompatSources` already requires. A
  command is a prompt that runs on the operator's behalf, and this one usually arrives with the
  repository, written for another product. An untrusted project now COUNTS the foreign commands it
  refused, so the refusal is not silent either.

  **The native root wins a name collision**, and the two frontmatter vocabularies stay separate: this
  loader reads `description:` and nothing else, so the other product's `model` and `argument-hint`
  are carried in the body rather than adopted.

- fe8a0c6: **`compatSources` reaches the SDK, and says so when the installed SDK cannot hear it** (#634).

  `loopzero-sdk` stopped reading `<cwd>/.claude/` unconditionally (`loopzero-sdk#524`) and put it
  behind `local.compatSources`. This layer had no way to forward that, so an agent built here could
  not opt into the foreign dialect at all.

  The issue held the work back for a real reason: forwarding an option an older SDK does not know
  would be **silently inert** — the operator declares it, nothing reads `.claude/`, and no message
  explains why. The silence turns out to be removable from this side. `loopzero-sdk` declares
  `"./package.json"` in `exports` — verified on **4.52.1**, the oldest version a consumer can have
  today, not only on the 5.x prerelease — so the installed version is readable at runtime and a
  mismatch warns once per process. The floor stays `^4.52.1`; nobody is pinned to a prerelease.

  Declaring the dialect goes through `settingSources`, next to the roots it already gates:

  ```ts
  settingSources: {
    project: { trustedBy: posture },
    claudeCode: { trustedBy: posture },   // reads <cwd>/.claude/
  }
  ```

  **Two questions, answered by two different halves of that field**, because the SDK's own docblock
  separates them: _declaring_ the field answers "do I want another product's configuration imported?"
  (omitting is not enabling), and the `TrustPosture` inside answers "do I trust this directory's code
  to run?". The grant is `ProjectSettingsGrant` — the same type `project` takes — not because the
  questions are the same, but because a separate `'foreignDialects'` capability could not carry the
  distinction: `TrustPosture.allows` is `Record<K, boolean>` whose values all move with the trust
  level, so a second name would promise an operator a choice `resolveTrustPosture` never gives them.

  This is deliberately **stricter than the SDK**, where listing a dialect is sufficient: `.claude/`
  holds a `hooks.json` that executes shell, in a directory that usually arrived with the clone.

- 2bc5d84: `delegate()` now applies the guardrails its spec declares. It accepted them and never consulted them.

  Measured against the built artifact with a guard declaring both halves: the input reached the model
  with its injection intact and the caller received `sk-abc123`. `bridge/agent-orchestrator.ts`
  contained **zero** occurrences of `guardrail` — control on the same sweep: `loop/agent-runner.ts`
  has 9 — and called `runReflectiveLoop` bare. The operator had declared guardrails and the run was
  green.

  This is the same defect class as the streamed-redaction fix in this release, on a sibling public
  API, and it is model-reachable: `tools/delegate-tool.ts` wraps `delegate()`, so an agent can invoke
  a sub-agent whose declared guards do nothing.

  `checkInput` runs after `onDelegationStart` and `checkOutput` after `onDelegationComplete` — each
  moderating what actually crosses the boundary rather than a string a hook may then rewrite. A
  blocking input guard throws before the model is called at all, so a refused delegation costs
  nothing.

  `response` only. `toolCalls[].output` is tool output rather than model text, and `agent-runner.ts`
  excludes it from `extractText` on the same reasoning; the docblock says so, because leaving it alone
  should be a decision somebody reads rather than an omission somebody discovers.

  A spec declaring no guardrails behaves byte-identically.

  **A guardrail block now crosses the delegate tool as a refusal, not a crash.** `errorCodeOf` mapped
  only the three delegation errors, so `GuardrailViolationError` — reachable from `delegate()` for the
  first time because of this change — hit the "not a delegation outcome, a defect" arm and was
  rethrown, ending the parent's turn. The tool's own description, shipped to the model, promises
  `{ ok: false, error, message }` on a refusal.

  It crosses as `guardrail_violation` with a FIXED message: `the delegated task was refused by a
policy guard`. The message travels only for codes on an explicit ALLOWLIST — a budget or a timeout
  is a fact about the work, and the number in it is what the model acts on. A code nobody lists
  withholds, so forgetting is safe in the direction that matters. A guardrail message is not — it reads
  `Guardrail "pii-detector" blocked output: ssn found`, naming the guard and its exact trigger, and a
  model given that learns which words to avoid rather than that it should stop. The operator keeps the
  full typed error, which carries `guardName`, `phase` and `reason`.

- dcb461f: A declared `canUseTool` gate reaches the runtime, so a tool call the earlier steps did not resolve has somebody to ask.

  Measured: `canUseTool` returned 0 files in this layer, against controls of `hooks` 31 and `session` 37. The SDK has the seam — a permission plugin invoked on an `ask` verdict — and this layer offered
  no way to reach it.

  **The default was never the problem, and saying so matters.** The SDK's engine is fail-closed: an
  unmatched call resolves to `ask`, and an _absent_ gate blocks it. A tool added after the approvals
  were written already defaulted to asking. What was missing is that the ask reached nobody, so it
  resolved to a refusal with no way to decide otherwise.

  `CanUseToolCapability` writes the gate and the adapter projects it as a permission plugin over an
  engine with **no rules** — so every call resolves to `ask` and every call reaches the gate. That is
  what "sees every tool call the earlier steps did not resolve" means when there are no earlier steps.
  A consumer who also wants rules composes them through the SDK directly; accepting both here would
  mean inventing a precedence between a rule set and a gate that nobody stated.

  The plugin is **appended**, never replacing: a consumer that already registers lifecycle plugins must
  not have them dropped by declaring a gate. And only when a gate was declared — installing an empty
  permission plugin would gate every `ask` verdict on a callback that does not exist, which the SDK
  resolves by blocking. That is strictly worse than the absence it would replace.

  **`updatedInput` is decided upstream, not by silence here.** The spec lets a gate _correct_ a call,
  and the SDK states its position: the `pre_tool_call` seam is veto-only, and arg rewrite is
  intentionally unsupported. Surfacing a gate that accepted an `updatedInput` this runtime would
  discard is the fabricated mechanism this backlog keeps finding; the narrower contract is carried as
  it is.

- 019f828: Output guards now moderate `thinking` events, not only `text_delta`.

  `AgentRunner` handed `moderateOutputStream` an extractor matching `text_delta` and nothing else,
  while `thinking` is a public `AgentStreamEvent` that reaches the client like any other. Measured: a
  guard declared over the agent's output delivered `thinking "the key is sk-abc123"` verbatim.

  **This closes one channel and does not close all of them.** `DoneEvent.result` carries the model's
  whole answer and is still unmoderated — measured on the same turn, `text_delta` came out
  `"here: [R]"` while `done.result` came out `"here: sk-abc123"`. `task_progress.text` is a fourth and
  reaches the web wire. A third pass does not extend to them: there is one `done` per round, so a pass
  keyed on it would collapse every round's into one, and they need a different mechanism. Tracked
  separately; stated here because a security note that overstates its coverage is worse than one that
  does not exist.

  The third channel of a shape fixed twice already in this release — a streamed redaction that was
  computed and discarded, and `delegate()` consulting no guards at all.

  **Two passes, not one wider extractor.** Widening `extractText` to match both kinds is the obvious
  move and the wrong one: two kinds under one extractor COLLAPSE into a single event, so the reasoning
  would be promoted into a visible one — the moderation creating the disclosure it exists to close.
  Composing two passes is what `moderateOutputStream`'s own docblock prescribes, and each pass seeing
  one kind is what keeps them apart.

  The visible pass owns the aggregate: `DelegationResult.response` accumulates from `text_delta`
  upstream, so the reasoning pass passes the result through rather than replacing it.

  A blocking guard on either channel still throws before any event is emitted. An agent with no output
  guard is byte-identical.

- 6ca2f50: Names the settings precedence stack: `SettingsLayer`, `SETTINGS_LAYERS`, `layerPrecedence` and
  `settingsLayerChain` in `loopzero-agents/config`.

  The SDK ships the mechanism — `foldLayers` folds `{ layer, precedence?, values }` and
  `verifyLayerOrdering` refuses a self-contradicting chain — and deliberately not the vocabulary:
  `DeclaredLayer.layer` is a free-form string and `precedence` is optional. That is the right shape
  for a library, and it left one thing undecided that two consumers must agree on: which layers exist
  and in what order. Each could invent their own names and numbers, fold in opposite orders, and both
  pass `verifyLayerOrdering`, because a chain is only ever checked against itself.

  The order is the format's, measured against <https://code.claude.com/docs/en/settings>: managed
  settings, command line, project local, shared project, user. `code` — what `defineAgent()` was
  passed — sits below all five, because every file above it is editable by a human who did not write
  the code and is answerable for what the agent does on their machine. That single line is the whole
  operator tier, and it reconciles the three levels B-026 named for four policy keys with the full
  stack instead of leaving them beside it.

  A layer added to the union without a declared position now fails to COMPILE, the same gate this
  package puts on the compiled-options waist.

- a7f4d3d: `deleteSession` stops reporting a registry removal it cannot confirm

  `registryRemoved` was computed as `outcome !== false`, so a remover that resolved saying **nothing**
  was reported as a removal. That is the shape `Agent.delete` has — `Promise<void>` — and below
  `loopzero-sdk@5.3.1` it is what a no-op returns: measured in `4.52.1`, `removeRegisteredAgent`
  mutates an in-memory map and schedules a save only when the entry was in it, while `delete` — unlike
  `list` — never hydrates from disk. In any freshly started process the entry is not in memory, so the
  call resolves having left `registry.json` untouched and throws nothing.

  Breaking, inside the unreleased 13.0.0 line:

  - `DeleteSessionResult.registryRemoved: boolean` is replaced by
    `registryOutcome: 'removed' | 'nothing-to-remove' | 'unconfirmed' | 'failed' | 'not-attempted'`.
    Renamed rather than retyped: `if (result.registryRemoved)` would have kept compiling while
    silently changing which branch it took.
  - `SessionInUseError.registryRemoved` becomes `registryOutcome`, and the refusal no longer advertises
    "the registry entry was already removed" for a half it cannot confirm — it tells the caller to
    verify instead.

  `not-attempted` and `unconfirmed` are distinct on purpose: "nobody asked" and "we asked and got
  silence" lead a caller to opposite actions, and the old boolean said `false` to both.

  The declared SDK range is unchanged. `5.3.1` fixes the behaviour and not the signature — `delete`
  still returns `Promise<void>` — so `unconfirmed` remains the honest answer on every admitted version,
  and raising the floor is a separate decision that would make the removal happen without making it
  reportable.

  Closes getloopscale/loopzero#675.

- 0ed0d96: Telemetry is reachable from the authoring surface: `defineAgent({ telemetry })`,
  `AgentBuilder.create().telemetry(...)`, and `TelemetryCapability` all forward the SDK's
  `TelemetrySettings` to `Agent.create({ telemetry })`, so a run emits OpenTelemetry spans for
  `agent.send`, `llm.call`, `tool.call` and `memory.search`.

  The SDK has emitted these spans since 4.52.1 — with an exporter selector, a service name, and
  auto-detection of Langfuse / Sentry / PostHog. This layer never passed the field through, so an
  operator could not turn any of it on and had no way to see a run as a trace alongside the rest of
  their system. Measured before the change: four occurrences of the word "telemetry" in the package
  source, all four in prose, zero assignments.

  `@opentelemetry/api` is an OPTIONAL peer of the SDK. Without it, telemetry is a silent no-op even
  with `enabled: true` — which is the usual explanation for a run that reports no spans, rather than a
  misconfigured collector. Content (prompts, responses, tool args) is omitted unless you set
  `includeContent: true`.

- 462bb62: The pre-spawn hook approval gate crosses the layer, or refuses to pretend it did

  `loopzero-sdk@5.4.0` added `local.hooks.approve` — a consumer's decision point before the runtime
  spawns a hook. This layer never forwarded it, so a hook declared in a config root, including a
  foreign dialect imported through `compatSources`, ran shell without passing the consumer's approval.

  Measured in a consumer against 5.4.0, with a control arm proving the zero was not an empty turn:

  ```
  control_nothing             fires=0  tool_ran=yes
  claude_project_unapproved   fires=1  tool_ran=yes
  ```

  `defineAgent({ hookApproval })` and the new `HookApprovalCapability` now carry it to
  `Agent.create({ local: { hooks } })`. Named `hookApproval` rather than `hooks` because
  `defineAgent({ hooks })` is already the LIFECYCLE seam, and two security-relevant things under one
  name is how a consumer configures the wrong one.

  **Declaring it against an SDK older than 5.4.0 is REFUSED, not forwarded.** The option is 5.4.0-only
  while this package's floor is `^4.52.1`, so a pass-through would compile and do nothing on most
  admitted versions — a gate that silently does not gate, which is worse than offering none, because
  whoever configured it stops looking. An unreadable SDK version is refused for the same reason:
  "cannot tell" and "is gated" must not collapse.

  The floor is unchanged, so no consumer is pinned to a newer SDK for a feature they did not ask for.

  Closes getloopscale/loopzero#686 (the `hooks` half; `resolveCompatSources` widening is tracked there).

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

- 0731584: `resolveCompatSources` now returns `readonly GatedCompatSource[]`, and
  `CompiledAgentOptions.compatSources` takes that type — so a compat source no `TrustPosture`
  authorised no longer fits the field.

  **BREAKING for hand-built compiled options**, exactly as its sibling was. Build compat sources
  through `resolveCompatSources`.

  The twin of the `settingSources` brand, and it exists because that fix closed one of the two fields
  one `SettingSourcesSelection` feeds and left the other bare. Measured, with the `settingSources`
  route as the control: the control errored, and `setOnce(draft, 'compatSources', ['claude-code'],
'cap')` compiled cast-free — while `agent-compiler.ts` told the reader that field "can only hold a
  source some posture granted".

  It carries more authority than its twin, not less. `applyLocalSources` forwards it to
  `Agent.create({ local: { compatSources } })`, which reads `<cwd>/.claude/` — `hooks.json` included,
  and that executes shell.

  **Signature narrowing**: `moderateOutputStream`'s `rebuildText` is now
  `(text: string, replaced: E) => E`. It was typed `E | undefined` for a case that cannot happen — a
  stream where no event carried text returns from the absence check before the guards run, so
  `rebuildText` is never reached. The branch handling that case was dead code, and three shipping
  artifacts described it as live.

  **Fixed**: `isPort` discriminated on the presence of `run`, so an object carrying both `compiled`
  and a `run` — reachable through a spread, which is how targets are built in practice — took the port
  branch and skipped `delegate()` entirely: no declared guardrails, no inherited parent veto, no
  budget clamp. A tie now goes to the spec, because the spec branch is the guarded one.

### Patch Changes

- 1202e86: A backslash escapes a `$N` placeholder: `\$1` now renders as the literal `$1` with the backslash
  dropped, instead of being substituted with the first argument.

  Measured before the fix: `price \$1.00 here` with argument `alpha` produced `price \alpha.00 here`.
  A template describing a price produced a template describing an argument, and the backslash the
  author typed to prevent that survived into the output as stray punctuation.

  **Two neighbouring behaviours are deliberately unchanged**, because a parity survey flagged all three
  together and only one of them is a defect:

  - `$1` is the FIRST argument here. That convention is stated in the module docblock, fixed by its
    existing tests, and depended on by its own `` !`git diff $1` `` example. Changing it would silently
    rebind every argument of every command already written — a compatibility decision, not a fix.
  - An unmatched `$3` expands to empty rather than to the literal, which the call site documents:
    "Empty, never the literal. A leaked `$3` reads to the model as text the user wrote."

  The escape was the one of the three with no decision behind it.

- bb0f451: A guardrail refusal thrown inside a round is no longer renamed into a delegation failure.

  `runReflectiveLoop` wrapped any error that was not already a delegation error into
  `DelegationError`, whose message reads `Delegation to agent "X" failed: ${cause.message}`. That code
  is on the delegate tool's message allowlist — a delegation failure's text is a fact about the work —
  so the wrapper carried the guard's own words to the model: `Guardrail "pii-detector" blocked output:
ssn found`, naming the guard and its exact trigger.

  Measured through `createDelegateTool` with a consumer-supplied `streamFactory` that throws
  mid-round. `streamFactory` is a public option, so this was reachable rather than hypothetical.

  `GuardrailViolationError` now passes through as itself, alongside the two delegation errors that
  already did, so the tool classifies it `guardrail_violation` and withholds the message.

  Fixed by classification rather than by suppressing text downstream: a guard refusal is not a
  delegation failure, and a layer that renames an error cannot be expected to maintain a list of what
  the new name must hide.

- 9725bf1: A malformed guardrail result no longer hands the model the name of the guard that failed, and a third guardrail error class is covered by construction.

  B-015 made `GuardrailViolationError` pass through `run-reflective-loop.ts` unwrapped, because
  `DelegationError` interpolates its cause and `delegation_failed` is on the delegate tool's message
  allowlist. Its sibling in the same file was not added. `MalformedGuardrailResultError` takes the same
  wrapping, and its message also names the guard: `Guardrail "X" returned action 'redact' for output
with no replacement text.`

  Smaller payload than a violation — the guard's name and phase, not its trigger text — and the same
  leak through the same allowlist. It additionally **mislabelled a guard defect as a delegation
  failure**, which is a fact about the work the model would act on.

  **The passthrough is now structural.** `GuardrailError` is the abstract base every guardrail error
  shares, and `run-reflective-loop.ts` and `errorCodeOf` both key on it — so a new class is covered by
  its own declaration rather than by someone remembering to extend a list of two. A list of two is how
  this defect existed.

  A base alone is not airtight: a class can still extend `LoopZeroAgentError` directly. The test walks
  the guardrails barrel and fails on any exported error class that skipped the base. The two together
  are the construction; either alone is a convention.

  A malformed result crosses as `guardrail_error`, not `guardrail_violation`: a guard that is written
  wrong did not refuse anything, and telling the model it was refused would be wrong in the other
  direction. Neither code is on the message allowlist, so both withhold. `CostBudgetExceededError` now
  descends from the same base and crosses as a refusal instead of being rethrown as a defect.

- dcb461f: A hook's `matcher: "*"` now fires on every tool, as the format defines it.

  `new RegExp("*")` throws — "nothing to repeat" — and the catch in `matches()` reads a throw as
  no-match. So the spelling an author is most likely to write for "always" was the one spelling that
  meant "never", while the two synonyms worked.

  Measured end to end before the fix, a vetoing `pre_tool_call` against tool `Bash`:

  ```
  matcher "*"           -> allowed through   <- documented match-all, guard never ran
  matcher ""            -> VETOED
  matcher "Bash"        -> VETOED
  matcher omitted       -> VETOED
  matcher "Edit, Write" -> allowed through   <- documented exact-list form, matched nothing
  ```

  The comma-separated list is the second half: as a regex it required the space to be part of a tool
  name, so it matched nothing at all. It is now read as the list it is.

  Both shapes are recognised **before** the regex engine sees them, because neither is valid regex and
  one of them throws.

  **Unchanged and deliberate:** a matcher that cannot compile still does not match. A broken matcher
  must not take down the turn — that trade is the reason the `catch` exists, and this fix does not
  touch it.

- 9725bf1: An agent served over HTTP or the terminal now applies its declared guardrails. It applied none of them.

  `streamAgentUIMessages` called `createSdkAgentStream` directly on both of its branches. Guardrails
  were applied in exactly two other places — `AgentRunner.stream()` and `withGuardrails`, the latter
  reached only from `toAgentFactory` — and neither is on this path. Measured:
  `grep -c guardrail agent-endpoint.ts` → 0, against 23 files in `packages/agents/src`.

  Its reachable callers are the HTTP mount, the terminal runner and the streamer builder: every surface
  a deployed agent is actually reached through. So a `defineAgent({ guardrails: [...] })` served to a
  browser ran no input guard, applied no `redact`, and a `block` never threw.

  This is the same shape as three defects already closed in this release, one layer up. B-014 and B-018
  measured _channels_ inside a stream that was already being moderated; this is the surface where the
  moderation never started.

  **The composition is copied from `AgentRunner.stream()`, not reinvented** — two passes over the two
  text-carrying kinds, visible inner and reasoning outer. NOT one wider extractor: two kinds under one
  `extractText` collapse into a single event, so the model's private reasoning would be promoted into
  the visible answer, and the moderation would create the disclosure it exists to close. That mutation
  survived the first version of the test, which asserted over the flattened stream where every word is
  still present; the assertions are per channel now.

  Moderation runs on the wire chunks rather than upstream events, because the translator sits between
  them — moderating upstream and letting the translator re-derive text would moderate one channel and
  deliver another. `done.result` and `task_progress.text` remain uncovered here, exactly as in
  `AgentRunner`: there is one `done` per round, so a pass keyed on it would collapse every round's into
  one. They need a different mechanism and are tracked separately.

  An agent that declared no guardrail takes an untouched pass-through — wrapping unconditionally would
  buffer every served stream to enforce an empty list.

- ac29eff: A permission-gate veto now emits a debug line.

  `grantGate` refused and emitted nothing — no log, no counter, no debug line. An operator could
  observe the refusal only through the tool result the model received, and the two causes the veto
  message distinguishes ("no standing grant matches" versus "the permission store could not be read,
  so no grant applies") are indistinguishable from there.

  That is pillar 3 of the wiring triad missing on a refusal seam. `bridge/approval-posture.ts`, the
  sibling gate, already logged through this exact seam.

  The QUERY is logged — tool, scope, and which of the two causes fired — and the grant is not: a query
  names what an operator needs to diagnose, while the store's contents are the thing being protected.
  A classifier that threw logs as its own event rather than as an ordinary veto, so a consumer-code
  defect is not read as a denied tool.

- 1202e86: An inline `` !`command` `` is now recognised only at a boundary: the start of a line, or after
  whitespace. When `!` follows another character the placeholder stays literal and the command does
  not run, which is what the contract specifies.

  `REFERENCE_REGEX` applied its leading-boundary guard `(?<!\S)` to the `@file` branch only, so the
  shell branch matched anywhere. Measured before the fix: `` inline !`echo hi` and KEY=!`echo boom` ``
  produced `inline <ran:echo hi> and KEY=<ran:echo boom>` — both ran.

  This was the one place this module did **more** than its contract allows. Every other divergence
  found in the same survey is something that fails to happen; this was something that happened, from a
  markdown file loaded out of a working directory.

  The test keeps three positive cases beside the negative one — a change that stopped recognising
  inline commands altogether would satisfy the negative and destroy the feature.

- 1202e86: `${VAR}` in a `.mcp.json` `env` or `headers` block now resolves against the host environment.

  `.mcp.json` is committed to the repository, so a named reference is the specification's only way to
  keep a credential out of it. Nothing expanded the placeholder, and the shape check accepts it as a
  perfectly valid string — so the entry validated, the server started, and it authenticated with the
  literal text `${API_KEY}`. The failure surfaced as a remote auth error with no path back to the
  config line.

  An unset reference is **reported and left as written**. Substituting empty would start the server
  with a blank credential and fail somewhere further away; dropping the key would look like the author
  never wrote it.

  The environment is injected (`loadMcpJson(cwd, { env })`, defaulting to `process.env`), matching how
  the rest of the package reads env — so a test proves the expansion without mutating the process it
  runs in.

  **This does not loosen the posture this loader already takes.** `buildEntry` refuses `envPolicy`
  deliberately: "A file committed to the repository is no place to loosen a process-level defence."
  That refusal is about a committed file handing a server the _whole_ environment. A named reference
  resolves _one_ variable the host already chose to set — and refusing to expand it protects nothing,
  since it pushes the author to paste the literal secret into the file instead.

- 1202e86: The two permission vocabularies meet, and the mirrored `permissionMode` field says what it mirrors.

  Measured: `permissionMode` appeared in exactly one file, as a mirrored field nothing branches on;
  `dontAsk`, `autoMode`, `useAutoModeDuringPlan` and `classifyAllShell` all returned 0 files. This
  layer offers `suggest | auto-edit | full-auto` — the values a real consumer put in front of users —
  while the runtime resolves `default | plan | acceptEdits | bypass`. A reader of either had no way to
  the other.

  `approvalModeToPermissionMode` translates them. `suggest` maps to `default`, **not** to something
  that asks unconditionally: `default` means the rules decide and an unmatched call asks, so mapping it
  otherwise would discard every allow rule the operator shipped. `full-auto` maps to `bypass`, which
  allows everything **except an explicit deny** — mapping the most permissive local mode onto something
  that also cleared denies would turn a UI convenience into a policy override.

  The signature takes `ApprovalMode`, so a fourth local mode is a compile error rather than a silent
  fallthrough to a posture nobody chose.

  **`plan` has no local counterpart, deliberately.** It is an explore-only posture an _operator_
  imposes, not something this surface offers, and inventing a fourth local name would put a decision
  that belongs to the operator into the user's mode picker. The absence is named rather than filled.

  `PermissionGate`'s mirrored field is now the SDK's own `PermissionMode` instead of a bare `string`. A
  mirror that accepts any word mirrors nothing in particular — `"readonly"`, what somebody writes when
  they mean `plan`, would have sat there looking applied. Restating the union by hand was the first
  attempt and the package's own type test refused it: the shape must fit `PreToolCallContext`
  structurally, and a copy that drifts by one member stops fitting. Importing the source makes it a
  mirror by construction.

  Unchanged, and still the documented decision: the gate ignores the mode. `bypass` does not disable
  it, because a standing grant is the operator's and not the run's.

- 9725bf1: A text event whose `content` is not a string is refused instead of delivered unexamined.

  Both extractors tested `typeof e.content === 'string'` and returned `undefined` otherwise.
  `moderateOutputStream` reads `undefined` as "this event carries no text", so the payload was never
  accumulated, never shown to a guard, and yielded **verbatim**.

  The failure direction is DELIVER, not block: a guard declared to stop that payload silently never saw
  it, and the run reported green. Reachable in practice — `StreamEvent` is
  `{ type: string; [key: string]: unknown }`, `event-translator.ts` casts an unvalidated provider
  content block to `{ text?: string }`, and a consumer-supplied `streamFactory` is a public option.

  **Two different questions had been collapsed into one answer.** "Not this event kind" and "this kind,
  content unreadable" both returned `undefined`, and they need opposite handling. The new
  `textPayloadExtractor` keeps `undefined` for the first and throws `UnreadableTextPayloadError` for
  the second.

  **Refused, not coerced.** Coercing would moderate `"[object Object]"` — a guard consulted about a
  string the model never produced, returning a verdict about nothing, while the real payload rides
  along underneath. That is the redaction-computed-and-discarded shape with an extra step.

  One implementation, used by both seams. The defect existed as two hand-written copies of the same
  predicate in `AgentRunner.stream()` and the served endpoint; fixing one and leaving the other is the
  half-fix this release keeps finding.

  Only runs that declared an output guard can meet the error: `moderateOutputStream` is a transparent
  pass-through when no guard defines `checkOutput`, so the extractor is never consulted otherwise.

- 2bc27d3: `inheritHooks` no longer lets a member's `transform_tool_result` or `pre_user_send` handler replace
  its parent's — both now chain parent-first, matching the six events that already composed.

  `inheritHooks` documents its security property as "the parent's refusal is evaluated first, and a
  member can only ever ADD a reason to refuse". For these two events the plain object spread did the
  opposite: a member declaring either handler silently discarded the parent's. The reachable surface is the EXPORTED `inheritHooks`, called with two handler maps.
  `delegate()` passes `undefined` for the member (`agent-orchestrator.ts:175`), so that path composed
  nothing and was never affected — a distinction the first version of this note got wrong.

  `pre_user_send` composes additively — both contributions reach the model, parent first — because
  `PreUserSendResult` carries only `recalledContext` and the seam exposes no prompt mutation.

- dcb461f: Thirteen types named in exported signatures now cross a barrel, and the guard that finds them derives the requirement instead of listing it.

  `bridge/index.ts` enumerates this shape four times by issue number — #663, #668, #675, #686 — and
  B-004 was the fifth. Each was found by _installing_ the published package, because the source is
  correct every time: the type is exported from its own module and only the barrel omits it.

  The guard that followed reads the emitted barrel, which was the right move, and it is a **hand-written
  list** — so it catches the entries somebody remembered to add. B-004 was added to it _after_ a review
  found the miss, which is precisely what the list existed to prevent.

  **This one derives it.** It parses every built `.d.ts`, collects the names each chunk imports and uses
  in an exported signature, and flags any that no public barrel re-exports. Measured on the built
  output: thirteen, including `BudgetTracker`, `InlineSkill`, `PluginsSettings`, `SkillsOptions`,
  `ContextWindowOptions`, `Plugin`, `ProviderRoutingSettings`, `RetryOptions`,
  `DiscoverSubagentsOptions`, and four reached through subpath entries.

  Two things the first version of the guard got wrong are worth recording, because both produced a
  green over nothing:

  - **A rollup does not put `export` on its declarations.** It emits them bare and lists every public
    name in one `export { … }` clause at the end. A single forward pass keyed on the `export` modifier
    visited zero exported declarations and reported no problem — while `index.d.ts` imported
    `PluginsSettings` on line 1, used it in a signature on line 359, and did not carry it in the clause
    on line 1445. It takes two passes.
  - **Reachable means every barrel a consumer can import from**, not just the root. A type exported from
    `auth.d.ts` is nameable through `loopzero-agents/auth`; the hashed internal chunks are not
    importable at all, so what they export is not reachable and what they import is still a finding.

  The guard caught one of the changes made in this same release — `PermissionMode`, added to
  `PermissionGate` hours earlier — which is the difference between a list and a derivation.

- eaac7b0: The "will NOT fire" warning for a declared-but-unwired hook event now names where the capability
  already lives, instead of ending "the handler does not exist yet".

  Two of the three unwired events are served today by purpose-built seams — `Guardrail.checkOutput`
  for `transform_llm_output`, and `createToolHooksPlugin({ processInput })` for `pre_user_send` — so
  the old message told consumers to wait for work that will not come. The third, `on_session_end`, is
  named as genuinely uncovered, with the reason: its handler returns `void` and cannot refuse an
  ending, so wiring it would produce a hook that runs and cannot decide.

  Nothing is wired. `HOOK_EVENTS`, `WIRED_EVENTS` and `OBSERVATIONAL_EVENTS` keep the same members.

- 1202e86: `$ARGUMENTS` works, and the substitutions this module does and does not perform are written down.

  The template understood `$1`, `$2`, … and nothing else. A command that wanted everything the user
  typed had to guess how many positions to concatenate, and stopped being correct at the first
  invocation that passed one more. Measured: `$ARGUMENTS` returned 0 hits against a control of 31.

  It expands to the **raw** string, not the split tokens rejoined. Splitting strips the quotes that
  decided the grouping — `"two words" solo` is two arguments and five words — so rejoining would hand
  the model `two words solo` and lose the only mark saying which three belonged together. A placeholder
  whose whole job is "what the user typed" must not quietly retype it. The backslash escape works the
  same way `$N`'s does.

  **`templateHints` no longer asks for escaped placeholders.** `\$1` is prose about a placeholder, not
  a request for one, and listing it asked the user to supply an argument the template would never
  substitute. It also broke the sort outright: the match carries the backslash, so `slice(1)` produced
  `"$1"`, `Number` produced `NaN`, and a comparator returning `NaN` leaves the order unspecified.
  `$ARGUMENTS` sorts first — reading it after `$3` suggests it is a fourth position.

  A table above the regex now states the supported set where an author will meet it, including two
  deliberate absences: `${CLAUDE_SKILL_DIR}` belongs to a skill body rather than a command template
  (and is substituted by `loopzero-sdk`'s `skill_read`, the only place that knows which directory the
  skill came from), and `${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PLUGIN_DATA}` are **out of scope rather
  than pending** — the plugin format is not implemented on either side, so substituting a root for a
  plugin that cannot be loaded would have to invent the layout it points into.

- ec899f4: An observational hook handler is now assigned to its own key rather than chosen by comparison.

  The dispatch loop used a two-branch conditional over a list of two event names, so a third
  observational event would have landed on `post_assistant_reply` — silently, with no test objecting.
  No behaviour changes for the events wired today; the fix removes the trap for the next one added.

- dcb461f: `@Checkpoint` says, at the name, that it is run-state checkpointing and not file undo.

  Two different things share the word and only one of them exists here. What this package has is
  run-state checkpointing — enough to resume a conversation. What it does not have is file
  checkpointing: snapshot and restore of the files an agent edited, the thing an interactive coding
  agent needs to offer an undo.

  Measured: `rewindFiles`, `rewind_files`, `restoreFile` and `backup` returned 0 files here, 0 in the
  SDK `.d.ts` and 0 in `loopzero-sdk-tools`, while `checkpoint` returned six — all of them run state.

  **The harm is not the missing feature, it is the collision.** Any parity checklist that greps for
  `checkpoint` is satisfied by the wrong one and reports a capability that does not exist. A consumer
  reads the checklist, believes undo is available, and finds out when a user asks for it.

  The absence is stated **at the colliding name**, which is the only place a grep will reach, and a
  test pins both the statement and the reason it matters — a docblock nothing checks is a docblock that
  gets tidied away. It fails if a file-restore surface ever appears under the run-state name without
  the statement being updated with it.

  Not implemented here, and the reason is stated rather than implied: there is no pre-write seam on the
  edit tools to hang snapshot and restore on, which makes it a feature with its own design questions
  rather than a wiring job. Half-building it under a name that already means something else would make
  the collision worse.

- e4f2e78: Documents that `sandbox` here is not the Claude Code CLI's `sandbox.*` settings block, at the door a
  reader of the local vocabulary meets (`loopzero-agents/sandbox`) and in a new measured surface note,
  `docs/surfaces/sandbox-vocabulary.md`.

  They share an enforcement mechanism — bubblewrap and seccomp on Linux — and differ in what they
  expose above it. This package offers an execution BACKEND (`SandboxBackend`, `LocalSandbox` /
  `LinuxSandbox`) whose policy is three modes and four `SandboxConfig` fields. The CLI's is a SETTINGS
  POLICY of 38 keys spanning per-path filesystem rules, a network allowlist with proxies and TLS
  termination, and per-variable credential masking.

  The gap that matters is network: this package has no network policy at any level, so a checklist
  that greps for `sandbox`, finds this module and stops reports a domain allowlist that does not
  exist. Every one of the 38 keys is enumerated with a verdict — absent, coarser, or not applicable to
  a library — rather than dismissed in aggregate.

  Two corrections fell out of doing it. The count is 38, not the 39 previously recorded: two
  independent fetches of the reference returned the same 38 keys while the summarising step attached a
  different total to each. And `sandbox.failIfUnavailable` has no equivalent here — `createSandboxBackend`
  degrades to an unconfined `LocalSandbox` after one warning when bubblewrap is missing, and an
  operator who believes they are sandboxed cannot make that a hard failure.

- 1202e86: A `.mcp.json` written against the current MCP spec is accepted.

  The specification renamed the HTTP transport to "Streamable HTTP". `validateRemote` accepted
  `"http"` and `"sse"` and refused anything else, so a server declared with the spec own current
  name was dropped — with a message about a field the author had written correctly.

  It is an ALIAS, normalised at the boundary, not a third transport. They are one transport under two
  names, and forwarding the synonym downstream would ask every consumer of the parsed config to learn
  it too; the SDK own `McpServerConfig` does not carry it. The parser accepts what the author wrote
  and hands on what the runtime speaks.

  An invented transport is still refused. Accepting the alias must not turn the check into a
  pass-through, and a silent acceptance would be worse than the refusal this started as.

- dcb461f: Sub-agents declared through the authoring chain now spawn, and the per-run door is nameable.

  Three halves that did not connect: `SubAgentsCapability` wrote `draft.agents`,
  `CompiledAgentOptions.agents` held it, and `assembleM8CreateOptions` had no `agents` field to
  project it into. Declaring a sub-agent compiled cleanly and spawned nothing.

  `agent-compiler.ts` recorded the gap as ADR D3 — "a resolver here is carried, not invoked" — and a
  test pinned the boundary with an instruction attached: if someone wires the projection, go red and
  record that the deferral ended. **That deferral has ended.** What could not be defended was the shape
  a consumer meets: `SubAgentsCapability`, `SubagentDefinition`, `discoverSubagents`,
  `loadSubagentDefinition` and `listSubagentNames` all cross the public barrel, so the authoring chain
  reads as complete. This package already names that failure four times by issue number (#663, #668,
  #675, #686): the type crosses, the capability does not.

  **Why projecting rather than un-exporting.** The shapes already agreed everywhere except in the one
  type nothing consumed. `RuntimeOverrides.agents` — the per-run door that always worked — is
  `Record<string, AgentDefinition>`, the SDK's own shape, and that same shape already crossed the
  barrel as `SubagentDefinition`. The odd one out was `CompiledSubAgent` (`{ model?, systemPrompt? }`),
  referenced in exactly two places, both of them its own declaration and the field that held it. It
  could not have been projected as it stood: `AgentDefinition` requires `description` and `prompt`, and
  a sub-agent with no description is one the parent model has no basis to delegate to.
  `CompiledSubAgent` is now an alias of the SDK type, so `model` is `ModelSelection | "inherit"` rather
  than a bare string.

  **`RuntimeOverrides` is exported, type-only.** It was declared by the adapter and exported by zero
  barrels, so a consumer could pass the value and could not name the type — no helper, no wrapper, no
  typed variable to hold one.

  Per-run overrides still win over the compiled set: `sdk-adapter.ts` spreads `...m8, ...extra`, and a
  per-run value that lost to a compile-time one would be the opposite of what "override" promises. The
  key is written only when something was declared — an unconditional `agents: {}` would hand
  `Agent.create` a claim ("this agent has children") that no author made.

- dcb461f: `@ContextWindow` now documents that declaring it is also the on-switch for instruction discovery.

  The SDK constructs its `FileContextManager` only under `if (options.context !== undefined)`, and
  `ContextWindowCapability` is the only place this layer sets that field. The consequence was
  undocumented and load-bearing:

  - declare `@ContextWindow(...)` → `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.cursor/rules` and
    `.loopzero/rules` are discovered;
  - omit it → every one of those files is inert, with no warning.

  The option's entire surface is one key whose doc comment reads "Maximum tokens before compaction
  triggers", and the module docblock above it is about compaction and strategy knobs. A consumer
  debugging "why is my CLAUDE.md ignored" had no path from that symptom back to a decorator named after
  a token budget.

  **No behaviour changes.** The coupling is stated where the author decides whether to declare the
  decorator, and pinned by a test that goes red if discovery ever gains a switch of its own — at which
  point the documentation should be deleted rather than left quietly false.

  `ContextSettings.maxBytesPerFile` and `maxBytesTotal` are now reachable from this surface too.
  They were not, and the gap bit hardest exactly here: the option that enables `CLAUDE.md` discovery
  is the same option that decides at which size a `CLAUDE.md` is truncated (40 000 characters by
  default, head/tail with a marker) or dropped (120 000 aggregate, lower-priority sources first). A
  60 000-character instruction file was silently cut, and the only knob on offer was named after
  tokens. Keys are written only when declared, so an agent that never asks about bytes keeps the SDK's
  own defaults.

- a2b0a59: The hook gate's vocabulary crosses with the capability that takes it

  `13.0.0-next.6` exported `HookApprovalCapability` and withheld `HookApprovalGate`,
  `HookApprovalRequest` and `HookGateUnsupportedError`. A consumer could build the gate, and could
  neither type the object it takes nor catch its refusal by class — which matters more here than
  usual, because refusing loudly is the whole design.

  Fourth instance of the same shape (#663 `AgentModule`, #668 `transcriptOf`, #675 `RegistryOutcome`),
  and the first three were each found by installing the published package. The source is correct every
  time: the type IS exported from its own module, and only the barrel omits it.

  A guard now reads the EMITTED `dist/index.d.ts` export list rather than the source, and it was
  proved able to fail by removing one export and watching it name that one.

- 9915c19: `RegistryOutcome` is exported alongside the field that uses it

  `registryOutcome` shipped in `13.0.0-next.4` and its type did not, so a consumer could read the
  value and not name it — `function handle(o: RegistryOutcome)` did not compile. A union whose members
  cannot be named is read as `string`, which loses every distinction it exists to make.

  Third instance of the same omission (`AgentModule` in #663, `transcriptOf` in #668), and the third
  found by installing the published package into an empty project rather than by reading the source.

- 5451233: Say, where a consumer can read it, why `CompatSurface` has five names and the SDK's has four

  `CompatSurface` gained `'commands'` in #704 because this package reads
  `<projectDir>/.claude/commands/*.md` itself. The SDK's own union still has four. A caller who
  builds SDK `local` options directly therefore cannot pass a value of this type, and `TS2345` names
  the mismatch without naming the reason.

  The explanation existed only in `//` comments, which do not survive into the emitted `.d.ts` — so
  it was invisible to exactly the audience that hits the error. It now lives in the JSDoc block that
  does ship, together with the guidance to derive the SDK's four from this five rather than writing a
  second list by hand: a hand-copied list goes stale the day a surface is added, which is the
  divergence #704 existed to remove.

  Documentation only; no behaviour changes. Reported by a consumer who hit the compiler error while
  converging four call sites onto one declaration, and who supplied the sentence that was missing.

- Updated dependencies [cfe7f4c]
  - loopzero-presenter@0.9.0

## 13.0.0-next.13

### Minor Changes

- 6b07960: New `grantGate(store, classify)` in `loopzero-agents/auth` — the supported way to put a
  `PermissionStore` in force.

  The store shipped with a careful grant key, a "deny by default, always" docblock and no reader.
  Measured: `isGranted` had zero callers outside its own unit test, and `PermissionStore` appeared in
  zero files across six sibling repositories. An operator reading `.loopzero/tool-permissions.json` to
  learn what an agent may run was reading a control that was not in force — a grant and its revocation
  produced identical behaviour.

  `grantGate` adapts the store to `pre_tool_call`, which is documented as the only hook with veto
  power and runs before the tool by construction, so a refusal is a refusal before the side effect. No
  new gate and no framework wiring: nothing is enforced unless a consumer attaches the handler, and an
  agent that does not is unaffected.

  `classify` returns `{ governed: true, query }` **or** `{ governed: false }` — a tagged union whose
  BOTH arms carry the discriminant. A bare `undefined` would say "this tool needs no permission" and
  "I forgot this tool" in the same word, and on a security gate the second must not silently pass.

  The discriminant is on both arms because the first shape — discriminated by whether a `governed` KEY
  was present — **failed open**: a consumer writing a policy record `{ governed: true, scope }` and
  spreading it into the query got the tool waved through, and so did `governed: undefined`. TypeScript
  does not stop that; excess properties pass freely through a variable or a spread. Fail-closed is now
  measured across `true` / `undefined` / `false` / `null`, and only `false` passes.

  Named `grantGate`, not `permissionGate`, because `loopzero-sdk` already exports `PermissionGate`,
  `PermissionGateContext`, `PermissionGateDecision`, `PermissionEngine` and `PermissionPlugin`. The
  rename also says something true: this gates on a standing grant the operator made, and the SDK's
  permission engine is a separate system — neither satisfies the other.

  A classifier that throws DENIES, naming the throw, rather than ending the turn. A corrupt store
  denies with a message that says so — "the permission store could not be read, so no grant applies" —
  distinct from "no standing grant matches", so an operator can tell the two apart.

  The read error's own text is deliberately NOT in that message: the veto travels to the model, and
  `lastReadError.message` carries the absolute store path and its file mode. It stays on
  `store.lastReadError` for the operator, which is where the actionable remedy (`chmod 600 …`) lives.
  The scope IS still interpolated, so this narrows the exposure rather than eliminating it.

  **Composing with a `pre_tool_call` you already have**: the field is singular, so assigning the gate
  over an existing handler loses one of the two silently. Compose explicitly —
  `async (ctx) => (await gate(ctx)) ?? (await mine(ctx))`; first veto wins.

  `PermissionStore`'s docblock now states that the class enforces nothing on its own, and records the
  precedence among the surfaces IN THIS PACKAGE that can refuse a tool — saying plainly that the list
  is not exhaustive, because `loopzero-sdk` has its own permission system that neither knows about
  these nor is known by them.

- 5211721: `moderateOutputStream` now delivers the redacted text to the client instead of computing it and
  replaying the original events.

  It called `runOutputGuards` and discarded the return value, so a guard that redacted correctly had
  its work thrown away: measured against the built artifact, a guard returning `[REDACTED]` delivered
  `sk-abc123`. Only `block` reached the client honestly.

  **Signature change**: `moderateOutputStream` takes a fourth argument,
  `rebuildText: (text: string, replaced: E) => E`, which builds one event carrying the
  moderated text, given the text-carrying event it replaces. It is required rather than optional —
  optional would let the function compute a redaction it cannot apply, which is the defect being
  removed. Only the caller knows how to construct its own events.

  **`extractText` MUST match exactly one event kind.** When it matches several, they COLLAPSE INTO
  ONE — measured: `[thinking('CoT: the key is sk-abc'), message(' Here you go.')]` yields a single
  `message` reading `"CoT: the key is [R] Here you go."`, with no `thinking` event surviving. A
  consumer who wants reasoning moderated runs a SECOND pass over that kind rather than widening one
  extractor.

  `replaced` does not prevent that collapse, and an earlier draft of this entry said it did. What it
  buys is narrower: the surviving event keeps the KIND and metadata of the text-carrying event it
  replaces, instead of being rebuilt from the text alone. `replaced` is ALWAYS the event being replaced.
  It was typed `E | undefined` for a case that cannot happen — a stream where no event carried text
  returns from the absence check before the guards run, so `rebuildText` is not reached at all. It is
  also never a non-text event, because a caller spreading one would emit a duplicate of it.

  **Second signature change**: a fifth argument, `rebuildResult: (text, result) => R`, applies the
  moderated text to the generator's RETURN value. A stream has two channels and the first release of
  this fix moderated one: the events were redacted while `step.value` — the aggregate `run()` returns
  — still carried the original text. Measured: the guard computed `"the key is [R]"` and
  `run().response` was `"the key is sk-abc123"`, so **`run()`, the primary non-streaming API, kept
  delivering the secret**. That was this fix's own defect one channel over. Required for the same
  reason `rebuildText` is; passed rather than re-derived, because re-running the guards on the
  aggregate would apply a non-idempotent guard twice.

  When the text is unchanged, the buffered events are replayed verbatim as before. When it changed,
  the **last** text-carrying event is REPLACED by a newly built event carrying the whole moderated
  string, and the earlier text events are dropped. Events carrying no text are never dropped. Note
  "replaced", not "modified": any non-text payload the surviving event carried is lost, as is that of
  the dropped ones — a consumer whose text events carry per-event metadata should moderate one kind
  only, or rebuild from `replaced`. An event whose extracted text is the EMPTY STRING is still
  text-carrying and can be the one replaced.

  **Known consequence:** when text events straddle a non-text event, their relative order does not
  survive a redaction. Given `text('tok ') , tool_call , text('sk-abc')` the client now receives
  `tool_call , text('tok [R]')` — text that preceded the tool call follows it. Landing on the last
  text-carrying event keeps a trailing terminator in place and keeps any completion claim after the
  work that produced it; what it cannot keep is the interleaving, because the redaction is about the
  whole string and the boundaries are gone by the time it exists. A test pins this so it is found
  here rather than in a transcript that stopped making sense.

  A guard that rewrites **unconditionally** — a disclaimer appender, a trim, an NFC normaliser —
  takes this path on every stream that DOES carry text. The cost is not proportional to how much the
  guard changed. It does NOT add a text event to a round that produced none — this entry claimed so,
  and the absence check refuses it: a tool-only round yields its tool call and nothing else.

- 98b2565: `resolveSettingSources` now returns `readonly GatedSettingSource[]`, and
  `CompiledAgentOptions.settingSources` takes that type — so a setting root no `TrustPosture`
  authorised no longer fits the field.

  `define-agent.ts` claimed that field "can only ever hold roots that some posture authorized".
  Measured against the emitted `.d.ts`: `setOnce(draft, 'settingSources', ['mdm','team','user','plugins'], 'cap')`
  typechecked **cast-free**. Writing a `Capability` is the documented way to extend the builder, and a
  capability writes the draft directly — so the gate was reachable around, for `project`, the root it
  exists to protect.

  A brand rather than a runtime check, because the obvious runtime check does not work: reading
  `draft.provenance` to refuse a capability's write would also refuse the LEGITIMATE builder path,
  which writes through `setOnce` too. What differs is where the value came from, and that is what a
  brand carries.

  **It refuses the accident, not the determined caller** — `as never` defeats it, like every brand.
  Saying so is the point: the comment it replaces claimed an invariant nothing enforced.

  **New: `settingSources.plugins`**, taking the same `ProjectSettingsGrant` as `project`.
  `PluginsManager.refresh` loads executable bundles from the same cwd-controlled tree, usually
  arriving with the clone, so it gets the same gate and not a weaker one. This is the root the SDK
  genuinely reads and the facade withheld.

  `team` and `mdm` stay absent, and that is the item's original premise dying under measurement: the
  SDK never reads them — `includesSetting` is called with exactly `"project"` and `"plugins"` — so
  forwarding them would be a capability in the type and nothing at runtime.

  **Migration**: a consumer constructing `CompiledAgentOptions` by hand must build roots through
  `resolveSettingSources` instead of a string array. That is the supported construction and always was.

  **Also: a narrowed `claudeCode.import` is now REFUSED on an SDK that cannot read it.**

  That field's docblock said the narrowed form was "refused at resolve time" below `loopzero-sdk`
  5.4.0. Nothing read a version for it — the only checks in this layer are the hook gate (a different
  option) and a `compatSources` warning that returns silently for any major ≥ 5. So on
  5.0.0 ≤ SDK < 5.4.0, inside this package's declared `^4.52.1 || ^5.0.0`, a narrowed `import` was
  forwarded, dropped by the runtime in silence, and the foreign root was **not read at all** — a
  consumer asking for "the skills but not the hooks" got nothing, which is further from what they
  asked for than the un-narrowed form. `compatSources` landed in 5.0.0 and the narrowing in 5.4.0;
  treating the two versions as one was the defect.

  `CompatImportUnsupportedError` now refuses, naming both versions and what would otherwise happen.
  It refuses rather than warns because a silent nothing is discovered by wondering why a skill is
  missing. An unreadable version is refused too: "cannot tell" and "is supported" must not collapse.

  **And `commands` is subtracted before the compat sources reach the SDK.** The two vocabularies
  diverge by one name on purpose — `.claude/commands/*.md` is read by this package and never by the
  SDK — and `setting-sources-gate.ts` prescribed the subtraction as advice to consumers while the
  projection that needed it did not do it. Measured: `import: ['commands']` forwarded a list
  containing zero names the SDK defines, which is its own empty-list case — the exact ambiguity
  `resolveCompatSources` refuses one layer up. A source whose surfaces all belong to this layer
  is now dropped from the SDK's list rather than sent empty.

  `CompatImportUnsupportedError` is exported from `loopzero-agents/bridge`, so a consumer can catch the
  refusal by class rather than by matching its message.

- 2bc5d84: `delegate()` now applies the guardrails its spec declares. It accepted them and never consulted them.

  Measured against the built artifact with a guard declaring both halves: the input reached the model
  with its injection intact and the caller received `sk-abc123`. `bridge/agent-orchestrator.ts`
  contained **zero** occurrences of `guardrail` — control on the same sweep: `loop/agent-runner.ts`
  has 9 — and called `runReflectiveLoop` bare. The operator had declared guardrails and the run was
  green.

  This is the same defect class as the streamed-redaction fix in this release, on a sibling public
  API, and it is model-reachable: `tools/delegate-tool.ts` wraps `delegate()`, so an agent can invoke
  a sub-agent whose declared guards do nothing.

  `checkInput` runs after `onDelegationStart` and `checkOutput` after `onDelegationComplete` — each
  moderating what actually crosses the boundary rather than a string a hook may then rewrite. A
  blocking input guard throws before the model is called at all, so a refused delegation costs
  nothing.

  `response` only. `toolCalls[].output` is tool output rather than model text, and `agent-runner.ts`
  excludes it from `extractText` on the same reasoning; the docblock says so, because leaving it alone
  should be a decision somebody reads rather than an omission somebody discovers.

  A spec declaring no guardrails behaves byte-identically.

  **A guardrail block now crosses the delegate tool as a refusal, not a crash.** `errorCodeOf` mapped
  only the three delegation errors, so `GuardrailViolationError` — reachable from `delegate()` for the
  first time because of this change — hit the "not a delegation outcome, a defect" arm and was
  rethrown, ending the parent's turn. The tool's own description, shipped to the model, promises
  `{ ok: false, error, message }` on a refusal.

  It crosses as `guardrail_violation` with a FIXED message: `the delegated task was refused by a
policy guard`. The message travels only for codes on an explicit ALLOWLIST — a budget or a timeout
  is a fact about the work, and the number in it is what the model acts on. A code nobody lists
  withholds, so forgetting is safe in the direction that matters. A guardrail message is not — it reads
  `Guardrail "pii-detector" blocked output: ssn found`, naming the guard and its exact trigger, and a
  model given that learns which words to avoid rather than that it should stop. The operator keeps the
  full typed error, which carries `guardName`, `phase` and `reason`.

- 019f828: Output guards now moderate `thinking` events, not only `text_delta`.

  `AgentRunner` handed `moderateOutputStream` an extractor matching `text_delta` and nothing else,
  while `thinking` is a public `AgentStreamEvent` that reaches the client like any other. Measured: a
  guard declared over the agent's output delivered `thinking "the key is sk-abc123"` verbatim.

  **This closes one channel and does not close all of them.** `DoneEvent.result` carries the model's
  whole answer and is still unmoderated — measured on the same turn, `text_delta` came out
  `"here: [R]"` while `done.result` came out `"here: sk-abc123"`. `task_progress.text` is a fourth and
  reaches the web wire. A third pass does not extend to them: there is one `done` per round, so a pass
  keyed on it would collapse every round's into one, and they need a different mechanism. Tracked
  separately; stated here because a security note that overstates its coverage is worse than one that
  does not exist.

  The third channel of a shape fixed twice already in this release — a streamed redaction that was
  computed and discarded, and `delegate()` consulting no guards at all.

  **Two passes, not one wider extractor.** Widening `extractText` to match both kinds is the obvious
  move and the wrong one: two kinds under one extractor COLLAPSE into a single event, so the reasoning
  would be promoted into a visible one — the moderation creating the disclosure it exists to close.
  Composing two passes is what `moderateOutputStream`'s own docblock prescribes, and each pass seeing
  one kind is what keeps them apart.

  The visible pass owns the aggregate: `DelegationResult.response` accumulates from `text_delta`
  upstream, so the reasoning pass passes the result through rather than replacing it.

  A blocking guard on either channel still throws before any event is emitted. An agent with no output
  guard is byte-identical.

- 0731584: `resolveCompatSources` now returns `readonly GatedCompatSource[]`, and
  `CompiledAgentOptions.compatSources` takes that type — so a compat source no `TrustPosture`
  authorised no longer fits the field.

  **BREAKING for hand-built compiled options**, exactly as its sibling was. Build compat sources
  through `resolveCompatSources`.

  The twin of the `settingSources` brand, and it exists because that fix closed one of the two fields
  one `SettingSourcesSelection` feeds and left the other bare. Measured, with the `settingSources`
  route as the control: the control errored, and `setOnce(draft, 'compatSources', ['claude-code'],
'cap')` compiled cast-free — while `agent-compiler.ts` told the reader that field "can only hold a
  source some posture granted".

  It carries more authority than its twin, not less. `applyLocalSources` forwards it to
  `Agent.create({ local: { compatSources } })`, which reads `<cwd>/.claude/` — `hooks.json` included,
  and that executes shell.

  **Signature narrowing**: `moderateOutputStream`'s `rebuildText` is now
  `(text: string, replaced: E) => E`. It was typed `E | undefined` for a case that cannot happen — a
  stream where no event carried text returns from the absence check before the guards run, so
  `rebuildText` is never reached. The branch handling that case was dead code, and three shipping
  artifacts described it as live.

  **Fixed**: `isPort` discriminated on the presence of `run`, so an object carrying both `compiled`
  and a `run` — reachable through a spread, which is how targets are built in practice — took the port
  branch and skipped `delegate()` entirely: no declared guardrails, no inherited parent veto, no
  budget clamp. A tie now goes to the spec, because the spec branch is the guarded one.

### Patch Changes

- bb0f451: A guardrail refusal thrown inside a round is no longer renamed into a delegation failure.

  `runReflectiveLoop` wrapped any error that was not already a delegation error into
  `DelegationError`, whose message reads `Delegation to agent "X" failed: ${cause.message}`. That code
  is on the delegate tool's message allowlist — a delegation failure's text is a fact about the work —
  so the wrapper carried the guard's own words to the model: `Guardrail "pii-detector" blocked output:
ssn found`, naming the guard and its exact trigger.

  Measured through `createDelegateTool` with a consumer-supplied `streamFactory` that throws
  mid-round. `streamFactory` is a public option, so this was reachable rather than hypothetical.

  `GuardrailViolationError` now passes through as itself, alongside the two delegation errors that
  already did, so the tool classifies it `guardrail_violation` and withholds the message.

  Fixed by classification rather than by suppressing text downstream: a guard refusal is not a
  delegation failure, and a layer that renames an error cannot be expected to maintain a list of what
  the new name must hide.

- ac29eff: A permission-gate veto now emits a debug line.

  `grantGate` refused and emitted nothing — no log, no counter, no debug line. An operator could
  observe the refusal only through the tool result the model received, and the two causes the veto
  message distinguishes ("no standing grant matches" versus "the permission store could not be read,
  so no grant applies") are indistinguishable from there.

  That is pillar 3 of the wiring triad missing on a refusal seam. `bridge/approval-posture.ts`, the
  sibling gate, already logged through this exact seam.

  The QUERY is logged — tool, scope, and which of the two causes fired — and the grant is not: a query
  names what an operator needs to diagnose, while the store's contents are the thing being protected.
  A classifier that threw logs as its own event rather than as an ordinary veto, so a consumer-code
  defect is not read as a denied tool.

## 13.0.0-next.12

### Minor Changes

- a7e35bb: A guardrail returning `action: 'redact'` with no replacement `text` now throws
  `MalformedGuardrailResultError` instead of silently redacting nothing.

  `GuardrailResult.text` is optional, so such a guard compiles and reads like a working one. The
  pipeline tested `r.text !== undefined` and moved on, so the caller received the original text and
  believed a guard had run on it — the operator believing a protection is in place when none is.

  **This is a behaviour change.** A guard relying on the previous no-op will now throw. That is
  deliberate: the alternative is unredacted output reaching a model because a guard was written wrong.
  `text: ''` is unaffected and always was a real redaction — a guard choosing to erase everything.

  `MalformedGuardrailResultError` is exported from `loopzero-agents`, carries the guard's name and the
  phase, and is not retryable.

  This also reaches the streaming path (`moderateOutputStream`), which shares the same pipeline: a
  malformed guard there now throws where it previously continued.

### Patch Changes

- 2bc27d3: `inheritHooks` no longer lets a member's `transform_tool_result` or `pre_user_send` handler replace
  its parent's — both now chain parent-first, matching the six events that already composed.

  `inheritHooks` documents its security property as "the parent's refusal is evaluated first, and a
  member can only ever ADD a reason to refuse". For these two events the plain object spread did the
  opposite: a member declaring either handler silently discarded the parent's. The reachable surface is the EXPORTED `inheritHooks`, called with two handler maps.
  `delegate()` passes `undefined` for the member (`agent-orchestrator.ts:175`), so that path composed
  nothing and was never affected — a distinction the first version of this note got wrong.

  `pre_user_send` composes additively — both contributions reach the model, parent first — because
  `PreUserSendResult` carries only `recalledContext` and the seam exposes no prompt mutation.

- eaac7b0: The "will NOT fire" warning for a declared-but-unwired hook event now names where the capability
  already lives, instead of ending "the handler does not exist yet".

  Two of the three unwired events are served today by purpose-built seams — `Guardrail.checkOutput`
  for `transform_llm_output`, and `createToolHooksPlugin({ processInput })` for `pre_user_send` — so
  the old message told consumers to wait for work that will not come. The third, `on_session_end`, is
  named as genuinely uncovered, with the reason: its handler returns `void` and cannot refuse an
  ending, so wiring it would produce a hook that runs and cannot decide.

  Nothing is wired. `HOOK_EVENTS`, `WIRED_EVENTS` and `OBSERVATIONAL_EVENTS` keep the same members.

- ec899f4: An observational hook handler is now assigned to its own key rather than chosen by comparison.

  The dispatch loop used a two-branch conditional over a list of two event names, so a third
  observational event would have landed on `post_assistant_reply` — silently, with no test objecting.
  No behaviour changes for the events wired today; the fix removes the trap for the next one added.

## 13.0.0-next.11

### Patch Changes

- 5451233: Say, where a consumer can read it, why `CompatSurface` has five names and the SDK's has four

  `CompatSurface` gained `'commands'` in #704 because this package reads
  `<projectDir>/.claude/commands/*.md` itself. The SDK's own union still has four. A caller who
  builds SDK `local` options directly therefore cannot pass a value of this type, and `TS2345` names
  the mismatch without naming the reason.

  The explanation existed only in `//` comments, which do not survive into the emitted `.d.ts` — so
  it was invisible to exactly the audience that hits the error. It now lives in the JSDoc block that
  does ship, together with the guidance to derive the SDK's four from this five rather than writing a
  second list by hand: a hand-copied list goes stale the day a surface is added, which is the
  divergence #704 existed to remove.

  Documentation only; no behaviour changes. Reported by a consumer who hit the compiler error while
  converging four call sites onto one declaration, and who supplied the sentence that was missing.

## 13.0.0-next.10

### Minor Changes

- ca44ee7: A narrowed foreign root can name `commands`

  `settingSources.claudeCode.import` narrows the foreign root to named surfaces, and `CompatSurface`
  listed four of them — `hooks`, `plugins`, `skills`, `subagents`. It fed a fifth: this package loads
  `<projectDir>/.claude/commands/*.md` itself, outside the SDK's `compatSources` path. The name was
  missing from the vocabulary, so a consumer could neither ask for that directory nor be told it had
  gone unread, and `loadCustomCommands` tested `sources.includes('claude-code')` — string equality
  against a union whose narrowed member is an object, so every narrowed list read as _not declared_.

  `CompatSurface` now includes `'commands'`, and the loader understands both shapes: the bare source
  name grants every surface the root feeds, the narrowed form grants the ones it names.

  Purely additive — before this, no narrowed list reached the directory at all, so nothing that works
  today stops working. A narrowed list that wants foreign commands adds `'commands'` to `import`.

  An enumeration used to narrow a root must cover every surface that root feeds; otherwise it is not
  a narrowing but an undeclared drop. Reported as getloopscale/loopzero#704, found by measuring a claim
  in a consumer's adoption report rather than by any test here — the fifth time a gap in this
  package's public surface was invisible from inside it.

## 13.0.0-next.9

### Minor Changes

- c59abf6: A foreign configuration root can be imported in part

  `resolveCompatSources` returned the bare literal `'claude-code'`, which the SDK reads as "import
  every surface" — hooks, plugins, skills, subagents. `settingSources.claudeCode.import` now names the
  surfaces, and the resolved value carries them.

  The distinction is the reason the grant exists: `.claude/` usually arrives with the clone and its
  `hooks.json` executes shell, so "take the skills, refuse the hooks" is the ordinary thing to want,
  and the only choices were all of it or none of it.

  Absent `import` still means the whole root, so nothing existing changes. An EMPTY list is refused
  rather than guessed: "no surfaces" and "unset, so all of them" are both defensible readings of `[]`,
  they differ by whether shell executes, and picking one would settle a security question by
  convention.

  `CompatSurface` and `ResolvedCompatSource` are declared here rather than imported from the SDK, for
  the reason already recorded beside the literal: they do not exist in `loopzero-sdk@4.52.1`, this
  package's declared floor.

  Closes getloopscale/loopzero#686.

## 13.0.0-next.8

### Minor Changes

- feb5781: `AgentBuilder.create().hookApproval()` — the fluent twin of `defineAgent({ hookApproval })`

  `13.0.0-next.7` shipped the hook approval gate reachable through `defineAgent` and capabilities, and
  not through the fluent builder. A consumer that authors with `AgentBuilder.create()` had no way to
  reach it: `.use()` composes presets rather than sinking capabilities, and the definition reaches
  `streamAgentTurnInProcess` with `local` already assembled, so there was no downstream place to inject
  `local.hooks` by hand either.

  Fifth instance of one family and a NEW variant. The first four were "the symbol exists and the barrel
  omits it", which the emitted-export guard now catches. This one is the opposite: the symbol is
  exported, on the compiled waist, and reachable through one authoring door — the other door simply
  does not offer it, and an export check is green on that.

  So the guard for this variant builds the SAME agent through BOTH doors and asserts they arrive at the
  same compiled waist. It catches the worst case too: an interface that declares the method while the
  factory never wires it compiles, does nothing, and fails this test.

## 13.0.0-next.7

### Patch Changes

- a2b0a59: The hook gate's vocabulary crosses with the capability that takes it

  `13.0.0-next.6` exported `HookApprovalCapability` and withheld `HookApprovalGate`,
  `HookApprovalRequest` and `HookGateUnsupportedError`. A consumer could build the gate, and could
  neither type the object it takes nor catch its refusal by class — which matters more here than
  usual, because refusing loudly is the whole design.

  Fourth instance of the same shape (#663 `AgentModule`, #668 `transcriptOf`, #675 `RegistryOutcome`),
  and the first three were each found by installing the published package. The source is correct every
  time: the type IS exported from its own module, and only the barrel omits it.

  A guard now reads the EMITTED `dist/index.d.ts` export list rather than the source, and it was
  proved able to fail by removing one export and watching it name that one.

## 13.0.0-next.6

### Minor Changes

- 462bb62: The pre-spawn hook approval gate crosses the layer, or refuses to pretend it did

  `loopzero-sdk@5.4.0` added `local.hooks.approve` — a consumer's decision point before the runtime
  spawns a hook. This layer never forwarded it, so a hook declared in a config root, including a
  foreign dialect imported through `compatSources`, ran shell without passing the consumer's approval.

  Measured in a consumer against 5.4.0, with a control arm proving the zero was not an empty turn:

  ```
  control_nothing             fires=0  tool_ran=yes
  claude_project_unapproved   fires=1  tool_ran=yes
  ```

  `defineAgent({ hookApproval })` and the new `HookApprovalCapability` now carry it to
  `Agent.create({ local: { hooks } })`. Named `hookApproval` rather than `hooks` because
  `defineAgent({ hooks })` is already the LIFECYCLE seam, and two security-relevant things under one
  name is how a consumer configures the wrong one.

  **Declaring it against an SDK older than 5.4.0 is REFUSED, not forwarded.** The option is 5.4.0-only
  while this package's floor is `^4.52.1`, so a pass-through would compile and do nothing on most
  admitted versions — a gate that silently does not gate, which is worse than offering none, because
  whoever configured it stops looking. An unreadable SDK version is refused for the same reason:
  "cannot tell" and "is gated" must not collapse.

  The floor is unchanged, so no consumer is pinned to a newer SDK for a feature they did not ask for.

  Closes getloopscale/loopzero#686 (the `hooks` half; `resolveCompatSources` widening is tracked there).

## 13.0.0-next.5

### Patch Changes

- 9915c19: `RegistryOutcome` is exported alongside the field that uses it

  `registryOutcome` shipped in `13.0.0-next.4` and its type did not, so a consumer could read the
  value and not name it — `function handle(o: RegistryOutcome)` did not compile. A union whose members
  cannot be named is read as `string`, which loses every distinction it exists to make.

  Third instance of the same omission (`AgentModule` in #663, `transcriptOf` in #668), and the third
  found by installing the published package into an empty project rather than by reading the source.

## 13.0.0-next.4

### Minor Changes

- a7f4d3d: `deleteSession` stops reporting a registry removal it cannot confirm

  `registryRemoved` was computed as `outcome !== false`, so a remover that resolved saying **nothing**
  was reported as a removal. That is the shape `Agent.delete` has — `Promise<void>` — and below
  `loopzero-sdk@5.3.1` it is what a no-op returns: measured in `4.52.1`, `removeRegisteredAgent`
  mutates an in-memory map and schedules a save only when the entry was in it, while `delete` — unlike
  `list` — never hydrates from disk. In any freshly started process the entry is not in memory, so the
  call resolves having left `registry.json` untouched and throws nothing.

  Breaking, inside the unreleased 13.0.0 line:

  - `DeleteSessionResult.registryRemoved: boolean` is replaced by
    `registryOutcome: 'removed' | 'nothing-to-remove' | 'unconfirmed' | 'failed' | 'not-attempted'`.
    Renamed rather than retyped: `if (result.registryRemoved)` would have kept compiling while
    silently changing which branch it took.
  - `SessionInUseError.registryRemoved` becomes `registryOutcome`, and the refusal no longer advertises
    "the registry entry was already removed" for a half it cannot confirm — it tells the caller to
    verify instead.

  `not-attempted` and `unconfirmed` are distinct on purpose: "nobody asked" and "we asked and got
  silence" lead a caller to opposite actions, and the old boolean said `false` to both.

  The declared SDK range is unchanged. `5.3.1` fixes the behaviour and not the signature — `delete`
  still returns `Promise<void>` — so `unconfirmed` remains the honest answer on every admitted version,
  and raising the floor is a separate decision that would make the removal happen without making it
  reportable.

  Closes getloopscale/loopzero#675.

## 13.0.0-next.3

### Minor Changes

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

## 13.0.0-next.2

### Minor Changes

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

## 13.0.0-next.1

### Minor Changes

- e7a4d65: **A declared `.claude/` now reaches commands too** (loopcode B-152).

  `loadCustomCommands` takes `compatSources`, in the SDK's own vocabulary: `['claude-code']` adds
  `<projectDir>/.claude/commands/` to what it reads.

  Three surfaces already reached that directory when a consumer declared it — hooks, skills and
  subagents, through the SDK's `compatSources`. Commands are loaded by this package instead, and were
  the one surface that never learned about it. Measured against a real TUI: the same command file was
  invocable under `.loopzero/commands/` and silent under `.claude/commands/`, with no diagnostic
  anywhere. A partial dialect is worse than none — whoever watched the other three work has no reason
  to suspect the fourth.

  **The trust gate does not move.** The foreign directory is read only when the caller declared it
  AND the project is trusted, which is the same pair `resolveCompatSources` already requires. A
  command is a prompt that runs on the operator's behalf, and this one usually arrives with the
  repository, written for another product. An untrusted project now COUNTS the foreign commands it
  refused, so the refusal is not silent either.

  **The native root wins a name collision**, and the two frontmatter vocabularies stay separate: this
  loader reads `description:` and nothing else, so the other product's `model` and `argument-hint`
  are carried in the body rather than adopted.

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

- Updated dependencies [cfe7f4c]
  - loopzero-presenter@0.9.0-next.0

## 13.0.0-next.0

### Minor Changes

- fe8a0c6: **`compatSources` reaches the SDK, and says so when the installed SDK cannot hear it** (#634).

  `loopzero-sdk` stopped reading `<cwd>/.claude/` unconditionally (`loopzero-sdk#524`) and put it
  behind `local.compatSources`. This layer had no way to forward that, so an agent built here could
  not opt into the foreign dialect at all.

  The issue held the work back for a real reason: forwarding an option an older SDK does not know
  would be **silently inert** — the operator declares it, nothing reads `.claude/`, and no message
  explains why. The silence turns out to be removable from this side. `loopzero-sdk` declares
  `"./package.json"` in `exports` — verified on **4.52.1**, the oldest version a consumer can have
  today, not only on the 5.x prerelease — so the installed version is readable at runtime and a
  mismatch warns once per process. The floor stays `^4.52.1`; nobody is pinned to a prerelease.

  Declaring the dialect goes through `settingSources`, next to the roots it already gates:

  ```ts
  settingSources: {
    project: { trustedBy: posture },
    claudeCode: { trustedBy: posture },   // reads <cwd>/.claude/
  }
  ```

  **Two questions, answered by two different halves of that field**, because the SDK's own docblock
  separates them: _declaring_ the field answers "do I want another product's configuration imported?"
  (omitting is not enabling), and the `TrustPosture` inside answers "do I trust this directory's code
  to run?". The grant is `ProjectSettingsGrant` — the same type `project` takes — not because the
  questions are the same, but because a separate `'foreignDialects'` capability could not carry the
  distinction: `TrustPosture.allows` is `Record<K, boolean>` whose values all move with the trust
  level, so a second name would promise an operator a choice `resolveTrustPosture` never gives them.

  This is deliberately **stricter than the SDK**, where listing a dialect is sufficient: `.claude/`
  holds a `hooks.json` that executes shell, in a directory that usually arrived with the clone.

### Patch Changes

- Updated dependencies [9b5da86]
  - loopzero-http@2.1.0-next.0

## 12.1.0

### Minor Changes

- 0f88b0e: `loopzero-agents/tools` now forwards the image tool, and the `loopzero-sdk-tools` floor moves to
  `^0.27.1` to make that possible.

  Three symbols reach the layer for the first time: `createViewImageTool`, `CreateViewImageToolOptions`
  and `DEFAULT_MAX_IMAGE_BYTES`. `view_image` lets an agent LOOK at an image in the project — read the
  bytes, confine the path, and hand the model an image block rather than a base64 blob it cannot see.

  This is a gap closing rather than a feature arriving. `tools-entry.ts` states that the surface is
  preserved WHOLE and that any deliberately withheld symbol carries its reason in writing; these three
  were absent with no reason, because the pinned `^0.26.1` did not publish them. The layer was not
  withholding anything — its dependency was short. The cost was measurable: `view_image` was the only
  tool a consumer had to write by hand, in a registry where the other nine were built-ins, and an image
  reader that honours any path is a file-exfiltration primitive with a friendly name — exactly the code
  that should not be rewritten per product.

  `tests/unit/tools-view-image-parity.test.ts` had been skipping loudly for this reason and turned
  itself back on the moment the floor moved. Its two behavioural assertions were rewritten to observe
  `handler` rather than `toModelOutput`: `Tool.create` consumes the shaping it is given, so the
  returned tool carries `name`, `description`, `inputSchema` and `handler` and nothing else — which the
  source states in its own header. The behaviour they pin is unchanged and now actually measured: a
  readable image reaches the model as exactly ONE image block with no leading text, and a failed read
  stays a text envelope so the model can read the error and retry.

## 12.0.0

### Major Changes

- 8691f5c: `loopzero-agents/pty` is gone. The PTY backend now lives in `loopzero-agents-pty`, and installing `loopzero-agents` no longer compiles a terminal.

  `loopzero-sdk-pty` declares `"install": "node scripts/prebuild.js || node-gyp rebuild"` — a native step that downloads a prebuild or falls back to a C++ compile. As a hard dependency of this package, **every consumer paid it**, including every web application that will never open a terminal. Measured: installing `loopzero-agents` alone took **6.7 s** with it and **1.4 s** without, and in a scaffolded app that was most of the gap in time to first green run (30.40 ± 7.50 s against Next.js's 14.93 ± 0.91 s) — with our build faster and our dependency tree smaller.

  **To upgrade**, if you import the subpath:

  ```diff
  -import { PtyInteractiveBackend } from 'loopzero-agents/pty'
  +import { PtyInteractiveBackend } from 'loopzero-agents-pty'
  ```

  plus `npm install loopzero-agents-pty`.

  You do not have to find this note to know: `loopzero-agents/pty` still resolves, and using anything from it throws with the two lines above. It imports nothing, so keeping it costs no dependency and no native build — the failure is a sentence rather than an `ERR_MODULE_NOT_FOUND` you have to diagnose.

  The surface is identical — the same six symbols, and the new package's test asserts they are the upstream identities rather than a wrapper. Nothing else changes.

  If you do not import it, you install 5.3 s faster and there is nothing to do.

  **Why a package and not an optional peer.** That was tried and reverted: a peer means _the host provides it_, and the M63 boundary forbids an application from importing `loopzero-sdk*` at all — so it would ask a consumer to declare exactly what it may not use. A sibling package is something the consumer genuinely does import, with no inversion. Recorded in `docs/adr/0004-the-terminal-is-a-separate-package.md`, along with the two alternatives rejected (a lazy `import()`, which defers nothing that is being measured, and documenting the cost, which is read after the decision it would inform).

### Minor Changes

- ed68f9f: A configuration error now reaches the browser with its own message, instead of the generic mask.

  `missing_api_key` and `malformed_api_key` are the operator's own input — the person reading the blank error is the person who forgot to set the variable. Masking them cost that person the first ten minutes of every misconfiguration, and did it next to a `transient: true` that means _do not persist in history_ on this protocol and _retry may help_ everywhere else a developer has met the word. Together they read as a network hiccup.

  Everything else is unchanged. #390's default stands: a driver's message, an HTTP client's, a filesystem call's — anything that could name a host, a path, a query or a credential — still reaches the browser as `An error occurred.`, with the failure code travelling separately so consumers never go back to matching on text.

  The hole is keyed on **codes**, not on the error class. `ConfigurationError` is a large surface and parts of it do describe internals, so an allowlist keyed on the parent would widen by accident the first time something new subclassed it. Adding a code to the list is a decision about what a browser may read, and the bar is written beside it.

  A host that passes its own `onError` is unaffected — the allowlist is the default's behaviour, not a rule imposed above the hook.

- bf623e4: A paused run can reach its owner off the stream. `HitlWiring.onApprovalRequired` is the opt-in seam.

  The framework's asynchronous promise — _the agent works and comes back when it needs your approval_ — held only while a client was attached. `ApprovalRequiredEvent` went into the run's own event stream and nowhere else, so a caller not consuming that stream never learned the run was waiting, and it stayed parked until someone opened the surface and looked (#458).

  ```ts
  createHitlPlugin({
    gated,
    emit,
    awaitApproval,
    onApprovalRequired: async ({ toolName, question, callbackUrl, timeoutMs }) => {
      await myDelivery.send({ text: `${question} — ${toolName}`, url: `${BASE}/${callbackUrl}` })
    },
  })
  ```

  It receives the same facts the stream carries and does whatever the **application** does. Deliberately not a `loopzero-gateway` dependency: this package must not import from it, and choosing a channel is a policy decision the framework does not get to make. `loopzero-gateway`'s `DeliveryRouter` is the obvious thing to hand it, and that stays the app's decision.

  **Fire-and-forget by contract, and both halves of that are tested.** The run does not wait for it, so a slow dispatch cannot hold a gated tool open; and it does not fail on it, so a Slack outage cannot decide whether a gated tool runs. A rejected promise is swallowed — the outcome belongs to the human, not to the channel.

  Optional: a wiring without the hook behaves exactly as before.

## 11.1.0

### Minor Changes

- e01c3c2: The in-process turn can be told to retry, and a tool can read the run's real token usage.

  **`retry` on the in-process turn (#474).** `streamAgentTurnInProcess` — the entry point an embedded
  surface uses, and the one both surfaces of a terminal agent come through — accepts `retry?:
RetryOptions`. A transient provider failure that kills the turn before it produced anything is
  recovered instead of ending it. `streamAgentUIMessages` accepts the same field, so the HTTP path
  gains it too.

  This is not the forwarded field the issue expected, and the difference is the whole fix.
  `AgentRunnerRunOptions.retry` belongs to the reflective loop, whose round factory is allowed to
  throw; this path runs one SDK turn, and — measured against the shipped `loopzero-sdk@4.52.1` —
  the SDK never rejects on a provider failure. `agent.send()` resolves before the model is called, and
  the loop's failure comes back as the run's terminal `status: "ERROR"` **event**. A `Retry` wrapper
  around the stream's creation, which is what "thread the option through" would have produced, would
  have compiled, shipped, and never fired. What ships instead treats that first `error` event as the
  throw the SDK declined to make.

  The retry window closes on the first event, so nothing has reached the caller and no tool has run —
  a recovered failure can never re-apply an edit. Whether a failure is worth retrying is read from the
  run's own typed error (`RunResult.error.cause` → `isTransientError`), never from the message text: a
  rate limit retries, a bad key does not. Absent ⇒ a single attempt, byte-identical to before.

  **`ctx.usage` for tool handlers (#475).** With `exposeUsageToTools: true`, every tool handler
  receives the run's provider-reported token usage, read with `readRunUsage(ctx)` from
  `loopzero-agents/usage`. This is what a `get_context_remaining` tool needs; before it, the only
  figure reachable from inside a handler was a character-count estimate over `ctx.messages`.

  The numbers come from the SDK's own `BudgetTracker`, which the agent loop calls after each LLM
  completion with the provider's counts — so they are measurements, never projections. Until the first
  report arrives the snapshot is `undefined`, not `0`: "not known yet" and "zero tokens used" are
  different facts and only one is ever true. The context window travels with it when the model
  **declared** one (`ModelSelection.contextWindow`), along with the `remainingTokens` that needs both
  halves; for a bare model id both are absent rather than guessed from the model catalog, which
  answers an unknown model with a conservative default and no way to tell that apart from a real
  entry. A `budgetTracker` the caller already supplied is wrapped, not replaced, so an existing spend
  gate keeps gating.

  Both options are additive: omitting them leaves the stream, the SDK call, and the tool ctx exactly as
  they were.

## 11.0.0

### Major Changes

- bbdfc15: The server's raw error text no longer reaches the browser by default.

  Every failure the framework reported to a browser carried the server's own words: a tool handler's
  stderr verbatim in `tool-output-error.errorText`, a run failure's message verbatim in
  `error.errorText` — whatever a driver, an HTTP client or a filesystem call put in the exception.
  `ai@7`, speaking the same UIMessage protocol, masks by default and says why in its own comment:
  "prevent leaking server error details to the client by default". There was no equivalent here, and
  no seam to add one.

  Both are masked now, through one `onError` hook on the serving boundary
  (`streamAgentUIMessages`, `streamAgentTurnInProcess`, and `mountAgent` by pass-through), defaulting
  to a fixed string. The full text is not lost: it still reaches the server's logs and the
  `agent.run` span, and the hook receives it — what stops is it reaching a browser unless the host
  decides otherwise.

  **A tool's error text masks by the same default as a run's**, which the report that raised this
  deliberately left open. The deciding fact is that masking costs the model nothing: the presenter is
  downstream of the SDK loop, observing events the model has already consumed, so the copy being
  masked is the browser's and only the browser's. Two different defaults for "server text reaching a
  browser" would be a rule nobody could hold.

  The failure `code` keeps travelling on its own data part, so consumers still distinguish failures
  without matching on text — masking that removed the discriminator would push them back into the
  habit that part exists to have removed.

  **Breaking** for `loopzero-agents`: an application that read the server's message out of
  `errorText` now reads `'An error occurred.'`. Pass `onError: (e) => e.message` to restore the old
  behaviour explicitly, which is the point — it becomes a decision instead of a default.

- d4da51b: The agent route `generateAgentRoutes` mounts now speaks the wire this framework's clients read.

  There were TWO SSE encoders for agent runs and they did not agree. The durable one writes
  `data: <UIMessageChunk>` and a terminal `data: [DONE]`; this one wrote
  `event: <type>` + `data: <framework StreamEvent>` — snake_case agent events rather than kebab-case
  wire chunks — and no terminator at all.

  `parseWireStream` validates each `data:` payload against `wireChunkSchema` and drops what fails
  through a `warn` whose default sink is a no-op. So a `LoopZeroApp` app mounted with `agentRuntime`
  served `POST {route}/chat` in a format none of its own clients could read: zero chunks, no
  assistant message, and a run reporting success with an empty answer — silent at every layer.

  The events go through `presentUIMessageStream` now, the same translator `mountAgent` uses, so there
  is one wire and one place that produces it. It also terminates: the missing `finish` chunk is what
  a client keys "completed" on, so without it a finished run and a dropped connection were
  indistinguishable there too.

  **Breaking** for anyone who built their own reader against the old framework-event format on this
  route. That is the trade the fix makes: a wire only a bespoke consumer could read, for the one every
  client in this framework already speaks.

### Minor Changes

- a896e4a: A conversation survives a reload: `chatId` can be supplied and read.

  `AgentClient` drew `#chatId` in its field declaration and offered no way to supply one or to read
  the one it drew. The id is not decorative — the HTTP transport sends it as the top-level `id`, which
  the server reads as the session id — so every `new AgentClient(...)` started a new conversation, and
  reloading the page silently abandoned the thread the server still held.

  ```ts
  const client = new AgentClient(transport, undefined, {
    chatId: localStorage.getItem('chat') ?? undefined,
  })
  localStorage.setItem('chat', client.chatId)
  ```

  Both halves matter. Reading without supplying lets an application persist an id it can never
  restore; supplying without reading leaves it nothing to persist.

  The default is unchanged and deliberately so: two clients built with no id are still two
  conversations. Sharing one by default would let two unrelated tabs write into the same thread, which
  is the opposite defect and the more dangerous one.

- d9e98e0: A model that takes no credential can delegate.

  `createDelegateTool` refused to construct when any target was a `SubAgentSpec` and
  `defaults.apiKey` was empty, and `delegate()` refused the same way deeper in its own call stack.
  Both read "non-empty string" as the definition of authenticated — a safe reading while every
  provider held a key, and no longer one now that a keyless provider (a model on the developer's own
  machine) is reachable.

  `apiKey: null` says the provider takes no credential. It is a distinct value from `''` on purpose:
  an empty string is also what an unset environment variable produces, so accepting THAT would turn a
  typo into an unauthenticated run. `undefined` still means the caller supplied nothing and is still
  refused — at startup rather than at the model's first call, which is what the guard was for.

  The refusal now names the option, so a reader who hits it is not left choosing between a fabricated
  value and giving up.

- da4db56: A run the server still holds can be reached after a page reload.

  The whole durable-reconnect machinery — sequence ids on every frame, the `RunEventCache`, the
  `Last-Event-ID` replay, the `x-loopzero-run-id` header — was built and reachable, and one link made
  it unusable in the case with the highest user cost. The reconnect key lived in a private in-memory
  field, so a reloaded page built a fresh transport with an empty cell and `reconnectToStream`
  returned `null` before it reached the network. The run was alive, cached, replayable, and
  unreachable; the user got an empty thread instead of the answer the server had already finished.

  `HttpTransport` takes a `runIdStore` now — `{ get(): string | undefined; set(id): void }` —
  defaulting to an in-memory cell, which is exactly what the private field was. Nothing changes for a
  caller who passes nothing, including the reconnect-within-one-page-lifetime case that already
  worked.

  The MEDIUM is deliberately the consumer's decision. `sessionStorage` matches a run's lifetime better
  than `localStorage`, and either would be a client library writing to browser storage nobody asked it
  to write to, with privacy and SSR consequences. So the seam is injected and the package stores
  nothing it was not handed a place for.

  Deliberately NOT included: reconnecting automatically on load. This makes a cached run _reachable_;
  reaching for it is a product decision nobody has asked for.

- 3762c7d: An agent can declare a ceiling on the tool-calling turns of a single run, and the served agent obeys
  it. `AgentBuilder.create().maxIterations(5)` and `defineAgent({ maxIterations: 5 })` are new; the
  ceiling `@Agent({ maxIterations })` and `@MainLoop({ maxIterations })` already accepted now reaches
  the runtime as well.

  The number was written by every authoring path and read by none of them once the agent was served:
  the only code enforcing a ceiling was the reflective loop, which no served path calls. The adapter
  now lowers `CompiledAgentOptions.maxIterations` to the SDK's `SendOptions.maxIterations` — its
  documented per-send ceiling — on both the streaming path and the handle `toAgentFactory` serves,
  where a caller's own value still wins for that turn.

  An agent that declares no ceiling is untouched: the key is omitted entirely, so the SDK's own default
  still applies and nothing about that run changes. A value that is not a positive integer is refused
  where it was written rather than at the first send.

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

- e29e22e: `mcpInventory()`, from `loopzero-agents/mcp-health`: the per-server status of the agent's MCP
  servers — `loaded`, `failed` or `ignored`, each with its reason.

  `loadMcpJson` reads the configuration file; this reads what was observed. A server that failed its
  handshake and a server the loader refused both appear, which is what a `/mcp`-style command needs and
  what a configuration read cannot give.

  Tool-level enumeration is not included and is not planned here: the resolved tool table lives inside
  `loopzero-sdk`'s agent loop and no run event carries it.

- a5c6353: `readThreadHistory()` from `loopzero-agents/session`: read one thread's stored history with three
  answers — `present`, `absent`, or `unreadable` with the reason.

  Applications had two. Catching for a brand-new thread (which has no transcript yet) is mandatory, and
  that catch also swallowed parse and permission failures, so a damaged conversation rendered as an
  empty successful one.

  `absent` still does not distinguish a lost conversation from a new one, and the type says so: the
  thread id is minted client-side and nothing records that it was issued. That distinction belongs to
  the caller who knows whether the id was restored from storage or freshly minted.

### Patch Changes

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

- 3126e58: A tool that failed reaches the caller as a tool that failed.

  A tool whose handler threw — including one that threw on every attempt until its retries ran out —
  crossed the wire as `tool-output-available`, the SUCCESS part of the UIMessage protocol, with the
  error message sitting in the field a UI renders as the tool's answer, on a run that terminated with
  an ordinary `done`. Nothing on the wire told a failed call from a call that worked, so a consumer
  watching for a failure never fired, and a UI printed the failure as the result.

  The failure signal was in hand the whole time. `loopzero-sdk` catches whatever a handler throws and
  reports the call with `{stdout, stderr, exitCode}` — a non-zero code for a throw, a hook block, a
  human denial, a timeout or an unknown tool — under `status: 'completed'`, which is the SDK's word
  for "the call is over", not for "the call worked". Both translation sites read the status and
  hardcoded `isError: false`, and the timeline dedup then dropped the only report carrying the exit
  code as a duplicate of the report that structurally cannot carry one: the completion delta's payload
  is a rendered string, and the message carrying the code always arrives second.

  The exit code now travels. A failed call reaches the wire as `tool-output-error` with the message in
  `errorText` — the presenter branch that emits it already existed and was never reachable from a
  served run. A completion is held for one report rather than emitted immediately, so the second report
  can contribute its exit code to the first instead of being discarded; exactly one result per call
  still reaches the wire, and one that ends the run is flushed rather than held forever.

  A call that succeeded is unchanged, chunk for chunk: it emits `tool-output-available` with the same
  rendered output, under the same id, exactly once. A completion nobody reported an exit code for is
  not called a failure — the `[stderr]` prefix in the rendered text is a string convention, and
  classifying failures by matching error text is a mistake this codebase has already paid for once.

- Updated dependencies [bbdfc15]
- Updated dependencies [4411a59]
  - loopzero-presenter@0.8.0

## 10.1.0

### Minor Changes

- c227a8d: `LivenessVerdict` now carries the `cwd` it is about, so a caller can act on the verdict instead of parsing a sentence.

  `classifyProjects` PROBES a path to decide `alive` — it has it in hand at the moment it returns — and kept only a prose `reason`. That made the verdict unable to replace the function it was absorbed from: the consumer's GC uses the resolved cwd to consult the agent registry and the resumable pointer for that project (`all-sessions.ts:161,175`). Recovering it by string-matching `reason` would be exactly the fragile coupling this module exists to remove.

  `alive` reports the member of the collision class that was found to EXIST, not the first one read — the class can hold a gone path and a live one, and sending a registry lookup to the gone sibling defeats the point. `dead` reports the recorded cwd that was checked and found missing. `undetermined` established no path, so the field is absent rather than an empty string a caller might mistake for one.

  Additive and optional: no existing call site changes.

## 10.0.0

### Major Changes

- 4cd49ef: BREAKING: `deleteSession` and `runTranscriptGC` are now `async`.

  Their return type goes from `T` to `Promise<T>`. A caller that does not `await` reads `undefined`
  instead of the result and throws on the first field access — which is what happened to this repo's
  own `loopzero agent sessions gc` command, unnoticed for a day because the workspace typecheck was
  measured against a stale `.d.ts`.

  The change is required rather than cosmetic: the only agent registry in the ecosystem is
  `Agent.delete(id): Promise<void>`, and the registry half of session deletion is unreachable without
  awaiting it. Migration is `await`.

  BREAKING: `SessionRegistryRemoverError` changes constructor arity and meaning. It was
  `constructor(sessionId)` for "you passed a thenable to a synchronous seam"; it is now
  `constructor(sessionId, timeoutMs)` for "the registry did not answer in time". The old condition no
  longer exists, so a `catch` that depended on it will never fire again. The class moved module and is
  re-exported from its old home, so import paths are unaffected.

  Also: the registry timeout now has a bounded DEFAULT (`DEFAULT_REGISTRY_TIMEOUT_MS`, 30s) where it
  previously waited forever. Unbounded remains available by passing a non-finite value.

### Minor Changes

- 7519927: Security: `auto-edit` no longer auto-approves from a framework-chosen default. A product declares its own set.

  `shouldAutoApprove`'s `auto-edit` branch defaulted to `WRITE_SCOPED_TOOLS` — `apply_patch`, `edit_file`, `write_file`. The only real consumer auto-approves one of those and registers two, so adopting the framework symbol would have made `edit_file` stop requiring a human: a live, model-callable write tool, silently un-gated as a side effect of deleting duplicated code.

  Two questions had been conflated. "Does this tool bound its own writes to a write root?" is a fact about the SDK's tool factories, and the framework can answer it. "May this tool run without asking a human?" is the product's policy, and the framework cannot answer it — it does not know which tools the product registered or what it renamed them to.

  `auto-edit` with no `writeScopedTools` now approves nothing, which is the same shape the module already applies to sandbox posture (an absent posture counts as unconfined). `WRITE_SCOPED_TOOLS` is still exported as the catalog; passing it is a decision rather than an inheritance.

  `WRITE_SCOPED_TOOLS` is now genuinely immutable — its mutators throw. `ReadonlySet` is erased at runtime, and one cast on an approval gate reachable from every consumer would widen what auto-approves everywhere. `Object.freeze` alone is not enough for a `Set`: entries live in internal slots, not own properties, so freezing leaves `add` working.

  Not a breaking change for published consumers: `npm pack loopzero-agents@9.4.0` exports neither `shouldAutoApprove` nor `WRITE_SCOPED_TOOLS`. Anyone already calling it on a pre-release build must pass `{ writeScopedTools }` to keep `auto-edit` approving anything.

- 0513d03: `deleteSession` re-checks protection immediately before unlinking, instead of trusting a snapshot taken before an await.

  The protection check ran at the top of the function; control then left for as long as the caller's registry remover took — 30s by default, unbounded with `registryTimeoutMs: Infinity` — and only then was the transcript removed. Anything concluded before that await is a snapshot, and a user resuming the session during the window makes it false. The file was deleted anyway and `SessionInUseError` never fired, which is the outcome that error exists to prevent.

  The batch path already treats this as non-negotiable: `transcript-gc.ts` invariant 4 is "the apply phase re-checks — a plan is a snapshot, and between snapshot and delete a user can resume a session". The single-session path skipped it, and it is the one with no later sweep to catch the mistake.

  `SessionInUseError` gains `registryRemoved`. Refusing after the registry half has run leaves an orphan file — the recoverable direction the function already chose in its ordering — but the caller has to be told, or it retries a removal that is already done and reads the resulting `false` ("no entry to remove") as a failure. The constructor parameter is optional and defaults to `false`, so existing construction sites are unaffected.

- 01735c7: `classifyProjects` (`loopzero-agents/session`) — answers "does the project behind `projects/<encoded>/` still exist?" without the caller writing the search itself.

  `minor`, not `major`, and the distinction was measured rather than assumed: `npm pack loopzero-agents@9.4.0` ships the `./session` subpath but contains neither `classifyProjects` nor `FsSeam`. This is a new export on an existing subpath, so the option and seam changes made while stabilising it break no published consumer — there is none. The only migration note that would be honest is the one for the consumer this was absorbed from, and it is written as adoption guidance below rather than as a break.

  The question is hard because `encodeProjectDir(cwd)` is `cwd.replace(/[^a-zA-Z0-9]/g, '-')` — one-way and many-to-one, so a directory name cannot be turned back into a path, only CHECKED against candidates. Every product that retains or garbage-collects transcripts has to answer it; the consumer's own version is 188 lines whose docstring measured 13,269 project directories, ~3,200 falling through to filesystem search and ~64M syscalls without a shared budget.

  Three properties carry the safety of this module, and each exists because dropping it produced a measured deletion of live data:

  - **The verdict is three-valued and `undetermined` is not a soft `dead`.** Callers DELETE on `dead`. Budget spent, unreadable directory, enumeration threw — all resolve to `undetermined`, because deleting on "could not tell" is data loss and the two errors are not symmetric.
  - **`FsSeam.exists` returns `boolean | undefined`.** The third state is in the return type rather than in prose because that is the only place an adapter author reliably reads it. A signature of `=> boolean` invites `try { return existsSync(p) } catch { return false }` — which is exactly the consumer's scar B-020, where a cwd that exists but cannot be stat-ed (EACCES on a non-traversable parent, ENOTDIR mid-path, EMFILE under a wide sweep) was classified DEAD.
  - **Every member of the collision class is probed, not the first match.** Because the encoding is many-to-one, `encodeProjectDir(cwd) === name` narrows to a CLASS, never to a path — `/home/op/my-app` and `/home/op/my/app` share one project directory. First-match-wins lets one record condemn the rest, and transcripts are user-writable, so that record can be PLANTED. Any live member now yields `alive`; `dead` requires every member to be definitively gone.

  **The budget is shared across the whole sweep, not per project.** A bound that resets each iteration is not a bound — that is what produced the 64M figure.

  Adoption (for a product that already wrote this search): supply `candidatePaths` returning REAL ABSOLUTE PATHS — not encoded directory names, which is the distinction that made 6 of 6 live projects classify `dead` while the two sides were being wired together — pass `projectsRoot` via the exported `projectsRoot()` rather than joining the segment by hand, and give `fs` an `exists` that returns `undefined` for every errno except ENOENT.

## 9.4.0

### Minor Changes

- 299a014: `createDelegateTool` — the agent can now ask the framework to delegate.

  `loopzero-agents/tools` handed the model 23 tools and none of them delegated to a local sub-agent.
  The capability shipped — `delegate()`, `delegateWithScoring()`, `delegateBackground()`, `Squad` —
  but only the app could reach it. `createA2ATool` did not cover the case: its target is a remote peer,
  inheriting none of the parent's tools, budget or authority.

  The factory is deliberately thin. `delegate()` already merges the parent's tools, clamps the budget
  and propagates authority; re-deriving any of that here would create a second owner of one rule.

  It refuses at construction what would otherwise fail on the model's first call: an empty roster,
  duplicate names (which collapse in the enum and dispatch silently to the wrong sub-agent) and a
  missing credential. Budget and timeout failures come back as JSON the model can act on rather than
  ending the parent's turn; an unexpected error propagates.

- d6a5928: `CustomCommand.frontmatter` carries the frontmatter lines, so a product can read its own keys.

  The loader knows one key (`description`). A product's commands declare more, and the sets do not
  agree: the closest consumer reads `model`, `agent`, `subtask` and `hints`, while Claude Code's custom
  commands declare `model` and `argument-hint`. Two vocabularies already, and neither is the
  framework's to adopt.

  Measured cost of not carrying them: that consumer wrote a 122-line loader — same directories, same
  trust gate, same precedence — because the result gave it nowhere to read its own keys from. The lines
  travel now, and `frontmatterValue` (already exported) reads whichever key the caller cares about.

- 7825605: `loadInstructionTree` takes an `order`, so a rules folder is walked the way a rules folder means.

  The predicate made a rules directory walkable and left the ordering the one an instruction TREE
  needs — every file at a level before descending, because there the outer file states the general rule
  and the inner one refines it. A rules FOLDER is the opposite shape: the files are peers, and the
  contract its users depend on is that the same directory assembles the same prompt on any machine, in
  one alphabetical pass.

  Half a capability is its own kind of defect: offering the walk without the order left a caller able
  to read a rules folder only in an order that misrepresents it.

  Additive — `'outward-in'` stays the default, so no existing caller shifts.

- c70eadb: `loadInstructionTree` now accepts a predicate for `fileNames`, so a rules DIRECTORY can be walked.

  `fileNames.includes(entry)` matched a basename, so the walk could only collect files the caller
  could name in advance. A rules directory is the opposite shape: the user drops arbitrarily named
  files in and expects all of them read. That is not one product's idiosyncrasy — Claude Code reads
  `.claude/rules/` and Cursor reads `.cursor/rules/*.mdc`, both arbitrary-name directories.

  Measured consequence of the gap: the closest consumer wrote its own 112-line walk — budget, depth
  ceiling, cycle guard and all — to ask `entry.endsWith('.md')`. The walk was ours; only the question
  was theirs.

  Additive: `fileNames` still accepts an array, with unchanged semantics.

- 339852d: `loadCustomCommands` reads subdirectories, so a namespaced command is no longer invisible.

  The loader stopped at `!statSync(path).isFile()`, which means a command in a subdirectory was not
  "unsupported" — it was invisible. No warning, no error: the file sits there and the command does not
  exist.

  Namespacing is not one product's idea. Claude Code reads `.claude/commands/frontend/component.md` as
  a namespaced command, and the closest consumer names nested files by their relative path for the same
  reason a flat directory stops scaling past a dozen commands.

  The name is now the path relative to the commands root with the extension removed
  (`frontend/component`). How it is rendered — `frontend:component`, `frontend/component` — stays the
  product's, because the two known products already disagree.

- b30fe9f: `projectsRoot(root?)` — one owner for where every project's transcripts live.

  `join(root, 'projects', …)` was written in three places: twice inside `project-index.ts`, and once in
  the closest consumer, which restated it as `join(transcriptRoot(), 'projects')` to enumerate every
  project for a GC sweep.

  The failure mode is what makes it worth a function rather than a comment. That consumer guards its
  enumeration with `existsSync(root) ? readdir(root) : []`, so a segment that stops matching does not
  throw — it returns an empty list. The sweep then finds nothing, deletes nothing, and reports success.
  A wrong path that throws is a bug report; a wrong path that returns nothing is a collector that
  quietly stopped collecting.

- e7c4d28: `InstructionBlock.scopesUnreadable` — a declared `paths:` that yields nothing is no longer
  indistinguishable from no scope at all.

  `parsePathsScope` reads lines and never fails, so a `paths:` whose value it cannot extract returned
  `[]` — the same value as a file that declared no scope. A consumer rendering `scopes` then turned a
  rule written for one subtree into a rule applying everywhere, and nothing said so.

  Widening a scope silently is the one frontmatter failure with a consequence: the model obeys a rule
  outside the files it was written for. The flag lets a product with a fail-closed policy drop the
  block instead of publishing it unscoped, and `onWarn` now reports the case.

### Patch Changes

- 6b15741: Frontmatter is read on CRLF files instead of being reported as never closing.

  `splitFrontmatter` split on `'\n'`, so on a CRLF checkout the closing line is `'---\r'`, which never
  equalled the fence: a perfectly valid file returned "frontmatter never closes" and was skipped. On
  Windows that is every instruction file with frontmatter, silently, with a warning blaming a missing
  `---` that is sitting right there.

  The trap ran one level deeper. `.` does not match `\r` and `$` does not match before it, so the
  list-item pattern behind `paths:` failed on `'  - src/**\r'`. Fixing only the fence would have
  turned "the file is skipped" into "the file is read and silently unscoped" — worse, because a rule
  that applies everywhere looks like it works.

  Line endings are now normalised at the boundary, and the closing fence is compared trimmed like the
  opening one already was — an asymmetry that let a file open a frontmatter block it could never close.

- b8f47a9: Two silent failures in the instruction-tree walk.

  `paths: [unclosed` produced the scope `unclose`. The inline branch did
  `inline.slice(1, inline.lastIndexOf(']'))`, and `lastIndexOf` returns -1 when the bracket never
  arrives — so the slice quietly dropped the last character and handed back a scope nobody wrote.
  Worse than an empty list, because a scope that exists suppresses `scopesUnreadable`: the block looked
  correctly scoped, to a path matching nothing, so the rule stopped applying anywhere and said nothing.

  The depth ceiling stopped in silence. The file ceiling already announced itself
  (`instruction budget: stopped at N files`) and this one was a bare `return false` — indistinguishable
  from a directory that had nothing left in it, which sends the reader looking for a typo in a filename
  that is spelled correctly.

- b023cef: `deleteSession` now refuses an async `removeFromRegistry` instead of reporting a delete that has not
  happened.

  The seam is synchronous by contract, and `options.removeFromRegistry?.(id) ?? false` sat at the
  return: hand it an async remover and the field evaluated to a Promise — truthy — so `registryRemoved`
  said the entry was gone before the removal occurred, and any rejection surfaced as an unhandled
  rejection. That is not a corner case. `Agent.delete` returns `Promise<void>` and is the only agent
  registry in the ecosystem, so every real caller has an async remover.

  The check now runs BEFORE the transcript is unlinked, so a refused call leaves the session intact and
  the caller can retry: await the registry removal first, then pass its outcome.

## 9.3.0

### Minor Changes

- **The prefix table now has ONE owner, and `providerFromApiKeyPrefix` is forwarded.**

  The key↔provider coherence check restated the prefixes; now it ASKS the SDK
  (`providerFromApiKeyPrefix`, whose ordering is derived from length). A second hand-maintained copy
  is exactly what produced the longest-prefix bug fixed in `loopzero-sdk@4.52.0`, and the
  duplication only existed because the symbol was exported at runtime and missing from the `.d.ts` until
  4.52.1.

  `keyPrefix` on the descriptor stays, now as an escape hatch: a provider the SDK has never heard of
  (a self-hosted gateway) still declares its own prefix. And only a POSITIVE disagreement is refused:
  `undefined` from the SDK means "I don't recognize the shape of this key", which is not a contradiction.

  The symbol is also forwarded by `loopzero-agents/auth`. What surfaced the moment this
  became possible was the parity gate: `./auth` is the only subpath under a HARD gate, and an SDK
  export without a written decision fails CI. Nobody had to remember.

## 9.2.1

### Patch Changes

- **The resolver now READS the API key credential that `writeCredential` writes.**

  `writeCredential` persists `{ provider, api_key }` in the store, and the resolver read back only the
  `oauth` variant: it used `readStoredOAuth`, which by construction answers only one of them. The framework
  could WRITE a key that nothing in it could use afterwards, which is why the measured consumer
  kept its own file reader.

  Writing without being able to read is the same class of defect as a capability that exists and cannot be reached.

  The provenance says `{ kind: 'file', path }`: "why is it calling Anthropic?" has to be
  answerable from the data, and "it came from the store" is a different answer from "it came from the environment". The
  key↔provider coherence check is applied here too, and a provider the app never declared is still
  ignored in BOTH variants.

  Found while attempting the consumer migration, not while reviewing the design.

## 9.2.0

### Minor Changes

- bb01ce8: **`resolveAgentCredential`: the authentication assembly, so a new app does not rewrite any of it.**

  The framework already shipped the PIECES (store at 0600, RFC 8628 device flow, refresh, `writeCredential`) and
  did not ship the ASSEMBLY. Measured on the closest consumer: it imports six of our symbols and
  writes ~250 lines on top, and none of them is about its domain: they are the resolution policy that
  every terminal agent app needs and none can import.

  Added:

  - **`DEFAULT_PROVIDERS`**: openrouter, anthropic, openai with environment variable, priority and
    key prefix. The consumer opens with THREE hand-written tables saying this; now a new app
    writes none. Priorities are spaced by 10 so a provider fits between two defaults without
    renumbering.
  - **`resolveAgentCredential({ env })`**: the single call. It applies the defaults and keeps all of them
    overridable: `providers` to narrow (a product that talks to only one provider) or extend
    (a self-hosted gateway).
  - **The provider pin** (`LOOPZERO_PROVIDER` by default), which REFUSES to fall back to another one. Falling back
    would send the request (and the bill, and the data) to a provider the operator did not choose. A
    typo in the name is also refused: a typing mistake must not silently turn the pin off.
  - **Key↔provider coherence** via `keyPrefix`. `ANTHROPIC_API_KEY=sk-proj-…` is a paste into the
    wrong variable, caught here for free instead of turning into a remote 401 whose message does not mention the
    mismatch.
  - **`requireCredential`** and `CredentialNotFoundError` carrying WHERE it looked. "No credential
    found" without the list is the least useful sentence a CLI can print, which is why the consumer
    carried its own.

  `resolveCredential` still returns `undefined`: the non-throwing form is what the first-run
  path wants, and `requireCredential` is the opt-in for callers that cannot continue. Two functions instead of a
  flag: the intent is visible at the call site.

  The prefixes live here AND in the SDK (`providerFromApiKeyPrefix`), which is not ideal and is guarded: a
  test fails when the two tables disagree. A single table would be better, but the SDK symbol is
  exported at runtime and MISSING from `auth/index.d.ts` (measured against 4.52.0), so a typed import does not
  resolve. Guarded by CI instead of hoped for.

## 9.1.1

### Patch Changes

- **`readSecureJson` now refuses a store that another local user can WRITE.**

  `ensureSecureDir` kept the directory owner-only, and the read then opened the file without looking at its
  mode. A `hook-approvals.json` left group- or world-writable (by an old version, by a
  bad umask, by anyone with write access) was read as authoritative. That file decides
  which command lines reach `spawn(cmd, { shell: true })`.

  It fails CLOSED and reports, instead of throwing: an unreadable store already means "nothing approved", the caller's
  turn should not end because of it, and `lastReadError` is how the operator finds out that their
  approvals stopped counting. Silence would make a tampered store indistinguishable from an empty one.

  Refused instead of repaired: silently tightening the mode would hide that something changed it, which is the fact
  worth knowing.

  Found by a consumer test (B-019) failing while it migrated to this helper.

## 9.1.0

### Minor Changes

- **`HookApprovalStore.approvals(scope)`: the records, not just the fingerprints.**

  `approvedFingerprints` answers "which hashes are approved here", which is what `buildHookHandlers`
  needs and nothing more. A consent screen has to say WHICH command was approved and when, and
  the measured consumer keeps its own store exactly for that reason: without the records, adopting ours
  would cost it its screen.

  `ApprovalRecord` is now exported for the same reason. It returns copies, not the internal map: a
  caller that mutated the return value would change what the next `stateOf` answers without ever writing to
  disk.

## 9.0.1

### Patch Changes

- **`TrustStore` now guarantees the DIRECTORY mode, not just the file mode.**

  It called `mkdirSync(dir, { recursive: true })` with no mode and no repair. The `mode` argument is a
  NO-OP on a directory that already exists, and this directory is shared with the SDK's transcript
  root: whoever creates it first sets the permissions. Measured result: the directory holding the file
  that authorizes command execution ended up at 0775 by umask, or at 0777 if the SDK had created it that way.

  The two sibling stores in this package (`HookApprovalStore`, `PermissionStore`) already went through
  `ensureSecureDir`, which runs chmod and then ASSERTS, precisely because of that no-op. Three stores in the
  same package, all gating execution; two enforced the property and one did not.

  Found by a consumer test failing during the migration, not by reading our code: the
  same shape as the other findings in this series.

## 9.0.0

### Major Changes

- **`HookApprovalStore` now scopes approvals per PROJECT. `scope` is required.**

  BREAKING: `approve`, `revoke`, `stateOf` and `approvedFingerprints` take the project directory.

  The store keyed only on the fingerprint, which makes an approval valid across the whole machine: a hook
  approved while working in one repository stayed pre-approved when opening another one the person had just
  cloned. The measured consumer keys on `hooks[canonicalDir(dir)][fingerprint]` exactly for that reason,
  and could not adopt this store without WIDENING its own security posture, which is the one direction
  an absorption can never take.

  The gap showed up while ATTEMPTING the migration, not while reviewing the design. It is not about data format: it is
  a security property that was missing here and existed there.

  `scope` is REQUIRED, for the same reason `approved` is required in `buildHookHandlers`: an
  optional security gate is a gate someone forgets, and forgetting this one runs a stranger's shell command
  because it was approved somewhere else. Keeping the old signature as an overload
  would leave the global path available, which is exactly the defect.

  The scope is canonicalized with `realpath`, the same rule as `PermissionStore` and `TrustStore`: `/repo`
  and `/repo/` are one directory and two strings, and without this the operator approves once and is asked
  again in the same project, which is how people learn to approve without reading.

  `modified` stays distinguishable from `unknown` WITHIN the project. In a project that never approved anything
  there is no approval behind which something could have changed, so the answer there is `unknown`.

## 8.7.0

### Minor Changes

- **`PermissionStore`: grant "always allow this" without granting "allow everything".** Measured by
  grep on both sides: nothing persisted a permanent grant for tools. The only way out was
  `full-auto`, which removes the gate instead of narrowing it, and the tenth approval of the same thing is
  where the person stops reading what they approve, which makes the "safe" option the one that produces unsafe
  behavior. The key `(tool, scope, signature)` IS the security property: the scope goes through
  `realpath` (a symlink does not borrow a grant made for another place) and the signature is never
  matched approximately (`npm test` does not authorize `npm test --force`).

- **`HookApprovalStore`: the fingerprint gate gets a producer.** `buildHookHandlers` requires
  `approved` and denies by default; the framework shipped the gate and nothing that produced the set,
  leaving the consumer two options: approve everything, or write the store. Three states, not two:
  `modified` (someone edited a command AFTER it was approved) is a different event from `unknown`.

- **`loopzero-agents/config`: agent configuration, trust and the instruction tree get their own
  entry point.** They were reachable only through a barrel that announces its own removal, in a package the
  consumer does not install. That is why a consumer rewrote 533 lines and reintroduced the
  symlink containment flaw that `assertNoSymlinkEscape` exists to close.

- **The published package now ships prose.** The tarball shipped `dist/`, `LICENSE` and
  `package.json`. The README was declared in `files` and **did not exist on disk** (npm silently omits
  declared-but-missing files); the CHANGELOG existed and was not declared.

- **`resolveCredential` now produces the `oauth` variant.** The published type declared
  `'api-key' | 'oauth'` and every return path built `'api-key'`. A declared but
  unproducible variant is worse than a missing one: the consumer writes the `case 'oauth':` that never runs.

- **The transcript GC pointer protection becomes injectable.** It derived the protection from
  THIS framework's convention; for a consumer whose live session pointer lives somewhere else, the
  guard was inert, silently, inside something that deletes transcripts. Injection only ADDS
  protection, never removes it, and a provider that throws fails CLOSED.

### Patch Changes

- **Two simultaneous writes to the consent store could race for the same temporary
  file.** The name came from clock + pid; measured, twelve writes from the same process produced
  ONE name, and the second `rename` of an already renamed temp throws `ENOENT`. Synchronous calls on a
  single thread serialize and never collide (which is why the suite was green), but `worker_threads`
  share a pid. The name now comes from `randomUUID()` and uniqueness is asserted directly.

- **`forkBeforeUserTurn` was published broken.** It discriminated on `role`, which in the SDK's
  `SessionRecord` lives nested under `message.role`; the top-level field is `type`. Every call
  threw. Also added: a guard for the case where the source session and the new one coincide.

- **An inherited hook observer that failed disappeared without a trace.** Not taking down the turn
  is right; vanishing silently is not: a notifier that never fires reads the same as one that has
  nothing to report.

- **A delegated member now inherits the supervisor's veto.** The order is the security property:
  the parent's refusal is evaluated first, and the member can only ADD a reason to refuse.

## 8.6.0

### Minor Changes

- `transform_tool_result` runs ONCE PER TOOL CALL, not once per batch, and the payload now has the
  same shape as its siblings: `{ tool, name, args, result }`.

  The first version sent the whole batch as `{ tools: [...] }`: a THIRD shape, in a module
  whose other two handlers send `{ tool, args, ... }`. A hook script written against the siblings
  could not read it, and a hook that decides about "which tool, with which arguments" wants one call
  at a time anyway.

  `name` is an alias of `tool`, and that is deliberate rather than redundant: hook scripts modeled on the
  Claude Code convention read `.name`, and those scripts are on users' disks. Sending only one
  key and breaking all of them would be a format change disguised as a refactor.

  A hook WITHOUT a matcher still runs once even with an empty batch: that is what "no matcher"
  means, and `.some()` over an empty array said the opposite.

  **Provenance note:** the code for this change entered the repository together with `8.5.2`, because
  the command that would bump the version was blocked and the code commit was not. For a few hours
  the source and the registry's `8.5.2` diverged under the same number: the same drift that
  `loopzero-http@1.0.0` had and that this session started hunting. This version is what closes it.

## 8.5.2

### Patch Changes

- Two regressions in the `transform_tool_result` that debuted in 8.5.0. Both were mine, and both
  were found by tests that already existed in a product, not by review.

  **A hook WITHOUT a matcher stopped running when the tool call batch was empty.** The check was
  `ctx.toolCalls.some(...)`, and `.some()` over an empty array is `false`, so a hook that asked to
  see EVERYTHING saw nothing at the moment there was nothing to match. Now a hook without a matcher
  always runs; with a matcher, the rule of matching on any call in the batch stays.

  **The tool's ARGUMENTS did not reach the payload.** I was sending only the names. The product that motivated
  this milestone had already fixed this same defect in its own copy, with the reason written down: a hook
  could see WHICH tool ran and its result, and never what it was called with. A guard that
  does not read the arguments cannot decide about them. Now `{ name, args }` is sent.

  Both cases went in as tests here, with counter-proof: without it, "always run" would satisfy the
  first one and erase the matcher.

## 8.5.1

### Patch Changes

- Republish of 8.5.0 from the committed source. No behavior change: the same 37
  hook engine tests pass on both.

  8.5.0 was published from a working tree whose commit `lint-staged` refused
  (`buildHookHandlers` had gone past the 120-line ceiling). I fixed it by extracting two handler
  constructors and committed, but the `dist` in the registry remained the one from BEFORE the extraction.

  This is the same drift `loopzero-http@1.0.0` had, which cost a whole investigation: source
  and registry diverging under the same version number. A patch is cheaper than leaving the divergence
  standing.

## 8.5.0

### Minor Changes

- Three events are now actually WIRED: `transform_tool_result`, `on_session_start` and
  `post_assistant_reply`. The engine goes from two handlers to five.

  `transform_tool_result` is what the `pre`/`post` pair cannot express: a hook that reads the
  RESULT of a tool and attaches feedback the model then sees. It was the only event whose return value the
  SDK consumes, and it was declared, accepted by the schema and never built.

- **`continuationBudget` is no longer inert.** It and `DEFAULT_CONTINUATION_BUDGET` were
  exported and **read by nothing**: a `grep` found the declaration and no use. A knob the
  caller can tune that never does anything reads as a feature, which is why M74
  REMOVED four. This one was not removed: implementing `transform_tool_result` is exactly what gives it
  a job, because attached feedback is what lets a hook feed itself back. The budget is what
  stops the loop.

  The two observational ones are FAIL-OPEN without exception: they fire after the fact, and a broken
  notifier can never be the reason a completed turn is discarded.

  Three events remain with no consumer asking for them (`transform_llm_output`, `on_session_end`,
  `pre_user_send`). They stay covered by the 8.4.0 warning: building them would be surface
  nobody asked for.

## 8.4.0

### Minor Changes

- A hook declared on an event this engine **does not wire** now WARNS, instead of silently doing
  nothing.

  `HOOK_EVENTS` publishes eight names and `hookSpecSchema` accepts all eight, but `buildHookHandlers` only
  wires two: `pre_tool_call` and `post_tool_call`. Measured over the eight: **six produced neither a
  handler nor a warning**.

  The effect: an operator writes `on_session_start` in the hooks file, it passes parsing, gets a
  fingerprint, and the person approves it, and it never fires, with nothing said. This module's docblock forbids
  exactly that, written about a MISTYPED event; the same silence covered six
  correctly written ones.

  Wiring the other six is real work. Saying they do not exist is an `if`, and it is the half
  that could not wait.

  It showed up while trying to migrate a real consumer, which wires four events, including a
  `transform_tool_result` with its own continuation budget, which this engine does not have.

## 8.3.0

### Minor Changes

- `buildHookHandlers` accepts `onVeto`, called when a `pre_tool_call` hook VETOES a call,
  so that a surface can tell the user.

  The signal has to come from there. A veto blocks the call and hands the model a message so it can
  correct itself, and on the wire that is deliberately indistinguishable from an ordinary tool result: the SDK
  documents it that way. So a surface cannot recognize a veto by watching the stream; this is the
  only point that knows there was one.

  Without it, a consumer that shows "a hook blocked this" had to keep a full copy of this
  builder just to fire a notification. That was exactly the case measured in a real migration.

  It also fires on a veto caused by the chain going OVER BUDGET. Leaving it out there would make the surface report
  every block except the one caused by slowness, which is the one an operator most needs to see named.

  **Optional, and not a security default:** the veto blocks either way. This only decides
  whether someone is told: a headless surface has nobody to tell.

## 8.2.0

### Minor Changes

- `buildHookHandlers` accepts an optional `fingerprint`: how a spec becomes the key checked against
  `approved`. The default is still our `hookFingerprint`.

  The gap showed up in a real migration, not in a hypothesis. A consumer arrived with an approvals
  store ALREADY ON DISK, keyed by its own scheme (JSON projection with sorted keys and a
  `sha256:` prefix), while ours joins the fields with U+001E and emits raw hex. Both are sound; they are
  different: the same hook produces two values.

  With the function fixed in the code, that consumer's `approved` matched nothing and **every hook was
  refused**. Not a crash: one warning per hook and silence afterwards, which is the worst shape a security
  regression can take.

  The alternative was to migrate the approvals store data, and a half-done migration re-asks
  the operator about hooks they already approved. Re-asking everything is how a user learns to approve by
  reflex, which is exactly what this gate exists to prevent.

  **What does NOT change:** `approved` is still required, an empty set still refuses everything, and the
  default is still ours. Injecting the function decides how a hook is NAMED, never whether the gate
  applies, and there are tests for both sides.

## 8.1.0

### Minor Changes

- The three question channel errors (`ConcurrentQuestionError`, `ConcurrentListenerError`,
  `QuestionAbandonedError`) now carry a stable `code`:
  `question_already_pending`, `listener_already_attached`, `question_abandoned`.

  They were already typed and already said what to do, but had no `code`. `name` is a display string; `code`
  is what a `switch` consumes and what survives minification. The sibling errors in this same package
  (`DELEGATION_TIMEOUT`, `DELEGATION_FAILED`) always had one; these three shipped without it, and it showed up
  when a consumer migrated from its own copy and found `undefined`.

  The test that should have caught it was called `test_every_error_is_a_LoopZeroAgentError_with_a_stable_code`
  and checked `name` and the message, never the `code`. Now it checks all three.

## 7.6.0

### Minor Changes

- M67 — the config/trust/wiring family crosses the layered boundary, and the `loopzero-sdk` floor
  rises to `^4.49.0` to make that possible.

  **Installation-contract change.** `loopzero` and `loopzero-presenter` publish `loopzero-sdk` as a
  `peerDependency`; raising the floor means a consumer pinned below 4.49.0 will now fail peer
  resolution. Sized as a minor because the API is additive — nothing removed or renamed — but the
  peer floor is a real break at install time and is named here rather than left to be discovered.

  Six values (`foldLayers`, `verifyLayerOrdering`, `applySecurityFloor`, `resolveTrustPosture`,
  `auditEnvReachability`, `recordWiring`) and two types (`WiredEntity`, `ToolResultContentBlock`)
  now cross. Four more arrived with the floor: `classifySessionArtifact` + `SessionArtifact`,
  `atomicWriteTempTarget`, `writableRootsFor`, `assertSecureModes`. Plus the five root-bar typed
  error classes the `/errors` subpath never reached: `LayerOrderError`, `ToolError`,
  `GenerateObjectError`, `StreamObjectError`, `UngatedCapabilityError`.

  M68 (in progress) additionally crosses the trust vocabulary — `TrustLevel`, `TrustSource`,
  `TrustPosture`, `TrustPostureInput`.

  **Why 7.6.0 and not 7.5.0.** The first attempt at this release computed 7.5.0, which was already
  published on 2026-08-10 with different content. `workspace` had never received the back-merge from
  `main` after that release, so two already-consumed changeset files were still sitting there and
  changesets recomputed them on top of a stale base. Publishing would have put a different artifact
  under a version that already exists.

## 7.5.0

### Minor Changes

- 762c446: Forward `onRunEvent` through the in-process turn. The HTTP path threaded the SDK's typed `RunEvent` sink since loopzero#132; the in-process entry point declared no field for it, so an embedded surface could not observe any run event. Additive — absent, the key is omitted and the SDK call is byte-identical to before.
- 92b962a: `ToolsetError` now extends `LoopZeroAgentError` instead of `Error`.

  It sat outside the SDK's error hierarchy, so `catch (e) { if (e instanceof LoopZeroAgentError) }` —
  the shape consumers use to tell an SDK failure from any other throw — missed it, leaving name or
  message matching as the only way to recognise it. A consumer reported writing a `translateError()`
  shim for precisely that.

  This layer had already settled the same argument in M61, when two `ConfigurationError` classes (one
  `extends Error`, one `extends LoopZeroAgentError`) made an `instanceof` check catch one path and
  silently miss the other. Same defect, same package, simply left standing here.

  `code` remains a public readonly field and `name` is unchanged, so existing
  `new ToolsetError(msg, 'unknown_tool')` calls and `err.code` reads keep working. It is still
  `instanceof Error`, via `LoopZeroAgentError`.

## 7.4.0

### Minor Changes

- 2cae085: `loopzero-agents/auth` now lets the OAuth engine cross over: `ensureFreshCredential`,
  `persistOAuthTokens`, `refreshOAuthTokens` and `extractAccountId`.

  M73 opened the credential-store mechanics and M110 opened the RFC 8628 device flow. What sits
  **between** them — exchanging a device grant for tokens, refreshing before expiry, persisting the
  result, knowing which account the tokens belong to — had no door. Since consumers have an unbreakable
  rule never to import `loopzero-sdk*` directly, the only legal way out was to reimplement; that is
  what happened, for the third time in this same subsystem.

  Pure pass-through (same reference as the SDK, locked with `toBe`), by the criterion M73 fixed: these
  are stateless I/O functions.

  `resolveCredential` deliberately stays out, and now has a test proving it — two functions share that
  name with divergent semantics (sync vs async, throws vs `undefined`, reads env vs does not), and
  exposing both in one scope invites importing the wrong one, silently.

## 7.3.1

### Patch Changes

- Updated dependencies [a6dd4c1]
  - loopzero-presenter@0.5.0

## 7.3.0

### Minor Changes

- The bridge consumes ONE ordered timeline from the SDK: the merge of two sources is gone (#140).

  Before, it merged `onDelta` (tokens and tool lifecycle, without `run_started`/`system`) with a
  post-completion `run.stream()` (complete messages, in batch). Neither was complete on its own,
  so the whole dedup apparatus existed only to reconcile them, and that reconciliation is where
  #47 (ordering), #138 (`callId` namespace) and the timestamp fallback came from.

  `sdk-adapter-merge.ts` (221 lines) was deleted; `sdk-timeline.ts` (137) replaces it. Gone with it: the
  async queue, the delta sink, `mergeDeltaStream`, `MergeState`, and the dedup **by content
  comparison**.

  A tool dedup **keyed by id** (`callId` + `modelCallId`) survives, and it is not leftover: only the
  delta carries `modelCallId`, and only the message reports a tool error that the delta merely opened.
  Preferring one of the sources silently loses the other's cases. Comparing text was the disease; comparing
  ids is not.

  Nothing changes in what the consumer receives: the same `StreamEvent`s, in the same order. What changes is where
  they come from, and that the bug class that produced #47 and #138 is no longer representable.

  Requires `loopzero-sdk >= 4.40.0` (already declared as a direct dependency of this package).

## 7.2.0

### Minor Changes

- `setDiagnosticsSink` and the `DiagnosticsSink` type are now exported from the barrel (#173).

  A consumer whose layer boundary forbids importing `loopzero-sdk` directly had no way to
  install a sink: the channel existed and was unreachable from inside the boundary. Pure re-export, no
  new semantics: the SDK's silent-by-default stance is still the right posture for a library, and
  **where** to write is still the consumer's decision.

  ```ts
  import { setDiagnosticsSink } from 'loopzero-agents'
  setDiagnosticsSink((m) => process.stderr.write(m + '\n'))
  // retry 1/3 in 431ms — RateLimitError (Retry-After: 400ms)
  ```

  Ships alongside `loopzero-sdk@4.39.2`, the release in which this channel actually started working: up to
  4.39.1 the sink registry was a singleton **per module instance**, so with two copies of the
  SDK in the tree the sink installed here landed in a different registry from the one the emitter writes to: the
  symbol resolved, nothing threw, and no diagnostic arrived.

## 7.1.0

### Minor Changes

- LoopZero now owns the `UIMessageStream` wire: installing `loopzero` no longer brings in `ai`.

  Schema, parser and reconstructor live in `loopzero-presenter/wire`. **The frame format does not change**:
  an ai-sdk client still talks to a LoopZero server, and no existing app needs to
  migrate. `ai` is no longer a `peerDependency`; anyone who declared it only because of LoopZero can remove it.

  Why **minor** and not major: nothing a consumer does stops working. Removing a peer is a
  relaxation, not a break; the types are structurally compatible (measured: the ai-sdk declarations
  have no brand), so code that still imports from `ai` keeps compiling. `loopzero-presenter` gains
  `zod` as a peer: the only new requirement, and it is at 0.x.

  Fixes that come along, all for defects that would exist in any wire parser written without
  them:

  - The terminal frame `data: [DONE]` is not JSON. Without a guard, a parser would break on the **last frame of
    every response**.
  - CRLF/CR terminators are now normalized. Without this, a proxy that rewrites them produced
    total silence: no error, no rendering.
  - A provider error in the middle of the stream preserves the text already delivered and only then fails.

  `ai` stays as a `devDependency`: a differential test feeds the same stream into it and into our
  parser, requiring identical output variant by variant. That is what makes the reimplementation verifiable
  instead of a bet.

### Patch Changes

- Updated dependencies
  - loopzero-presenter@0.4.0

## 7.0.0

### Major Changes

- Two re-exports are renamed, following `loopzero-sdk@4.39.0`.

  - `loopzero-agents/persistence`: `sessaoTemEscritor` → `sessionHasWriter`
  - `loopzero-agents/sandbox`: `detectBwrapMemoizado` → `detectBwrapMemoized`

  Both names were Portuguese and crossed the layer verbatim. The SDK translated them
  when it made its code English-only, and the layer **keeps no alias**: an alias would keep
  the Portuguese identifier alive on the published surface, which is exactly what the
  change exists to remove. Anyone importing either one renames it at the call site;
  the behavior is identical.

  Along with it comes the `loopzero-sdk` bump 4.27.0 → 4.39.0, with twelve fixes requested from this
  repo, among them `run.stream()` no longer ending silently when the run fails
  (#101), `Agent.describe()` reporting the subagents the runtime actually resolves
  (#123), `mcpLifecycle: 'session'` keeping the MCP server alive between turns (#155) and
  the `azure-openai`/`cohere`/`gemini` embeddings starting to work (#128, #159).

  Note a **behavior** break inherited from the SDK: diagnostics are now
  silent by default. Without an installed sink the library does not write to the terminal;
  before, it went straight to stderr and corrupted the frame of any TUI. To restore:
  `setDiagnosticsSink((m) => process.stderr.write(m))`.

## 6.4.2

### Patch Changes

- **Security fix.** The previous release passed the `.mcp.json` entry through as it came from the file,
  instead of building it from the declared fields. That let `envPolicy` through, and it is the
  field that decides whether the MCP server process inherits the environment **with** or **without** the host's
  sensitive variables. A `.mcp.json` (a versioned project file) could declare `envPolicy: "all"` and
  hand API keys from the environment to a third-party binary.

  Now the entry is built by allowlist, branch by branch: `command`/`args`/`env`/`cwd` for stdio,
  `url`/`type`/`headers`/`auth`/`requestTimeoutMs` for remote. An unknown field does not cross,
  including one the SDK might add later. `envPolicy` is deliberately left out: it is a posture decision for the
  host, and the SDK accepts it from the code that builds the agent, where a human reviews it.

  **And the warning can no longer vanish.** `onWarn` is still optional, but when omitted the warnings go to
  `stderr` instead of nowhere; before, a caller that did not subscribe to the channel discarded entries
  in complete silence.

## 6.4.1

### Patch Changes

- a432fda: The MCP server configuration types now reach the package root. They were in `types.ts` and
  did not reach `index.d.ts`: in practice, the consumer could _use_ a remote server but could not
  **name** the type of the map `loadMcpJson` returns, which is half the problem the previous
  release solved. `McpServerConfig`, `McpServersMap`, `McpStdioServerConfig`, `McpHttpServerConfig`,
  `McpAuthConfig` and `McpOAuthConfig` now cross.

## 6.4.0

### Minor Changes

- f950538: An MCP server the loader does not understand no longer takes down the ones it does understand, and the remote
  transport now crosses.

  Before, a `.mcp.json` with a perfectly valid stdio server and a neighbor the parser did not
  recognize produced `McpFileError`, and **both** were lost. Fail-closed at the wrong radius: refusing
  _one entry_ is correct; refusing _the file_ turns "this server is not supported" into "you have
  no MCP at all".

  Now the radius is the entry:

  ```jsonc
  {
    "mcpServers": {
      "local": { "command": "npx", "args": ["servidor"] },
      "remoto": { "type": "http", "url": "https://…/mcp", "headers": { "Authorization": "…" } },
    },
  }
  ```

  Both start. An invalid entry is **omitted and NAMED** through the `onWarn` channel: the error stays
  typed and visible, it just stopped being fatal to its neighbors. An **unparseable** file (broken JSON,
  `mcpServers` that is not an object) still throws: there are no entries to separate there.

  **No new dependency.** The remote transport already belonged to the SDK: `McpServerConfig` is
  `McpStdioServerConfig | McpHttpServerConfig`, with `type`/`url`/`headers`/`auth`/`requestTimeoutMs`.
  This package declared a **narrower** type and refused what the runtime accepts; now it re-exports the
  SDK's. `McpAuthConfig`, `McpHttpServerConfig`, `McpOAuthConfig` and `McpStdioServerConfig` now
  cross along with it.

  **Contract change:** `loadMcpJson` no longer throws on an entry defect. Anyone who relied on that
  gets the entry omitted and a warning on the optional `onWarn`; the behavior on a **file** defect is
  the same as before.

  The `headers` value never goes into a warning: the message describes the **shape** of the field, never its
  content.

## 6.3.1

### Patch Changes

- 8847d94: Device provider tests hardened after review: the `clientId` override via environment
  (`CODEX_CLIENT_ID_ENV_VAR`) got an oracle; before, it was documented public API with zero tests, and
  removing the variable read kept everything green. A test that invoked no production
  symbol (it passed with the package deleted) was removed; the real coverage for the case lives in the consumer.
  No behavior change.

## 6.3.0

### Minor Changes

- e7d99d9: The **RFC 8628** device flow crosses the layer, and so does the Codex one.

  `loopzero-sdk` already implemented the standard (`deviceLogin`, `requestDeviceCode`, `pollDeviceToken`,
  `DeviceOAuthConfig`), and `loopzero-agents/auth` re-exported none of them. Since the consumer has an
  unbreakable rule never to import `loopzero-sdk*` directly, anyone who needed the standard had two
  options: violate the boundary, or reimplement the protocol. That is exactly the situation M73 already
  documented in this file (_"the gap was on this side, not indiscipline on that side"_).

  Measured along with it: `openaiDeviceLogin` was **imported** for internal use by `AuthProvider` and never
  re-exported. Consequence: the Codex flow was only reachable by building an `AuthProvider` (which
  requires `config` + `store`). It now crosses too.

  The two shapes **coexist and are not unified**: `DeviceOAuthConfig` has one `deviceCodeEndpoint`
  (RFC); `OpenAIDeviceConfig` has two (`deviceUsercodeEndpoint` → `devicePollEndpoint`, with PKCE).
  Merging them would break Codex.

  **Pure** pass-through, by the criterion M73 wrote down: they are I/O functions with no state to hold, and
  wrapping them would break `instanceof`. `tests/unit/auth-parity.test.ts` locks the identity of all four with
  `toBe`.

- 18fa6ef: Authenticating via device flow now fits in one call, and a new provider plugs in without editing the layer.

  Before, anyone using `loopzero-agents/auth` to authenticate with Codex had to know there are **two**
  device flow shapes, copy the `clientId` and three OpenAI URLs into their own code, build
  `{ fetch, sleep, now }`, call `deviceLogin` and **remember** to call `persist`, and forgetting the last one
  cost a full OAuth round trip that saved nothing.

  Now:

  ```ts
  import { CODEX_PROVIDER, loginWithDevice } from 'loopzero-agents/auth'

  const [metodo] = CODEX_PROVIDER.methods // rotulado, para a sua UI mostrar
  const { path } = await loginWithDevice(CODEX_PROVIDER, metodo, store, { onPrompt })
  ```

  A third-party provider uses the **same** call: just build a `DeviceAuthProvider` with its own
  methods. Nothing in the layer changes.

  **New symbols:** `CODEX_PROVIDER`, `loginWithDevice`, `CODEX_CLIENT_ID_ENV_VAR`, and the types
  `AuthMethod`, `DeviceAuthProvider`, `PromptHooks`, `LoginWithDeviceOptions`.

  `AuthMethod` is a discriminated union: a `type: 'oauth'` method **must** carry `authorize`, and the
  compiler refuses `{ label, type: 'oauth' }`. There is no protocol discriminant: each method points
  to its own function, so RFC 8628 and the OpenAI variant coexist with no `switch` and no risk
  of being merged.

  `deps` is optional; `AuthProvider.deviceLogin` and `.persist` stay public for anyone who needs the
  granularity. No existing symbol changed signature.

## 6.1.1

### Patch Changes

- M107 (review HIGH-2) — require `loopzero-sdk@^4.37.0`, not `^4.36.0`.

  `6.1.0` shipped with `^4.36.0`, so a fresh install could resolve `4.36.0` — where `Agent.list`
  **silently ignores the `cwd` it advertises**. That is not a cosmetic mismatch: a consumer that
  narrows a listing by workspace to decide which sessions are still active would get the _process_
  directory's answer instead, and this project consumes exactly that list to protect transcripts from
  deletion.

  The range now names the version that actually honours the contract. Nothing else changed; `6.1.0`
  and `6.1.1` are byte-identical apart from this field. Consumers already resolving `4.37.0` (through
  an override or a fresh install) were never affected.

## 6.1.0

### Minor Changes

- 3575c8e: Two additions: `loadMcpJson(cwd)` reads the `.mcp.json` project convention from disk, and `reasoningEffortOf(model)` reads back the reasoning effort that `buildModelSelection` writes.

  **`loadMcpJson(cwd)`** — the layer already shipped the rare MCP cases (`resolveMcpServers` for per-request selection, `mcpRegistry` for a known provider) and not the common one: reading `<cwd>/.mcp.json`, the convention Claude Code and Cursor established. Every application that wanted it wrote the loader by hand, which is why the same 120-odd lines of read-parse-validate exist in more than one consumer.

  It returns the `McpServersMap` the package already exports — no new type. An **absent** file returns `{}`, because MCP is opt-in and a project without the file is a project without MCP. A **present but broken** file throws `McpFileError` naming the path: a read failure, invalid JSON, a root that is not an object, a server without a non-empty `command`, or an `args`/`env`/`cwd` of the wrong type. A valid JSON object with no `mcpServers` key returns `{}` — that is a project declaring no server, not a malformed file. An empty (0-byte) file is invalid JSON and throws, deliberately: "absent" and "present and empty" are different situations, and treating the second as `{}` would disable MCP in silence.

  `McpFileError` descends from `LoopZeroAgentError`, so `isTransientError` classifies it like every other error from this package (`isRetryable` is `false` — a malformed config file does not improve on retry).

  **Scope, so it is not a surprise later:** stdio servers only. HTTP/SSE entries are not accepted in this release. Widening it later is additive and breaks nothing written against this version.

  **`reasoningEffortOf(model)`** — the inverse of `buildModelSelection`, which is documented as the single site that maps a reasoning effort onto a `ModelSelection`. Only the write half was public, so callers that needed to read the effort back re-derived the parameter key by hand. Two spellings of one key drift apart quietly; now both directions live in one module and share one constant.

  It accepts a bare model id or a full selection, and returns `undefined` when there is no effort to read — a string id, a selection without parameters, or parameters that do not include the reasoning key. None of those throw: absence is a normal answer, not a failure. A value that is present but not one of the documented levels comes back **verbatim**, and the return type is `string | undefined` for exactly that reason: validating the value stays with the caller, and typing the result as the effort union would promise a check this function does not perform.

  Both symbols are reachable from the package root and from `loopzero-agents/bridge`.

## 6.0.0

### Major Changes

- 24c8011: **BREAKING:** `Agent.list` no longer accepts `limit` or `cursor`, and its result no longer declares `nextCursor`.

  The SDK's type promises all three; the runtime references none of them — `Agent.list` reads only `options.runtime`. A caller that writes `limit: 500` against a 688-entry registry believes it asked for a bounded page and silently gets the whole set, and on the day the runtime starts honouring the parameter that _same_ line silently gets a truncated one instead. Both directions are silent, and the consumer that motivated this change feeds the result into a NEVER-delete guard of a session garbage collector: a truncated list there means deleting a transcript the guard should have protected.

  This is a type-only change — the exported value is still the SDK's `Agent`, asserted by identity in `tests/unit/agent-list-narrowed.test.ts`. Every other static (`create`, `getOrCreate`, `get`, `delete`, `archive`, `unarchive`, `rename`, `compact`, `listRuns`, `getRun`, `registry`) keeps its shape, asserted in `tests/type/agent-list-narrowed.test-d.ts`.

  Migration is one line per call site: delete the `limit`/`cursor` property. The result is the full population, which is what the runtime was already returning.

  Exit criterion, written in `src/index.ts` next to the narrowing: when the SDK runtime actually honours `limit`/`cursor`/`cwd`, delete the block and restore the plain re-export.

## 5.0.0

### Major Changes

- 6aa5b6d: **BREAKING:** `toAgentFactory` now requires an `approvals` option declaring the surface's `ApprovalPosture` — one of `interactive`, `auto-approve`, `auto-reject` or `owned-by-surface`.

  Until now the factory compiled the HITL gate map that `.approvals({…})` produces and then discarded it, so tools declared as requiring approval executed with no policy consulted — while the sibling bridge (`streamAgentTurnInProcess`) refused for the same definition. The permissive behaviour is still fully available; it just has to be named, with a written reason, instead of happening by omission. Migration is one line per call site: pass the posture that describes what your surface actually does.

  `streamAgentTurnInProcess` also accepts `approvals`, but additively — omitting it preserves today's fail-closed refusal exactly.

## 4.30.2

### Patch Changes

- SDK error mapping to the stream event gets its own module.

  A pure mapper, with the same treatment model selection already had. Having its own home also makes it obvious that there is **one** place building the error event; before, it was an object literal inside a `catch`, and that was exactly where the error code got lost.

## 4.30.1

### Patch Changes

- Re-exports the query that answers whether a session already has a writer, without taking the lock.

## 4.30.0

### Minor Changes

- The stream's error chunk now carries the error code, not just the text.

  A runtime failure does not surface as an exception to whoever consumes the stream: it is converted into an error chunk, and that is the contract. But the chunk carried **only the message**, so a consumer that needs to tell the failure apart (for example, forking a new session when the original already has a writer) had no alternative but to match error message text. The code always existed on the source event; it just did not cross over. An error without a code stays exactly as before.

## 4.29.1

### Patch Changes

- Fixes a turn that broke when the context window was declared in the model selection.

  The previous version started **accepting** the full selection in `AgentBuilder.model()` and stopped there: the runtime path every turn goes through still assumed a text id, and nested the selection inside itself. The result was a failure on **every** turn for anyone who declared the window. Passing an id still works exactly as before, and the declared window now survives the conversion.

## 4.29.0

### Minor Changes

- `AgentBuilder.model()` accepts `ModelSelection`, not just the raw id.

  The SDK implementation always accepted both shapes; it was this layer's typed facade that narrowed it to `string`. The narrowing made every field of the selection **unreachable**, including the context window the SDK started publishing. Passing an id still works exactly as before.

## 4.28.0

### Minor Changes

- M94: re-exports the resolvers the SDK started publishing.

  - `transcriptRoot`: the root of transcript state, which honors `LOOPZERO_HOME`. The consumer duplicated it in three files, and all three copies ignored the variable along with the original.
  - `TranscriptMessage` / `TranscriptBlock`: the shape of a session record body, which used to be `Record<string, unknown>` and forced the consumer to recover the type with a cast on every read.

  `Provider.forModel` already crosses the layer through the existing `Provider` re-export.

## 4.27.1

### Patch Changes

- 191aef8: **Fixes from the M92 adversarial review: two BLOCKERs and three eviction holes.**

  - **The `concat` that `4.27.0` promised and did not deliver.** `#prefixo` was an **alias** of `#committed`
    (same reference) and `#emit` kept spreading: byte-identical to before, measured at ~2 µs @400.
    Now it is a single `concat`. The gain is a constant factor, not an order of magnitude, and it is honest to say so.
  - **Coalescing had no test capable of failing.** Replacing the whole body of `#agendarEmit` with
    `return` left **580/580 green**: the tests installed fake timers and never advanced them, and only
    exercised `reset()`, which flushes synchronously by design. The new tests drive 30 deltas through a
    fake transport and measure the emit ratio: **32 versus 2**, and the mutant kills 2 tests.
  - **Three holes in approval eviction, all measured:**
    - An **already aborted** signal in `sendMessages` does not fire `addEventListener`, so an approval that
      parked afterwards stayed pending forever: the hang the milestone exists to close,
      reachable by another path. Now the signal is checked **at the moment the approval parks**.
    - The turn was read from a **shared field**, so a runner from turn 1 parking after turn 2's
      `send` was born labeled turn 2 and turn 1's abort did not reach it. The turn now
      lives in a **per-turn closure**: the only place where it is not overwritten.
    - Rejecting without a handler kills the process on Node ≥ 15; the path has a test.

## 4.27.0

### Minor Changes

- f486258: **The stream gets opt-in coalescing, and the transport stops leaking parked approvals.**

  - **`AgentClient` caches the committed prefix.** `#committed` only changes in two places (the `done` of
    `send()` and `reset()`), so rebuilding it per token delta was work the structure already
    guaranteed was useless. Honesty about size: measured, the spread costs **0,0062 ms per delta @400
    messages**, 3,1 ms over the whole turn. It is real and it is micro.
  - **Opt-in coalescing: `new AgentClient(transport, ctx, { emitIntervalMs })`.** Without the field, it emits per
    delta as always. This is where the order of magnitude is: what hangs on each emit is the timeline
    derivation, measured at **3,274 ms per call** at the same thread size: **≈ 528×** the spread. Coalescing
    does not make the emit cheaper; it makes **fewer emits happen**. Status transitions
    (`done`/`error`/`abort`) **flush synchronously**, because a final state stuck in a 16 ms timer is
    a lost final state if the process exits first.
  - **`InProcessTransport` evicts approvals from an aborted turn**, rejecting with `ApprovalAbortedError`.
    Before, `#pending` held only the `resolve` and nothing deleted the entry: the promise stayed pending **forever**
    and the SDK tool call hung with it. A promise that never resolves **or** rejects
    is the quietest way to swallow an error: not even a stack trace exists. Reject rather than `resolve(false)`
    because `false` is indistinguishable from _"the user denied"_: denying is a decision, aborting is an interruption. The
    entries are now keyed per turn, so a new `send()` sweeps the previous one.

## 4.26.2

### Patch Changes

- 379e5c0: **Restores the compatibility that `4.26.0` silently broke: `BudgetExceededError` is again the
  DELEGATION class in the root barrel.**

  `4.26.0` **reused** the name: the barrel started exporting the SDK class (WINDOW budget)
  under `BudgetExceededError`. Measured against the published tarballs:

  |                                                     | 4.25.1 | 4.26.1                                           |
  | --------------------------------------------------- | ------ | ------------------------------------------------ |
  | `new BudgetExceededError('agente', 5, 1)` from root | works  | `TypeError: Cannot read properties of undefined` |
  | root `===` `/bridge`                                | `true` | `false`                                          |

  For anyone on `^4.25` with `catch (e) { if (e instanceof BudgetExceededError) … }`, the delegation
  budget branch **silently stopped matching**: the exact failure mode the rename existed
  to kill, mirrored, and published as a MINOR.

  Now: `BudgetExceededError` is the `@deprecated` alias of `DelegationBudgetExceededError`, with the same
  referential identity as always, zero breakage. The SDK class crosses as
  `WindowBudgetExceededError`, which closes the original gap **without redefining what a name means**.
  Locked by `tests/unit/erro-de-dominio.test.ts`, which asserts that `barril.BudgetExceededError` **is** the
  delegation class and that the two are distinct classes.

## 4.26.1

### Patch Changes

- 228d423: Fixes the type of `SdkAgentHandle.send` introduced in `4.26.0`: it returns
  `Promise<SdkTurnHandle>`, not `SdkTurnHandle`.

  `SDKAgent.send` is `(message, options?) => Promise<Run>`, and the SDK's `GoalLoopAgent` declares
  `send(prompt): Promise<{ wait(): … }>`. The first version of the type was synchronous, and the catch is that the
  consumer's `tsc` **would not have caught it**, because the adapter this milestone exists to delete
  (`runner-facade.ts`, with an `as never` at the source) absorbed exactly that difference.

  It is the divergence that adapter's docstring described, found again while trying to remove it: the
  proof that the `unknown` was not just ugly: it turned off the check at the point where the contract matters.

## 4.26.0

### Minor Changes

- 3fb0d9e: **Honest type contracts: the layer now returns the type it already knows.**

  - **`toAgentFactory` accepts a definition THUNK**: `(sessionId) => AgentDefinition`. The `apiKey`
    parameter had accepted a thunk since M74, added for exactly this reason; the asymmetry was
    costly: with the object form, trust, hooks, skills and MCP are compiled at module load and stay
    **frozen for the whole process**. In a `loopzero acp` that an IDE keeps open for hours, that
    reintroduced the staleness M67 removed. The object form stays **byte-identical**: it projects
    once, outside the closure; only the thunk pays per session.
  - **`SdkAgentHandle.send` is no longer `=> unknown`** and becomes `(msg, opts?) => { wait(): … }`, with
    `SdkSendOptions`/`SdkTurnHandle` published. The `unknown` cost the consumer a whole
    38-line module whose only job was to re-narrow this return value, and that module's docstring records
    that, before it, the caller wrote `as never`, under whose cover the goal surface diverged from the real
    agent for several milestones.
  - **`Toolset` is the missing primitive** (`loopzero-agents` barrel). A named, immutable collection with a
    resolution policy that fails loudly on an **unknown** name and on a **duplicate**: in both cases,
    silence would be an unobservable change of authority, which is what an allowlist exists to
    prevent. **It does not prefix a namespace**: a tool's name is a contract with the model. It does not build tools:
    which ones and with what scope is the consumer's decision.
  - **`BudgetExceededError` → `DelegationBudgetExceededError`**, with a `@deprecated` alias for one major.
    The old name **shadowed** the SDK's class of the same name (WINDOW budget versus DELEGATION
    budget), and since the consumer has a rule never to import `loopzero-sdk` directly, it never
    reached the SDK's: `instanceof` matched the wrong domain **silently**. The barrel now exports
    both. The `lacuna` recorded in `subpath-coverage.test.ts` went away together with the conflict that created it.

## 4.25.1

### Patch Changes

- 5167910: **Fixes a surface regression introduced in `4.25.0`: `TruncationMode` is exported again
  by `loopzero-agents/tools`.**

  The `4.25.0` entry states _"172 symbols, surface preserved in full (nothing leaves)"_. That was false:
  the re-export generator ran against a local copy of `loopzero-sdk-tools@0.26.0` (92 exports)
  while the registry had already published `0.26.1` (93, with `TruncationMode`). The peer is a floating range
  (`>=0.24.1 <1.0.0`), so consumers installed the new version and lost the symbol: under `export *` it
  crossed; enumerated from the old copy, it vanished. The previous entry cannot be edited, so
  the fix lives here.

  The gate that should have caught this was **vacuous for `/tools` and `/pty`**: 98 of the 173 symbols, 57% of the
  surface. It compared _the source_ against the snapshot, and never _the layer_ against the source; removing
  real symbols from those two entries left the whole suite green. `tests/unit/subpath-surface.test.ts`
  now enumerates the **emitted** `dist/*.d.ts` and compares in both directions (nothing from the source is missing in the
  layer; nothing in the layer is invented), and no longer swallows the absence of `dist/`, which made it pass
  vacuously in a clone without a build.

  Surface now: **173 symbols** (`tools` 93, `sandbox` 36, `persistence` 29, `pty` 6,
  `interactive` 9).

## 4.25.0

### Minor Changes

- 9aea11c: The five infra subpaths (`/tools`, `/sandbox`, `/persistence`, `/pty`, `/interactive`) stop being
  aliases and become a layer.

  Until now, the whole body of each `*-entry.ts` was a single `export *` line, and the emitted `dist/*.d.ts`
  carried the same thing: the package lent its name without interposing any decision. An upstream rename
  propagated verbatim, **with no build error here**, and the consumer found out at the call site.

  Now all five enumerate: **172 symbols**, surface preserved in full (nothing leaves; shrinking would be
  breaking, and the `auth-entry.ts` rule since M73 is that enriching never shrinks). Measured side by side in the
  same rename scenario: with `export *` the build passes; with a named list, `tsc` fails with `TS2724` and
  suggests the new name.

  The change comes with a surface snapshot over `dist/*.d.ts`
  (`tests/unit/subpath-surface.test.ts`) and the promotion of the three SDK subpaths in
  `subpath-coverage.test.ts` from `cobertura: 'amostra'` with an **empty** list to `'total'`.

## 4.9.1

### Patch Changes

- The OAuth refresh retry with backoff now actually exists in the execution path. The functions that
  classify the failure and compute the wait were present and tested, but none was called: a
  block rewrite disconnected them, and the existing tests validated the classifier in isolation, which
  does not prove it is wired. A transient failure is now retried up to three times; `invalid_grant`
  still fails on the first one, because retrying a revoked token only delays the message.

## 4.9.0

### Minor Changes

- `toAgentFactory` also accepts a credential resolver (`() => string | Promise<string>`), resolved
  when the session is created.

  4.8.0 widened `AgentRunnerRunOptions.apiKey`, which is a real seam, but it is not what consumer
  surfaces use. An ACP client, an autonomous loop and a team delegation build the agent through
  `toAgentFactory`, and there the credential was still a string obtained beforehand. The widening without this
  complement reached none of the three.

## 4.8.0

### Minor Changes

- `AgentRunnerRunOptions.apiKey` now accepts a resolver (`() => string | Promise<string>`) in addition to the
  value. It is called when the stream starts, not when the agent is built.

  The injection point was already per run; what got in the way was the type. With `string`, the caller has to have the
  value in hand beforehand, so the timing was per run, but the value was obtained earlier and frozen, and a
  short-lived OAuth bearer crossed the entire run without being re-checked. An IDE session that
  lasts hours, a twenty-turn autonomous loop and a long team delegation show the same symptom.

  `string` is still valid and is still the path for API key users: it does not expire, and requiring
  a resolver there would be ceremony with no gain.

  OAuth refresh now runs under a cross-process lock, re-reading after acquiring it: without the
  re-read the lock only serializes, and the second process refreshes with stale state, invalidating the token
  the first one just wrote. Since the lock is not reentrant and the resolver is now called from inside
  the stream, there is an in-process single-flight before it: a nested execution resolves through the in-flight
  promise instead of contending for the file with itself.

  Refresh failures are now classified: network errors and 5xx are retried with backoff and jitter,
  `invalid_grant` fails on the first attempt. Retrying a revoked token only delays the message the
  user needs to read. The error message never carries token material.

## 4.7.0

### Minor Changes

- `loopzero-agents/auth` now re-exports the store mechanics from `loopzero-sdk/auth` as a
  pure pass-through: `credentialHome`, `authFilePath`, `CredentialError`, `readAuthFile`,
  `readStoredOAuth`, `writeCredential` and the `ResolveCredentialOptions` type.

  The subpath exported one value and six types against the SDK's nineteen symbols: no function
  crossed. For a consumer that cannot import `loopzero-sdk*` directly, reimplementing was the
  only legal way out; one of them rewrote six of these names. The layer exists to enrich, and enriching
  must never shrink.

  Pure pass-through, not a wrapper: they are I/O functions with no state to hold, and wrapping them would break
  `instanceof` for anyone catching `CredentialError`. The new `check:auth-parity` requires a written decision per
  SDK symbol (covered, or out of scope with the reason) so the gap does not silently recur.

  `resolveCredential` deliberately does not cross: the SDK and the consumer have different functions with
  that name, and the SDK itself declares env precedence and provider inference as consumer
  policy.

## 4.6.0

### Minor Changes

- M63 — close the `SDK → LoopZero → AgentBuilder` boundary: the main barrel now also re-exports
  `SubAgent` (the a2a delegation primitive, `SubAgent.create()`) and the pure `path-safety` helpers
  (`assertNoSymlinkEscape`, `isForbiddenPath`, `safePathJoin`). Same PASS-THROUGH doctrine as the M58
  core re-exports (parsimony Rung 9 — already the target OO/pure shape, wrapping would be ceremony), so
  a consumer can import ITS full runtime surface from `loopzero-agents` without touching `loopzero-sdk*`
  directly. Additive only — no existing export changes.

## 4.5.0

### Minor Changes

- `loopzero-agents/tools` — pass-through of the `loopzero-sdk-tools` factory surface (M62).

  The consumer imports its ready-made built-in tools (`createReadFileTool`, `createShellTool`, … +
  `withName`/`withDescription`) from the LoopZero layer instead of `loopzero-sdk-tools` directly. Pure
  re-export, never enriched (parsimony Rung 9 — the sugar is the SDK-tools' own; wrapping it would be
  reinventing, blueprint Q5). A surface test locks the 16 symbols the consumer uses. `loopzero-sdk-tools`
  stays an OPTIONAL peer (only consumers of this subpath need it) and its range moves to `>=0.20.0` —
  the newer tool factories (`createCurrentTimeTool`/`createInteractiveShellTool`/`createUpdatePlanTool`/
  `createWriteStdinTool`) live there.

## 4.4.0

### Minor Changes

- ee9fb7b: Unify `ConfigurationError` on the SDK's class (M61).

  `loopzero-agents` used to define its own `ConfigurationError extends Error` while `loopzero-sdk`
  shipped a separate `ConfigurationError extends LoopZeroAgentError`. A `catch (e instanceof
ConfigurationError)` caught one throw path and silently missed the other. The layer now RE-EXPORTS the
  SDK's class, so authoring throws (`loopzero-agents`) and runtime throws (`loopzero-sdk`) are the SAME
  class — `instanceof` holds across the boundary in both directions. Existing single-arg
  `new ConfigurationError('msg')` calls are unchanged (the SDK options are optional); the class stays
  `instanceof Error`. Decision in `knowledge-base/adrs/0006-configuration-error-unification.md`.

## 4.3.1

### Patch Changes

- M60 follow-up: `AuthProvider.ensureFresh(resolved, deps, env)` — the HTTP deps and `env` are now
  separate params (was a single `opts` bag). Corrects the just-shipped 4.3.0 shape before any consumer
  depends on it; behavior (delegation to `ensureFreshCredential`) is unchanged.

## 4.3.0

### Minor Changes

- `AuthProvider` — the OO OAuth-lifecycle contract at `loopzero-agents/auth` (M60).

  The SDK ships OAuth as free functions stateful across a shared config + store
  (`openaiDeviceLogin` → `persistOAuthTokens` → `ensureFreshCredential`). The LoopZero layer now unifies
  them into an `AuthProvider` class that HOLDS the `config`+`store` and delegates each step, so a
  consumer authors `new AuthProvider(config, store).persist(...)` / `.ensureFresh(...)` instead of
  threading the shared state through every call. Enrich, not pass-through (auth carries state); it
  DELEGATES, never reimplements (Rung 9) — login → persist → refresh yields identical state. SECRET-SAFE
  by contract: the wrapper never logs or emits token material (pinned by a secret-safety test). The auth
  domain's types (`OAuthProviderConfig`/`CredentialStoreConfig`/`OpenAIDeviceConfig`/`ResolvedCredential`/
  `OAuthTokens`/`DeviceDeps`) are re-exported alongside it.

## 4.2.2

### Patch Changes

- fb89c9e: Fix: the goal domain types (`GoalEvent`/`GoalLoopAgent`/`GoalOptions`/`GoalResult`) are now actually
  re-exported from the top-level barrel (the M59 re-export was only reachable from the loop submodule).

## 4.2.1

### Patch Changes

- 87fa3bb: Re-export the goal domain's types alongside `GoalRunner` (M59 follow-up).

  `GoalEvent`, `GoalLoopAgent`, `GoalOptions`, `GoalResult` now travel with `GoalRunner` from
  `loopzero-agents`, so a consumer types against the goal surface entirely from the LoopZero layer
  without reaching back to `loopzero-sdk`.

## 4.2.0

### Minor Changes

- 7e37347: `GoalRunner` — the OO twin of the SDK's free `runGoalLoop` (M59).

  The layered boundary continues: the SDK ships goal orchestration as a free function
  (`runGoalLoop(agent, goal, options, deps)`); the LoopZero layer now imposes its OO shape with a
  `GoalRunner` class parallel to `AgentRunner`, so a consumer authors `new GoalRunner(agent).run(goal,
options)` instead of a bare call. Unlike the M58 pass-through barrels, this ENRICHES an orchestration
  primitive with a contract — but it DELEGATES, never reimplements (parsimony Rung 9): `run` forwards
  verbatim to `runGoalLoop`, so the emitted `GoalEvent` stream and the final `GoalResult` are identical.
  A parity test pins that both ways (exact forwarded tuple + identical stream/result).

## 4.1.0

### Minor Changes

- dd044c1: Pass-through barrels for the 5 already-OO / pure SDK domains (M58).

  The layered boundary `SDK → LoopZero → AgentBuilder`: `loopzero-agents` now re-exports the SDK domains
  that are already object-oriented or pure helpers, so a consumer imports them from the LoopZero layer
  instead of `loopzero-sdk*` directly. Re-export, never a wrapper (parsimony Rung 9) — wrapping
  `Agent.create()` or a pure `transcriptPath()` would be ceremony without value.

  - **core** (main barrel): `Agent`, `Squad`, `Tool`, `Provider` + `SDKAgent` / `CustomTool` /
    `SessionRecord` types.
  - **`loopzero-agents/sandbox`**: `LocalSandbox`, `SandboxBackend`, `SandboxConfig`.
  - **`loopzero-agents/persistence`**: `transcriptPath`, `encodeProjectDir`, `atomicWriteText`,
    `SessionRecord`.
  - **`loopzero-agents/interactive`**: `InteractiveBackend`, `StartInteractiveOptions`,
    `StartInteractiveResult`.
  - **`loopzero-agents/pty`**: `PtyInteractiveBackend` (optional peer `loopzero-sdk-pty` — only consumers
    of this subpath need it installed).

  A surface test locks each barrel's symbols so a dropped re-export fails loudly. The `loopzero-sdk`
  peer range moves to `^4.19.0` — the `/interactive` and `/sandbox` subpaths this layer re-exports live
  there. Consumers already on SDK 4.19+ are unaffected.

## 4.0.0

### Major Changes

- fcd1536: Authoring surface is now 100% object-oriented (M57) — the free "sugar" factories are gone.

  The ~14 free capability factories and the two free builders are replaced by classes and static
  factories, finishing the `X.create()` migration `loopzero-sdk` completed at v3.0. One idiom, aligned
  with the runtime this layer wraps.

  **BREAKING — mechanical 1:1 rename, no behaviour change:**

  ```ts
  // before                          // after
  memory(x)                          new MemoryCapability(x)
  skills(x)                          new SkillsCapability(x)
  contextWindow(x)                   new ContextWindowCapability(x)
  checkpoint(x)                      new CheckpointCapability(x)
  subAgents(x)                       new SubAgentsCapability(x)
  projectContext(x)                  new ProjectContextCapability(x)
  mcpServers(x)                      new McpServersCapability(x)
  guardrails(x)                      new GuardrailsCapability(x)
  humanInTheLoop(x)                  new HumanInTheLoopCapability(x)
  skillsOptions(x)                   new SkillsOptionsCapability(x)
  settingSources(x)                  new SettingSourcesCapability(x)
  plugins(x)                         new PluginsCapability(x)
  runContext(x)                      new RunContextCapability(x)
  skillsResolver(x)                  new SkillsResolverCapability(x)
  agent()                            AgentBuilder.create()
  contextualTool(t)                  ContextualTool.of(t)
  ```

  The nine pure-assignment capabilities share a `FieldCapability` base (one line each); the five that
  carry behaviour (validation / delegation / merge / storage-metadata warning) keep the exact body.
  `AgentBuilder` / `ContextualTool` are each a type (generic interface) and a value (static factory) at
  once — the fluent type-state chain is unchanged.

  Zero-behavior: the deterministic suite (608) and type suite (104) pass without editing a single
  expectation after repointing call-sites. Reverses ADR 0001 § 4; rationale in
  `knowledge-base/adrs/0005-sugar-to-oo.md`.

## 3.0.0

### Major Changes

- 0e4ea93: Inject a custom loop stop-criterion via `AgentRunnerBuilder.loopStrategy(custom)` (M54).

  **MAJOR — type-level break.** `LoopStrategy.name` changed from the `'simple-chat' | 'plan-act-reflect' | 'react'` union to `string`. A consumer doing an exhaustive `switch (strategy.name)` over the three literals (no `default`) will now fail to typecheck — `string` is not exhausted by three cases. There is no runtime-only semver policy in this repo, so a source-breaking type change takes a major bump (M54 review F-3).

  The runner already let you inject reflection, compaction, and the round stream factory; the stop
  criterion (`LoopStrategy.shouldContinue`) was the one axis locked to three built-in names. Now:

  ```ts
  const stopWhenConfident: LoopStrategy = {
    name: 'confident',
    maxIterations: 8,
    shouldContinue: (o) => !o.responseText.includes('confidence: high'),
  }
  AgentRunner.fromSpec(spec).loopStrategy(stopWhenConfident).build()
  ```

  The injected strategy WINS over the strategy the spec's name would resolve to, exactly as
  `.compaction()` outranks the spec.

  **The ceiling is now the runner's guarantee, not each strategy's convention.** Previously the three
  built-ins embedded `round < maxIterations` inside their own `shouldContinue`, so a custom that never
  returned `false` would loop forever. The runner now caps every strategy at `maxIterations` — a
  `shouldContinue: () => true` terminates at the ceiling with `finishReason: 'step_limit'`.

  **Type change (note):** `LoopStrategy.name` is now `string` (was the `'simple-chat' |
'plan-act-reflect' | 'react'` union) so a custom can name itself freely. The internal resolver still
  validates the three built-in names via Zod; a custom never passes through it. Code that reads
  `strategy.name` expecting the exhaustive union should widen to `string`.

## 2.0.0

### Major Changes

- 96c0b05: Remove the backward-compatibility concessions the previous release carried (M56).

  **BREAKING — `ToolboxCapability.compile()` deleted.** It had zero callers anywhere and was kept only
  because removing a public method breaks consumers. `apply()` is the one path an agent's tools flow
  through. If you called `compile()` directly, apply the capability instead:
  `applyCapabilities([new ToolboxCapability(...)])`.

  **`ConfigurationError` is still exported from the package root — only the internal duplicate
  re-export was removed.** It used to reach the barrel through a compat shim in
  `capability/capabilities.js`; M56 removes the shim and pins the class to the barrel directly, so
  `import { ConfigurationError } from 'loopzero-agents'` keeps working. Only a deep import from the
  internal `capability/capabilities.js` path — never a documented entry point — is affected. A
  `public-api-surface` test now locks the root export in place.

  Also in this release: the two `compileTools` failure paths that threw a bare `Error` (missing toolbox
  instance, non-method handler) now throw the typed `ConfigurationError` the rest of the module uses, so
  an authoring mistake is distinguishable from an unexpected runtime failure.

## 1.1.0

### Minor Changes

- Tool names are now validated where they are minted, against all three rules the SDK enforces.

  The fix for #145 changed the namespace separator but replicated only **one** of the three rules
  `loopzero-sdk`'s `validateToolName` imposes. The rule it missed was live: a toolbox with
  `namespace: 'mcp'` minted `mcp_*`, passed authoring validation, and was **rejected by
  `Agent.create`** with `tool_reserved_name` — the same defect class as #145, on a different axis.

  Validation now lives inside `toolRuntimeName`, the only function that mints a runtime name, so no
  path can escape it — including `compileTools`, which is exported publicly. The message names the
  offending **composed** name (the parts often look valid alone) and tells "the composition overflowed
  64 characters" apart from "invalid character".

  **Behavior change:** `compileTools` now throws `ConfigurationError` at compile time for a
  namespace/tool pair that previously failed later, at `Agent.create`. No working agent breaks — a
  name that reaches this error was already being rejected downstream; it now fails earlier and says
  why.

  Also: the HITL gate map and the tool registry are derived from a **single** structure instead of
  being built twice. Building them twice is exactly how they drifted apart in #145 — the tool became
  `ns_tool` while its gate stayed `ns.tool`, silently ungating it. No observable output change.

## 1.0.1

### Patch Changes

- c2454f5: **Fix #145 — a namespaced toolbox produced a tool name the SDK rejects.**

  `toolRuntimeName` joined namespace and tool with `.`, which is outside the charset `loopzero-sdk`
  accepts (`/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/`). Every namespaced toolbox therefore failed at
  `Agent.create` — a **documented** path that never worked against a real provider, unnoticed since M4
  because the suites mock the SDK.

  - Separator is now `_` (`ops_deploy`). No consumer had the old form working, so the break is
    hypothetical; update any hardcoded gate key or allow-list entry.
  - The name is validated at **authoring** time: a namespace that cannot mint a valid name throws a
    typed `ConfigurationError` instead of exploding when the model calls the tool.
  - `ToolboxCapability` no longer duplicates the HITL key construction — that duplication is what let
    the gate drift from the tool (silently ungating a gated tool when the separator changed).

  The regression test does **not** mock `loopzero-sdk`: it calls the real `Agent.create`, whose name
  validation runs before any network.

## 1.0.0

### Major Changes

- b77cf03: **Agent decorators removed — authoring is now capability composition (M53).**

  BREAKING for `loopzero-agents`: every **agent** decorator is gone. The `loopzero-http` **controller**
  decorators (`@Controller`/`@Get`/`@Post`/`@UseGuards`) are untouched.

  - **Removed:** `@Agent`, `@MainLoop`, `@Tool`, `@Toolbox`, `@HumanInTheLoop`, `@Skills`, `@Memory`,
    `@ContextWindow`, `@ProjectContext`, `@MCP`, `@Guardrails`, `@Checkpoint`, `@SubAgents`,
    `@Compaction`, `@Gateway`, `@Trace`, `@Audit`, `@RequiresApproval`, `@Mixin` — plus nine that
    wrote metadata **no production code read** (`@Artifact`, `@Hook`, `@Observable`, `@Sandbox`,
    `@EditFormat`, `@Model`, `@RequiresCapability`, `@Policy`, `@Budget`). `@Model` never set the
    model and `@Sandbox` never sandboxed anything; deleting them removes no behavior.
  - **Replacement:** `applyCapabilities([...])` composing `ModelCapability`, `AgentConfigCapability`,
    `MainLoopCapability`, `ToolboxCapability`, `skills()`, `memory()`, `mcpServers()`, `guardrails()`,
    `checkpoint()` and friends. Conflicting declarations now fail with a typed
    `CapabilityConflictError` instead of last-write-wins, and `provenance` records which capability
    contributed each field.
  - **Also removed:** `bridge/walk-agent-metadata.ts` (the metadata walk) and `compileAgent`. The
    `reflect-metadata` **required peer dependency** and `experimentalDecorators`/
    `emitDecoratorMetadata` are gone from `packages/agents` — consumers of the agent surface can drop
    all three.
  - **BREAKING for `loopzero-http`:** `LoopZeroApp.create({ agents })` and `agentsPlugin({ agents })` take
    prepared entries (`{ name, route, compiled }`) instead of decorated classes; `delegate()` and
    `AgentRunner` take a spec instead of a class (`AgentRunner.builder(Class)` →
    `AgentRunner.fromSpec(spec)`).

  Migration guide with the full decorator→capability map: [`MIGRATION.md`](./MIGRATION.md).

  Two real defects were found and fixed while doing this: every HTTP-served agent was silently running
  the **fallback model** (`@Agent({ model })` and `llmModel` were both dropped because `walk` was
  passed where `compiled` was expected, through an untyped dynamic import), and the agents branch of
  `LoopZeroApp` had **no test at all** — `loopzero-agents` was never declared in `packages/http`'s
  `package.json`, so nothing could link it.

## 0.47.0

### Minor Changes

- 5793ec1: Capability core for agent authoring (M52). `loopzero-agents` gains `Capability` — a two-member contract (`name`, `apply`) that enriches the EXISTING `CompiledAgentOptions` waist instead of inventing a parallel representation. Ships `ModelCapability` / `ToolsCapability` / `skills()`, a `CapabilityRegistry` (which unlocks declaring an agent from a config FILE, not only from code), `CapabilityPreset` (a preset behaves as one capability), typed fail-fast conflicts (`CapabilityConflictError`, whose message reports a value's SHAPE and never its content, since a config-built draft can carry tokens), and `provenance` so composition is auditable.

  Proven zero-behavior: the capability path is deep-equal to BOTH the `defineAgent` compiler and the decorator `compileAgent` — the artifact M53 deletes — at the waist and through the shared `Agent.create` projection, including via the file/registry route, and confirmed end-to-end against a real provider. The proof also pins the waist fields no capability expresses yet (derived from the type, with a compile-time exhaustiveness check, verified to fail on over-claim as loudly as on omission) — that list is M53's entry criterion.

  The agent decorators are untouched in this release; they are removed in M53.

## 0.45.0

### Minor Changes

- 70a4daa: Presentation layer (M49): new `loopzero-presenter` package — the canonical `AgentOutputEvent` (narrow-waist normalized event) + the `Presenter` Strategy contract + registry + `UIMessageStreamPresenter` (the web surface) + `fromSdk` source translator. `loopzero-agents` now composes its web `UIMessageStream` path over the shared presenter (`presentUIMessageStream`), replacing the inline `translateToUIMessageStream` (removed — the public export is now `presentUIMessageStream`). Behavior is byte-identical (the full existing web test corpus — unit + M1 E2E — passes unchanged against the new path). This closes the web/terminal translation duplication surfaced by dogfooding agent-builder; terminal/JSON presenters follow in M50/M51. No backward-compat shim (owner-approved clean break).

## 0.44.5

### Patch Changes

- e38db92: Fix stream event order so tool events precede the final answer text. For providers whose `onDelta` reports text but not `tool-call-started` (e.g. gpt-5.4 via OpenRouter), tool events surface only via `run.stream()` (post-completion), so live onDelta text was emitted BEFORE the tool that produced it — even though the model is tool-first (verified against the raw provider response). The SDK adapter now holds `text_delta` and flushes it after the drained stream, so the timeline order matches the model's true chronology (tool → result → answer). Non-text deltas keep their live order; duplicate text stays deduped. Trade-off: on a text-only turn the answer is emitted at generation-complete rather than token-by-token.
- 4cc200b: M35 (multimodal) — thread images through the bridge to `agent.send`. `StreamAgentOptions` and `RuntimeOverrides` gain an optional `images` field; when present the adapter sends the SDK's structured `SDKUserMessage { text, images }` form instead of a plain string, so the model receives images alongside the text. Absent ⇒ the string send path is byte-unchanged (back-compat). Zero new dependencies.

## 0.43.0

### Minor Changes

- d398561: Surface per-turn usage on the streamed assistant message. `translateToUIMessageStream` now rides the turn's authoritative totals — `usage` (input/output/total + reasoning/cache buckets), `cost`, and `durationMs` — on the ai-sdk `finish` chunk's `messageMetadata`, so they reconstruct onto the client's assistant `UIMessage.metadata` (via `readUIMessageStream`) with no extra header or store wiring. A run that ends without a `done` event (error/abort) keeps a bare `finish` (no fabricated usage). New public type `AgentTurnMetadata`. This is what lets a surface (a TUI status bar, a web cost meter) show real tokens/cost for the turn it just streamed — previously the totals stopped at the server.

## 0.42.0

### Minor Changes

- Ecosystem integration guarantee for the `loopzero-sdk` seam (M48) — the load-bearing seam (the SDK is the only agent runtime) is now drift-guaranteed to the same FAANG-grade posture as the `loopzero-ui` and LoopScaleCloud seams.

  - **Tool handlers now see `ctx.threadId` (the run's session identity, #119) and `ctx.messages` (the turn transcript, SE12).** The local `CustomTool` type mirror is synced to the SDK and kept in sync by a `.test-d.ts` type gate, so a future SDK `ctx` change fails `tsc` instead of drifting silently — a stateful tool can scope state per session instead of leaking it.
  - **`loopzero start` fails fast when the installed `loopzero-sdk` is incompatible** — a typed `SdkIncompatibleError` (found-vs-required) at boot, instead of only a per-request error. An api-only app with no SDK installed still boots (the SDK is an optional peer).
  - **Closed the SDK-family peer ranges** (`loopzero-sdk-tools` `>=0.11.0` → `^0.11.0`) and added a consumer + producer contract test plus a version-drift guard so a breaking SDK change is caught in CI or at publish, never in production.

  No action needed for apps already on `loopzero-sdk ^4.0.1`.

## 0.41.0

### Minor Changes

- Adopt `loopzero-sdk@^4.0.1`. Agent conversation history now persists **automatically** via the SDK's native Claude-shaped `.jsonl` transcript — no storage adapter to wire. The framework roots each app's transcript under `<projectRoot>/.data/agent-sessions` (git-ignore `.data/`).

  **Breaking:** the pluggable conversation-storage surface is removed (SDK 4.0 no longer ships it). `AgentBuilder.conversationStorage()` and the `@Conversation` decorator are gone. Apps that passed a storage adapter should delete that wiring — persistence is on by default. Sessions still thread by `sessionId` for resume.

## 0.40.0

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

## 0.39.0

### Minor Changes

- f61b77f: Adopt `loopzero-sdk@3.x` (SE36 uniform `X.create()` API).

  SDK v3.0 removed the standalone factory functions in favor of static `X.create()` namespace methods. The `loopzero-agents` bridge now binds the new names — `Tool.create` (was `defineTool`), `SkillReadTool.create` (was `defineSkillReadTool`), `Retry.create` (was `withRetry`) — and the scaffold's code-defined skill uses `Skill.create` (was `createSkill`). While migrating, the tool-handler wrapper (`withRunContext`) was fixed to forward the **full** tool `ctx` — the SE12 `messages` transcript projection was being dropped, which would have silently broken a tool that reads the turn transcript; the handler types now track the SDK's canonical `CustomTool['handler']` instead of a hand-maintained duplicate.

  **Breaking (peer requirement):** `loopzero` and `loopzero-agents` now require `loopzero-sdk >= 3.5.0` (and `loopzero-sdk-tools >= 0.9.1`, the SE36-migrated build). Apps on `loopzero-sdk@2.x` must upgrade — run `npx loopzero-codemod-sdk-3-0 --write` to migrate app code that calls the old factories directly.

## 0.38.1

### Patch Changes

- d186cb1: DX: move the `.skills()` mechanism explanation from the scaffold into the API's JSDoc.

  The `agents/chat.ts` scaffold carried a 4-line inline comment explaining _how_ skills work (the `<skills>` block + the on-demand `skill_read` tool). That belongs on the API, not in the developer's first file. The explanation now lives in the `.skills()` JSDoc (discoverable on hover / cmd-click) and the scaffold keeps a one-line pointer — so a freshly scaffolded `chat.ts` reads as intent (`​.skills([dailyBriefingSkill])`) with the "how" one hover away.

## 0.38.0

### Minor Changes

- **`.skills([inlineSkill])` now auto-provisions the `skill_read` tool — one call, not two.** An inline
  `createSkill` lists in the `<skills>` block by name + description ONLY; its body is unreachable to the
  model without a `skill_read` tool, so registering an inline skill implies wanting it readable. The
  runtime (`createSkillAgentStream`, where `loopzero-sdk` is dynamically loaded) now auto-appends
  `skill_read` when the agent declares inline skills — so `agent().skills([mySkill]).build()` both
  registers the skill AND makes it readable. Dedup: an explicit `defineSkillReadTool` the app added wins
  (never duplicated). Graceful: an SDK older than `defineSkillReadTool` degrades to list-only (no crash).
  The auto-wire lives at the runtime layer so the pure compile module (`compileAgentDefinition`) keeps its
  type-only SDK dependency. `defineSkillReadTool` remains available as an escape hatch (custom skill sets).

## 0.37.0

### Minor Changes

- **`.skills([...])` now accepts inline `createSkill` objects — not just filesystem skill names.** The SDK
  has always supported code-defined skills (`SkillsSettings.inline`, auto-injected into the `<skills>`
  system-prompt block), but the builder's `.skills()` / `defineAgent({ skills })` only took `string[]`
  names, so an inline skill could only reach the model through a `skill_read` tool + persona hardcoding.
  `SkillsSelection` is widened to `readonly (string | InlineSkill)[] | resolver`; `compileSkillsSelection`
  splits a mixed list into `skills.enabled` (filesystem names) + `skills.inline` (createSkill objects).
  So `agent().skills([mySkill]).build()` registers the skill's name + description into the `<skills>`
  block — the model KNOWS the skill exists without repeating it in the system prompt. Backward-compatible:
  a pure name list still compiles to `{ enabled, autoInject }` (no `inline` key). The run path already
  forwarded `compiled.skills` to `Agent.create({ skills })`; only the builder input surface changed.

## 0.36.0

### Minor Changes

- **`.conversationStorage(adapter)` on the agent builder — control the agent's memory.** `agent()` (and
  `defineAgent({ conversationStorage })`) now accept a `ConversationStorageAdapter`, so an app declares
  WHERE the agent's conversation turns persist right where it defines the agent:
  `agent().model(...).conversationStorage(store).build()`. The adapter flows through
  `compileAgentDefinition` → the run path → `Agent.getOrCreate({ conversationStorage })`. Precedence:
  a per-run override wins over the agent-level default, which wins over the SDK's lazily-chosen default
  (byte-identical to the previous behaviour when unset). Swap `InMemoryConversationStorage` (ephemeral)
  ⇄ `FileSystemConversationStorage` (durable) ⇄ a custom adapter without touching the runtime.

## 0.35.0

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

## 0.31.0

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

## 0.30.2

### Patch Changes

- 6a91f17: Fix (#81): `defineAgent({ tools })` now type-accepts the `loopzero-sdk` `CustomTool` that `defineAgentTool` and every `loopzero-sdk-tools` factory return (previously `CustomTool` was not assignable to the internal `CompiledTool`, so the documented tool pattern failed `tsc` even though it ran). The `tools` field is typed `readonly CustomTool[]` and normalized to `CompiledTool` at compile.

  Fix (#80): the `create-loopzero` default template now type-checks, builds, AND renders on a fresh scaffold. `app/page.tsx` was migrated to the `loopzero-ui@1.0.0` auto-dispatch chat API (`ChatMessage` takes a `UIMessage` and renders its parts; the old manual `Message`/`ToolCallCard` flatten is gone), the template ships `@types/node` + `experimentalDecorators`/`emitDecoratorMetadata` (so tool handlers and the `@Agent` class surface type-check), and a jsdom render test (`app/page.test.tsx`) guards against future `loopzero-ui` drift. A pristine scaffold now passes `tsc --noEmit` with 0 errors (was 7).

## 0.30.1

### Patch Changes

- 2302dcb: M6 dogfood fixes — two real V1 bugs surfaced by a live `npx create-loopzero` run.

  - **Tool calls crashed** (`TypeError: ... reading 'def'`): `buildSdkTools` re-ran `defineAgentTool`'s
    already-lowered JSON-Schema tool through the SDK's `defineTool` (which expects a live Zod schema).
    It now routes by `inputSchema` shape — Zod schema → `defineTool`; already-SDK-ready `CustomTool`
    (JSON-Schema `inputSchema`) → forwarded raw. Regression test + confirmed minimal repro.
  - **Fresh scaffold failed to start** (`ERR_PACKAGE_PATH_NOT_EXPORTED` on `loopzero-sdk/compaction`):
    the default template pinned `loopzero-sdk@^1.1.0`, below the `loopzero-agents@0.30.0` peer floor
    (`>= 2.13.0`). Bumped the template + fixture pins to `^2.13.0`.

## 0.30.0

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

## 0.29.0

### Minor Changes

- a1182ae: Ship an agent by writing one file — the zero-config `agents/<name>.ts` convention (loopzero-ai-first M2, Eixo B).

  Create a top-level `agents/support.ts` that default-exports `defineAgent({ input, model, system, tools })` and LoopZero auto-serves `POST /api/agents/support` at both `loopzero dev` and the built server — streaming the M0/M1 canonical `UIMessageStream`. On the client, `import { useAgent } from '@loopzero/agents'` gives a typed React hook: `useAgent('support').send(input)` where `input` is inferred end-to-end from the agent's Zod schema via the generated `.loopzero/agents.d.ts` — zero manual type wiring. The hook reconstructs the streamed assistant messages with the `ai` package's own `readUIMessageStream` (the exact reader `@ai-sdk/react`'s `useChat` runs — no reinvented parser); `loopzero/client` also exports the pure `consumeUIMessageStream` and the base `useAgent(path)`.

  `loopzero-agents` gains `defineAgent` — the canonical zero-config surface (ADR 0037) — a pure normalizer to the same SDK-ready shape the `@Agent` class decorator produces, so both surfaces converge on one runtime (`loopzero-sdk` stays the sole agent runtime). New exports: `defineAgent`, `compileAgentModule`, `streamAgentUIMessages`, `AgentDefinitionError`, `InferAgentInput`.

  The build scans a top-level `agents/` directory and records each agent in the manifest; dev and prod mount through a single shared `mountAgent` point so they never drift. The request body accepts both the `useChat` shape (`{ messages }`) and a simple `{ message }`. Agent endpoints enforce CSRF (the `X-LoopZero-Action` header + Origin match, strict by default) at the same mode as routes/actions — a cross-origin POST that would spend LLM tokens is rejected with 403 before it reaches the SDK. A non-agent file or an unknown route fails fast with a typed error. `/api/agents/` is a reserved prefix (a manual route there is shadowed by design, like `/api/__actions/`).

  Agents live in a top-level `agents/` (sibling of `server/`) per the LOCKED naming decision (ADR 0037). Non-breaking: additive API on both packages; the existing route/action/ws scanners still ignore `agents/`.

## 0.28.0

### Minor Changes

- 2ddfab9: A loopzero agent's tool calls and reasoning now render in `@ai-sdk/react`'s `useChat` — a tool-call card (name + input + result) and a reasoning block, not just text (loopzero-ai-first M1).

  `translateToUIMessageStream` widens the M0 text-only mapping to emit ai-sdk tool chunks (`tool-input-available` → `tool-output-available` / `tool-output-error`) and reasoning chunks (`reasoning-start` → `reasoning-delta*` → `reasoning-end`) via an open-block state machine that closes the current text/reasoning block before switching kind. Runtime-discovered tools carry `dynamic: true`, so the ai-sdk consumer materializes a `dynamic-tool` part whose tool name survives to the rendered part; a tool result that arrives without a preceding tool call synthesizes the tool-input part first, so the consumer never throws. `UIMessageStream` stays the canonical wire (AG-UI rejected — ADR 0036). Backward-compatible: M0 text/error runs are byte-unchanged; the translator signature and barrel exports are unchanged.

## 0.27.0

### Minor Changes

- 8842bc6: Surface the SDK's `partial-tool-call` update as a typed `PartialToolCallEvent` (`type: 'partial_tool_call'`) on the `AgentStreamEvent` stream, so consumers can render tool arguments progressively as the model generates them (closes loopzero-sdk#70).

  Previously `translateInteractionUpdate` dropped `partial-tool-call`, forcing downstream apps to wait for the complete `tool_call` (args committed) — visible "dead air" for large Write/Edit tool bodies. The new event is emitted at a **distinct** lifecycle point (arg-streaming) and never duplicates `tool_call`: the same `callId` correlates the partials to the later committed `tool_call` and `tool_result`. Adds `isPartialToolCall` type-guard. Non-breaking union growth — existing consumers ignore the new variant.

- 403fdd7: A loopzero agent's text stream now speaks the Vercel AI SDK `UIMessageStream` protocol, so `@ai-sdk/react`'s `useChat` renders it with no custom adapter (loopzero-ai-first M0 walking skeleton).

  `loopzero-agents` adds `translateToUIMessageStream(events, { textId })` — a pure mapping of the agent text stream to ai-sdk `UIMessageChunk`s (`start → text-start → text-delta* → text-end → finish`), surfacing an upstream stream error as an ai-sdk `error` chunk before a graceful `finish` (never swallowed, never thrown past the boundary). `loopzero/server/define` adds `uiMessageStreamResponse(chunks)`, which serializes them to an SSE `Response` on the exact wire `useChat` parses (`x-vercel-ai-ui-message-stream: v1` header + `data: [DONE]` terminal). `ai` is an optional `peerDependency` (with a devDependency for local build/tests) — zero runtime weight on the agent path; `loopzero-sdk` stays the sole runtime. Additive and backward-compatible: the existing `AgentEvent` SSE path is untouched (its removal is the M3 clean break).

## 0.26.0

### Minor Changes

- c85145d: Add opt-in `recoverLeakedToolCalls` knob (`@Agent({ recoverLeakedToolCalls })` + per-run `AgentRunner.stream({ recoverLeakedToolCalls })`, default off). It is the execution sibling of `stripToolDialect` (loopcode#32): where `stripToolDialect` only HIDES a leaked Hermes `<function=…></tool_call>` dialect from the visible text, `recoverLeakedToolCalls` makes the leaked call actually EXECUTE. When enabled, the adapter clones the per-run `providers.routes` with the SDK's `extractToolCallsFromContent` flag, so a `chat_completions` finish with ZERO native `tool_calls` has its assistant text scanned for the dialect and any recovered calls are dispatched by the loop — for models (qwen3-coder via OpenRouter) that intermittently leak tool calls as text (loopzero#58 follow-up). Has effect only when a provider is routed via `providers.routes`; fail-open and default-off, so a non-leaking route is unaffected. Requires `loopzero-sdk >=2.13.0` (the per-route flag); the peer floor is bumped accordingly.

## 0.25.1

### Patch Changes

- 77672ab: Fix `tool_call` StreamEvent surfacing an empty `input` (`{}`), which blanked consumer tool cards (loopzero#58).

  `event-translator.ts`'s `translateToolCallEvent` read the running tool message's args from `msg.input ?? msg.arguments`, but the real `loopzero-sdk` `SDKToolUseMessage` field is `args` (`run-D22b53SU.d.ts:486`) — both read fields were `undefined`, so `input` fell back to `{}` and the UI tool card showed no command (e.g. a blank `SHELL_EXEC`), even though the tool executed correctly. Confirmed empirically (live Node 24 + OpenRouter: `msg.args={"command":…}`, `input`/`arguments` undefined) and by the SDK type.

  The fix reads `msg.args` first — `input: msg.args ?? msg.input ?? msg.arguments ?? {}` — keeping the legacy fields as defensive cross-shape fallbacks. No new dependency, no dedup change, no behavior change for the `tool-call-started` onDelta path (already reads the correct field). Covered by 3 unit tests + 2 integration tests.

## 0.25.0

### Minor Changes

- Strip a leaked tool-call dialect out of the visible answer (loopcode#32). When a model emits its Hermes `<function=NAME>…</function></tool_call>` XML as assistant TEXT instead of a native `tool_calls` (observed live with `qwen/qwen3-coder`), the raw XML used to render verbatim as the reply. A new opt-in `stripToolDialect` knob (`@Agent({ stripToolDialect: true })` or per-run `AgentRunner.run(msg, { stripToolDialect: true })`, per-run wins) wraps the agent's text stream with a streaming stripper that removes the leaked `<function=…></tool_call>` block from `text_delta`. It is chunk-straddle-safe (both the `<function=` open and the `</tool_call>` close split across stream deltas are recognized) and lossless on a truncated leak (an unclosed `<function=` at stream end is flushed back as text, never silently dropped). The leak is STRIPPED, never parsed back into a tool call — parsing a provider-broken channel would re-introduce the no-progress spin closed in #53. Off by default (zero behavior change for existing agents — a code assistant may legitimately emit a literal `<function=` in answer/code text). Sibling of `parseThinkTags`. New exports: `createToolDialectStripper`, `stripToolDialectStream`.

## 0.24.1

### Patch Changes

- 3c2bf61: Fix the reflective loop's `no_progress` detector being defeated by narration drift (loopzero#53). `roundSignature` folded the assistant's text into the per-round fingerprint, so a model that re-ran identical tool calls while rephrasing its prose ("…e executá-lo." → "Agora vou executar…") produced a different signature each round and evaded `NO_PROGRESS_THRESHOLD` — the loop spun (observed live: deepseek-v3.2, 7 rounds / 12 tool-calls re-doing the same `write_file`+`shell_exec`). The signature now keys on the tool-call set ONLY (name + canonicalized input), excluding narration — mirroring opencode's `doom_loop`. Repeated identical tool calls now terminate `no_progress` within 2 rounds regardless of what the model says around them; genuinely varying tool inputs still count as progress.

## 0.24.0

### Minor Changes

- 6830737: Step-cap force-close: the reflective loop now gates tools OFF on the ceiling round (`round === maxIterations`), forcing the model to emit the closing summary the existing `STEP_LIMIT_HINT` requests instead of spinning on more tool calls. The round factory is called with `disableTools: true`, which the SDK adapter maps to `agent.send(msg, { toolChoice: "none" })` — applied per-send because a cached `getOrCreate` agent's tools cannot be un-registered. Below the ceiling, tools stay enabled; injected stream factories (tests / custom transport) ignore the optional flag (backward-compatible). Mirrors opencode's `MAX_STEPS_PROMPT` + `toolChoice:"none"`. The `loopzero-sdk` peer dependency is tightened to `>=2.11.2` (first release with `SendOptions.toolChoice`) so the force-close cannot silently no-op against an older SDK that ignores `tool_choice`.

## 0.23.0

### Minor Changes

- a4f668f: Add an opt-in `<think>`-tag reasoning middleware (M2). When `parseThinkTags` is set — declaratively via `@Agent({ parseThinkTags: true })` or per-run via `AgentRunner.run(msg, { parseThinkTags: true })` (per-run wins over compiled) — the agent's text stream is wrapped with a streaming extractor that converts inline `<think>…</think>` into `thinking` StreamEvents, so models that emit reasoning as inline tags (qwen/deepseek-class) surface it the same way native-reasoning providers do (M1's `reasoningEffort`). The extractor is chunk-straddle-safe, preserves interleaved order, flushes a truncated `<think>` at stream end, and treats a non-tag prefix like `<thinkers>` as text. Off by default — zero behavior change for existing agents. New exports: `createThinkTagExtractor`, `extractThinkTagStream`, `Segment`.

## 0.22.0

### Minor Changes

- 9c04863: Add a provider-agnostic `reasoningEffort` knob to enable extended thinking (M1). Set it declaratively via `@Agent({ reasoningEffort })` or per-run via `AgentRunner.run(msg, { reasoningEffort })` (per-run wins over compiled); it maps to the SDK `ModelSelection.params` reasoning slot (`{ id: 'thinking', value: effort }`) at the single `getOrCreate` site, so the provider emits the `thinking` StreamEvents the bridge already forwards. Accepts the common levels (`'minimal' | 'low' | 'medium' | 'high' | 'xhigh'`) plus any provider-specific string. Backward-compatible — with no effort set, the model is sent as a bare `{ id }` (byte-identical to before) and there is no static capability gate (the SDK validates against the model's catalog). New exports: `ReasoningEffort` type and `buildModelSelection` helper.

## 0.21.2

### Patch Changes

- 919e138: Fix chronological event ordering in `AgentRunner.stream()` (#44). Tool and thinking events now stream through the SDK's real-time `onDelta` callback in true arrival order, interleaved with text — instead of all text first, then all tool cards (a regression from the 0.21.1 streaming work, where tool events were pulled from the post-completion `run.stream()` buffer). The merge queue is consumed concurrently with `send()` for real-time delivery, with per-category/per-callId dedup so the `run.stream()` fallback (for providers that don't drive `onDelta`) never double-emits and never drops a tool result reported only via the stream (e.g. a tool error). No public API change.

## 0.21.1

### Patch Changes

- 2c6e03f: fix(agents): stream incremental tokens, populate tool output, emit running tool_call

  The SDK↔agents bridge (`createSdkAgentStream` + `translateToolCallEvent`) now forwards
  the streaming + tool data the SDK already produces, fixing three SSE-DX defects:

  - **#40 — token streaming.** `createSdkAgentStream` now passes `SendOptions.onDelta` to
    `agent.send` and merges the incremental `text_delta` tokens into the event stream
    (`mergeDeltaStream`), deduping the complete-assistant text (`sawDelta`) so it is not
    double-emitted. A provider that never calls `onDelta` falls back to the complete-assistant
    text (no loss). Previously the whole round was emitted at once at turn end.
  - **#41 — tool output.** `translateToolCallEvent` now serializes a non-string tool `result`
    (`serializeToolOutput` → JSON, BigInt-safe) instead of dropping it via `asString(...,'')`,
    so object tool results (`{ ok, files }`) reach consumers instead of `''`.
  - **#42 — running tool_call.** The `running` tool status now emits a `tool_call` StreamEvent
    (callId + toolName + input) so UIs can show a running card with args, instead of only the
    terminal `tool_result`.

  Bridge-only; no SDK change, no runtime re-implementation (sdk-runtime.md/G2).

## 0.21.0

### Minor Changes

- 20338f5: `AgentRunnerRunOptions.plugins` now also accepts a `readonly Plugin[]` (an array of code Plugin objects), not only `PluginsSettings` ({ enabled }). Mirrors the loopzero-sdk `AgentOptions.plugins` widen — the runtime already forwards plugin arrays. Lets consumers pass `plugins: [permissionPlugin, cachePlugin]` without an `as unknown as` cast.

## 0.20.0

### Minor Changes

- 45f229a: V4-T: `delegate()` carries the same per-run config surface as `AgentRunner.stream()`.

  `DelegateOptions` gains optional `model`/`cwd`/`plugins`/`providers`/`agents`/`budgetTracker`/`conversationStorage`/`sdkTools`/`retry`/`reflection`/`maxIterations`, and `delegate()` forwards them to `createSdkAgentStream` (the model opt wins over the sub-agent's `@Agent` model) + the reflective loop (retry; custom reflection overriding the strategy-derived ladder/noop; `maxIterations` re-resolves the loop ceiling). The two on-ramps to the shared `runReflectiveLoop` driver now expose the same per-run surface, so a sub-agent inherits the parent's runtime config (providers, mode-selected permission plugin, working dir, pre-built SDK tools). Additive + backward-compatible: absent fields ⇒ byte-identical to before (decorator model only; strategy-derived reflection; no retry). The fields were already accepted by the adapter's `RuntimeOverrides` + the loop's `RunReflectiveLoopConfig` — pure forwarding, no new dependency (Rule 9). Unblocks an app delegating to a sub-agent without losing per-run config.

## 0.19.0

### Minor Changes

- 01e9ea8: V4-S: `plan-act-reflect` defers the continuation decision to the `ReflectionStrategy`.

  `resolveLoopStrategy('plan-act-reflect')`'s `shouldContinue` is now `round < maxIterations` (instead of the `finishReason === 'tool-calls'` gate). The reflective loop ANDs `reflection.continue` with `shouldContinue`, so this lets a custom `ReflectionStrategy` extend even a terminal (`stop`) round — e.g. "you answered without editing any file; make the edit now" — within the iteration ceiling. Backward-compatible with the shipped `ladderReflectionStrategy` (which itself returns `continue: true` only on `tool-calls`, so the observable behavior with the default ladder is unchanged). `react` is unchanged (the `noop` reflection means the strategy stays the gate: continue only on `tool-calls`). Closes the last seam for an app whose reflection ladder fires on final-answer rounds (loopcode's `reflect_no_edit`/`verify`/`fix`).

## 0.18.0

### Minor Changes

- 6d02c56: V4-R: `AgentRunner` accepts an injectable `RoundStreamFactory` via `run-options.streamFactory`.

  `AgentRunnerRunOptions.streamFactory?: RoundStreamFactory` drives the reflective loop with a caller-provided per-round stream INSTEAD of `createSdkAgentStream` (for tests or a custom transport). When set, the SDK-create options (`tools`/`sdkTools`/`model`/`cwd`/...) are not used for that call — the consumer owns the stream. Absent ⇒ the SDK adapter (the default runtime), byte-identical to before. `RoundStreamFactory` (`(message, sessionId) => AsyncIterable<StreamEvent>`) is now exported from the package barrel so consumers can type their factory (the loop DRIVER `runReflectiveLoop` stays internal). Lets an app adopt `AgentRunner.stream()` while keeping its existing stream-injection tests — closes the last adoption seam the loopcode discover found. Additive + backward-compatible; no new dependency.

## 0.17.0

### Minor Changes

- 6ec6124: V4-Q: `AgentRunner` accepts pre-built SDK `CustomTool[]` via `run-options.sdkTools`.

  `AgentRunnerRunOptions.sdkTools?: readonly CustomTool[]` (and `RuntimeOverrides.sdkTools`) forwards already-built SDK tools RAW to `Agent.create.tools`, appended after the `@Tool`-compiled tools, bypassing `defineTool` (which requires a Zod schema). Lets an app whose tools come from imperative SDK factories (`loopzero-sdk-tools` → `CustomTool[]`, JSON-Schema `inputSchema`, no recoverable Zod) adopt `AgentRunner.stream()` — closes the last tool-sourcing gap the loopcode loop-adoption discover found. Additive + backward-compatible: absent ⇒ the compiled-tools path is byte-identical; distinct from `tools` (which REPLACES the compiled set). No new dependency (Rule 9).

## 0.16.0

### Minor Changes

- 208ea7f: V4-P: per-round transient retry in the reflective loop.

  `AgentRunnerRunOptions.retry?: RetryOptions` (and `RunReflectiveLoopConfig.retry`) opt into retrying a transient failure at a round START — the factory creation + first event, before any event is yielded, so a recovered 429/5xx/network blip never re-applies an edit. Reuses the SDK `withRetry` (`loopzero-sdk/retry`, default `isRetryable: isTransientError`), dynamic-imported only when `retry` is set so the loop stays SDK-optional. Once an event is yielded, a throw propagates (exactly-one-terminal + no double-edit preserved). Absent ⇒ single attempt (backward-compatible). Lets a consumer (loopcode) keep its per-continuation-round retry safety when it adopts `AgentRunner.stream()`. No new dependency (Rule 9).

## 0.15.0

### Minor Changes

- d69f7b4: V4-O: forward the SDK reasoning/cache token buckets through the adapter `done` event and `DelegationResult`.

  `realUsageDone` (`createSdkAgentStream`) now reads `reasoningTokens`/`cacheReadTokens`/`cacheWriteTokens` from `RunResult.usage` and includes them on the `done` event (0 when the provider omits them); the reflective loop folds them per round and accumulates them into `DelegationResult` (alongside the V4-N split usage). The typed `DoneEvent.usage` declares the three optional buckets. Additive + backward-compatible: existing fields unchanged, the new fields are optional, absent buckets default to 0. Lets a consumer (loopcode's `LlmUsage`) keep full per-turn usage when it adopts `AgentRunner.stream()` — closes the usage-richness regression the loop-adoption discover found. Reuses the `RunResult.usage` already read by `run.wait()` (Rule 9); no new dependency.

## 0.14.0

### Minor Changes

- 6f1a757: V4-N: the reflective loop now exposes faithful per-round tool calls + split token usage, so a custom `ReflectionStrategy` (and `DelegationResult` consumers) can read the tool-call command, correlate by id, and map split usage.

  - `LoopOutcome.toolCalls` / `DelegationResult.toolCalls` entries now carry `{ id, name, input, output }` — `input` is the tool-call args (correlated from the `tool_call` event by callId), no longer always `{}`, and `id` is the call id.
  - `DelegationResult` now carries `tokensInput` / `tokensOutput` (accumulated across rounds); `tokens` (total) is preserved.

  Additive + backward-compatible (existing fields unchanged; new fields are optional on `DelegationResult`). `consumeOneRound` correlates each round's `tool_call` events (which carry the input/command) with their `tool_result` events (which carry the output) by callId; an unmatched result degrades to `input: {}` (no worse than before). The tool-call id+input half flows on the real SDK path. NOTE: the split-usage half is plumbing — the SDK adapter must emit real per-turn token counts on the `done` event for `tokensInput`/`tokensOutput` to be non-zero (today it emits zeros, unchanged from before; a follow-up). Unblocks a consumer's verify-before-finish / fix-failed-test ladder + tool persistence that need the command and the id.

### Patch Changes

- a4e1c25: V4-N.1: `createSdkAgentStream` now emits the SDK Run's REAL token usage on the `done` event.

  It reads `run.wait()` after the stream and emits one `done` carrying the real `TokenUsage` (`inputTokens`/`outputTokens`/derived `totalTokens`) + `cost`, suppressing the stream's zero-usage `done`. This completes V4-N's split-usage story end-to-end: `DelegationResult.tokens`/`tokensInput`/`tokensOutput` now report real values on the real SDK path (previously hardcoded to 0). An error round skips the `wait()` re-emit (exactly-one-terminal); a `wait()` rejection surfaces as an `error` (fail-loud). Additive; reuses the SDK's documented `run.wait()` (Rule 9); no new dependency.

## 0.13.0

### Minor Changes

- 8811577: V4-M: `AgentRunner.stream()` reflective-loop rounds now share a persisted SDK session, so round N+1 sees what rounds 1..N read and did.

  - Each round resumes the same session via `Agent.getOrCreate(sessionId, { conversationStorage })` with ONE shared `conversationStorage` created per run (default `InMemoryConversationStorage` — per-run, no disk), survivable across the per-round agent dispose.
  - Rounds 2+ no longer re-send the original task — the persisted session carries it; the round-2+ prompt is the reflection block (or a short continuation). Round 1 sends the original message unchanged.
  - New `AgentRunnerRunOptions.conversationStorage` (and `RuntimeOverrides.conversationStorage`) lets an app plug a `FileSystemConversationStorage`/custom adapter for durable cross-run history.

  **Behavior change (fix):** previously each round created a fresh, memoryless agent (history was NOT carried across rounds) — a multi-round reflective loop whose rounds could not see prior tool results. Rounds are now stateful by default. This reuses the SDK's own session-persistence primitives (Rule 9); no new dependency. It unblocks consumers (e.g. a code agent) adopting `AgentRunner.stream()` for continuation loops. The `delegate()` sub-agent path shares the same loop driver, so sub-agent delegation rounds gain session memory too.

## 0.12.0

### Minor Changes

- 47dd837: V4-L.3: `AgentRunner.stream()/run()` complete the per-request `Agent.create` surface with four more `AgentRunnerRunOptions` fields (Axis-A / SWAP), each forwarded to the SDK when present — parallel to the existing `tools`/`model`/`cwd`/`maxIterations`.

  - **`plugins`** (`PluginsSettings`) — per-request plugins (e.g. a permission gate selected by request mode).
  - **`providers`** (`ProviderRoutingSettings`) — per-request provider routing.
  - **`agents`** (`Record<string, AgentDefinition>`) — per-request sub-agent definitions (opts-only; `@SubAgents` compiled agents stay deferred).
  - **`budgetTracker`** (`BudgetTracker`) — per-request SDK budget tracker capping the INNER tool-loop per send (distinct from the OUTER reflective-loop USD `budget`).

  Internals: `createSdkAgentStream`'s per-request parameters are collapsed into a single `RuntimeOverrides` object (subsuming the prior `envModel`/`cwd` positionals) to avoid a parameter explosion; the model now resolves at a single site (`overrides.model ?? compiled.model ?? default`). Backward-compatible (absent fields ⇒ no `Agent.create` key; the 3-arg `createSdkAgentStream` call still compiles); no new dependency. With this slice the full per-request surface loopcode needs is expressible through `AgentRunner`.

## 0.11.0

### Minor Changes

- b1c6a71: V4-L.2: `AgentRunner.stream()/run()` accept three per-request overrides on `AgentRunnerRunOptions` (Axis-A / SWAP), each merge-over-compiled, parallel to the V4-J `tools` override.

  - **`model`** — overrides the compiled model for this call (`opts.model ?? compiled.model ?? default`).
  - **`cwd`** — forwarded into `Agent.create({ local: { cwd } })`, so the SDK populates `SystemPromptContext.cwd` (read by a V4-L.1 `SystemPromptResolver` / `@ProjectContext`). Absent ⇒ no `local.cwd`.
  - **`maxIterations`** — overrides the reflective-loop ceiling for this call by re-resolving the loop strategy (zod-validated — `< 1` throws, never a silent unbounded loop); the build-time strategy is not mutated. Terminal `step_limit` when the override stops a would-continue round.

  All three are backward-compatible (absent ⇒ build-time defaults); a `{ apiKey }`-only call and existing `tools` overrides behave exactly as before. No new dependency.

## 0.10.0

### Minor Changes

- 13a4abc: V4-L.1: `@Agent`'s `systemPrompt` now accepts a per-request `SystemPromptResolver`, not just a static string.

  - `@Agent({ systemPrompt: (ctx) => ... })` declares a prompt COMPUTED per request (from project rules, memory, cwd, etc.); the SDK invokes the resolver each send with the run's `SystemPromptContext`. A plain string still works unchanged (backward-compatible union widening — `string | SystemPromptResolver`).
  - The resolver flows byref through the compile boundary (`compileAgent` → `CompiledAgentOptions.systemPrompt`) into `Agent.create` — no translation, no new dependency (the type is the SDK's own `SystemPromptResolver`).
  - `@ProjectContext` now COMPOSES with a resolver base: env + repo map + project instructions are prepended to the resolved base output (resolve-then-prepend); a failing base resolver propagates (fail-loud). Previously `base` was `string`-only.
  - This is Axis-B (computed-per-request config) of the dynamic-`@Agent` design and closes the long-standing M8 edge case where the decorator could only carry a static prompt. Sub-agent resolver execution remains out of scope (the type is carried, not invoked).

## 0.9.0

### Minor Changes

- 079f725: V4-J + V4-K: two backward-compatible `AgentRunner` hooks that unblock loop adoption by apps with per-request tools and stateful reflection.

  - **V4-J — runtime tool override:** `AgentRunner.stream(message, opts)` / `run(...)` accept `opts.tools?: readonly CompiledTool[]` that replaces the build-time `compiled.tools` for that call only (a consumer selecting tools by request mode/permission). Absent ⇒ the agent's compiled tools (unchanged). Decorators and the compile path are untouched.
  - **V4-K — ReflectionContext:** `ReflectionStrategy.reflect(outcome, ctx?)` now receives a per-run mutable `ReflectionContext` (a generic scratch bag). The reflective loop creates ONE per run and passes the SAME reference to every round, so a stateful custom strategy can accumulate cumulative state (counters, one-shot flags). The framework writes nothing app-specific into it (the strategy owns the contents). `ctx` is optional — shipped `ladderReflectionStrategy`/`noopReflectionStrategy` and existing custom strategies are unaffected.

## 0.8.0

### Minor Changes

- 0620275: V4-D-stream: the reflective `@MainLoop` runtime now streams events live. `AgentRunner` gains a `stream(message, opts)` method that yields each round's events incrementally (the on-ramp for SSE-first apps) while still returning the aggregated result. `run()` is unchanged for callers — it drains the stream internally. Fully backward-compatible: the collect-mode `delegate()` path is untouched.
- 0620275: V4-F: a named, callable `TranscriptCompactionStrategy` authoring layer. `@Compaction('token-budget', { keepTokens })` (and `AgentRunner.builder(...).compaction(...)`) resolve a strategy exposed as `runner.compaction`, which the app calls directly — `runner.compaction?.compact(messages, { summarize })`. The `'token-budget'` strategy delegates to the SDK's `compactTranscript` (no reimplementation — the SDK owns the algorithm); the app keeps when-to-compact and the summarize callback. Compaction is opt-in (`runner.compaction` is `undefined` when undeclared); the builder override wins over the decorator. Requires `loopzero-sdk >= 2.9.0` (the `keepTokens` token-budget mode).

## 0.7.0

### Minor Changes

- V4-D — `@MainLoop` react/plan-act-reflect loops gain two outer-loop terminals on `LoopStrategy`, surfaced on `DelegationResult.finishReason`: `no_progress` (the loop ends when the agent repeats the same round signature — sorted, key-canonical tool-call set + text — for 2 consecutive rounds, so a stuck agent no longer drains the whole `maxIterations` budget) and `step_limit` (the loop reports when it stopped at the `maxIterations` ceiling, distinct from a natural `stop`, and injects a graceful "summarize, no more tools" prompt hint on the final round — modeled on opencode's `MAX_STEPS_PROMPT`). Both fire on both on-ramps (`delegate()` + `AgentRunner`) via the shared `runReflectiveLoop`; no new dependency, no `loopzero-sdk` change. Derived from the codex/opencode agent-loop study — neither implements no-progress, so it is a loopzero value-add.

## 0.6.0

### Minor Changes

- d9012b4: V4-B/V4-C — `@MainLoop({ strategy })` gets a real multi-round reflective runtime (was metadata-only). A Zod-validated `LoopStrategy`/`ReflectionStrategy` contract + a shared `runReflectiveLoop` driver give the strategy field execution: `simple-chat` ⇒ one round (unchanged); `react`/`plan-act-reflect` ⇒ multi-round bounded by `maxIterations` (forced terminal at the ceiling), with a degenerate/empty round terminating as `stop`. Both on-ramps — `delegate()` (decorator) and `AgentRunner.builder()` (imperative twin) — route through the same driver, so the runtime metric, cumulative budget, typed errors and result shape are identical (ADR D4). The loop lives in the bridge while the model call stays in the SDK `Run.stream()` (no second runtime, ADR 0031). Modeled on Mastra's `agentic-loop`/`stopWhen` + `maxSteps` ceiling.

  Also fixes the `event-translator` against the real `loopzero-sdk` `SDKMessage` union: assistant content is read from `msg.message.content`, the cloud-run status enum is matched UPPERCASE (`FINISHED`/`CANCELLED` → done, `ERROR`/`EXPIRED` → error — fail-loud), `tool_call` uses `call_id`, and `thinking` reads `msg.text`. Previously a live SDK run returned an empty response and silently swallowed `ERROR`. The adapter's fallback `done` is now conditional so a translated `FINISHED` does not double-emit the terminal.

## 0.5.0

### Minor Changes

- fa1518b: M8 — declarative decorators get SDK-backed runtime. `@Skills`, `@ContextWindow`, and `@ProjectContext` are no longer metadata-only: the bridge compiles each into a native `loopzero-sdk` `Agent.create()` field (`skills` → `SkillsSettings`, `@ContextWindow` → `ContextSettings.maxTokens`, `@ProjectContext` → a `systemPrompt` resolver composing the env block + repo map + nearest `LOOPZERO.md` via `loopzero-sdk-tools` + `loopzero-sdk/project`), and the SDK executes it (the bridge compiles; the SDK runs — `sdk-runtime.md`). Decorator knobs with no native SDK mapping now emit a stable `LOOPZERO_AGENT_*_METADATA_ONLY` warning at compile time instead of silently doing nothing. Requires `loopzero-sdk >= 2.5.0`; adds `loopzero-sdk-tools` as an optional peer.
