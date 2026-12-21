# loopzero-presenter

## 0.3.0

### Minor Changes

- e4db27e: A served agent can now resume a tool that paused its own call with `ctx.suspend(payload)` (`loopzero-sdk` 0.21.0). When the run ends with a paused call and the app has a durable approval store, the call is stored as an approval and the client gets a `tool-approval-request` whose detail carries `suspendedPayload`, the value the tool passed. `POST /api/agents/<name>/approve/<id>` with `{ approved: true, payload }` runs the tool again with `payload` as its `ctx.resumeData`; a payload the tool's `resumeSchema` rejects answers 400 `TOOL_RESUME_DATA_INVALID` and the approval stays pending. A paused subagent call is answered the same way, with `payload: { toolDecisions }`. The approvals listing shows `suspendedPayload`, `WireToolApproval` carries it, and `loopzero-agents` exports `OnToolSuspended`, the hook `streamAgentUIMessages` takes as `onToolSuspended`. The payload of a call a gate deferred still never reaches the tool. (#172)

## 0.2.1

### Patch Changes

- c209c5c: `createWireReader` puts the `refusal` a `data-tool-refusal` frame announces on that call's failed `tool-result`, as `readMessageStream` already did. It dropped the frame, so a call a person refused through `awaitApproval` reached `runHeadlessTurn` and every other reader of the canonical event as a generic tool error with no `refusal`. (#163)

## 0.2.0

### Minor Changes

- 2cabc09: The oldest supported Node is 22.19. It was 22.12.

## 0.18.3

### Patch Changes

- 6b21aee: Widen the declared `loopzero-sdk` range to `<16`, so these packages install next to SDK 14 and 15 (15.2.0 is the one tested).

## 0.18.2

### Patch Changes

- 0c21fb4: The declared `loopzero-sdk` range now admits 12.x, which adds log export to `registerTelemetry`.
- e600f00: Widen the declared `loopzero-sdk` range to `<14`, so SDK 12 and 13 are admitted (#2861).
- 3cf41ee: The `loopzero-sdk` peer range is widened to `<13`, so `loopzero-sdk@12.0.0` is supported. The capability map is measured against it, and LoopClaw flushes its output mask through the `flush` of the `wrapStreams` handle that 12.0.0 adds.

## 0.18.1

### Patch Changes

- 194e124: Widen the `loopzero-sdk` range to `<12` so projects on SDK 10 and 11 install without `--force`.

## 0.18.0

### Minor Changes

- 88d3d87: The optional `loopzero-sdk` peer is now `>=5.3.0 <10`, so npm installs the presenter next to SDK 6 through 9 without `--legacy-peer-deps`. The presenter imports only the `InteractionUpdate` and `BuiltinToolName` types from the SDK, and 9.1.0 still exports both.

## 0.17.0

### Minor Changes

- 4a234f3: Add `foldTranscript`, `EMPTY_TRANSCRIPT` and the `TranscriptState`, `TranscriptItem` and `TranscriptTool` types: a pure, terminal-final fold of `AgentOutputEvent` into render state (messages, reasoning, tool cards with a status and a `ToolResultView`, and an error).
- c5e3952: Added `readTurnMetadata` to `loopzero-presenter/wire`, which reads a `finish` chunk's usage, cost, model and `stopReason` as a typed `WireTurnMetadata`, dropping fields of the wrong type. A client can now tell a turn cut at `step_limit` or `no_progress` from one that finished.

### Patch Changes

- e28f5b8: Tighten the SDK `RunTimelineEvent` compatibility test so it translates a real event.

## 0.16.0

### Minor Changes

- 6e1791d: Add `fromRunTimelineEvent`, `createRunTimelineState` and `flushRunTimeline`: the door from the SDK's `run.events()` timeline into `AgentOutputEvent`. Streamed text and reasoning are not repeated, tool lifecycle points are deduplicated by id, and a tool result is held until the other report can mark it failed.

## 0.15.0

### Minor Changes

- 5f102db: Mark the `loopzero-sdk` and `zod` peers optional so the UI kits can import the root entry, which loads neither at runtime. Only `loopzero-presenter/wire` needs `zod`.
- c46c058: `loopzero-presenter` now exports `pendingApprovals`, `readPendingApproval` and `PendingApproval`, the one projection of outstanding approvals off the wire thread. `loopzero-agents` imports it instead of keeping a private copy; `PendingApproval` is still exported from `loopzero-agents/client`.
- 8d53eb9: `foldTurnLifecycle` takes `messageBoundary: 'tool-call'` to emit the preamble before a tool call as its own message item, and a failed tool result closes its item with `isError`. New `contentChunkFromEvent` and `finalMessageOf` convert canonical events and return the text after the last tool call.
- 8f1f165: A tool result the SDK reported as `permission_denied` now carries a typed `refusal` (`ToolRefusal`: `by`, `reason?`). `loopzero-presenter` adds `ToolRefusal`, `AgentToolResultEvent.refusal` and the transient `WIRE_TOOL_REFUSAL_PART` (`data-tool-refusal`); `readMessageStream` sets `refusal` on the tool part. `loopzero-agents` maps the SDK `source` (`file_hook` → `hook`; `plugin`, `fork_whitelist` → `plugin`) onto `ToolResultEvent.refusal`. The message the model reads is unchanged.

## 0.14.0

### Minor Changes

- 3811739: Add the `loopzero-presenter/diff` subpath: one unified-diff model (`parseUnifiedDiff`, `foldDiffLines`, `segmentWords`, `pairIntraLines`, `DiffParseError`) for both UI kits. The root entry stays dependency-free.
- 8d43d6a: Add `TOOL_KINDS` and `toolKindOf`: one exact-match table of known tool names (the TUI's measured list plus the SDK builtins `shell`, `memory_search`, `memory_get`) giving each tool's kind and target input keys.

## 0.13.0

### Minor Changes

- 27de3e9: Add `readToolResult`, which reads any tool result (a string or an object, in either shell dialect) into one `ToolResultView`: shell output with an exit code, a diff, an error, or text.

## 0.12.0

### Minor Changes

- 5d55198: Add `createWireReader`, a stateful wire reader that attaches the `data-error-code` code to the next `error` event and tracks tool names, and export `WIRE_ERROR_CODE_PART` from `loopzero-presenter/wire`.

### Patch Changes

- 2aacc53: `fromSdkMessage` now reports a tool call with a non-zero `result.exitCode` (failed, timed out, vetoed, unknown tool) as `isError: true`, matching `loopzero-agents`. It used to read only `status`, which the SDK sets to `completed` for every finished call.

## 0.11.0

### Minor Changes

- 1c3553b: `ChatPresenter` can stream previews. Set `supportsEdit: true` when the channel can edit a sent message: text events then emit provisional `ChatMessage`s marked `preview: true`, at most one per `previewIntervalMs` (default 1000; `now` injects a clock), and the turn's final message carries `replacesPreview: true` so the adapter edits the earlier message instead of sending a new one. Without `supportsEdit` a turn still emits one message.

## 0.10.0

### Minor Changes

- 54d87cf: Add `ChatPresenter` — the fourth surface, beside `ui-message-stream`, `terminal` and `json`.

  The defect it closes was observed on a real phone: a reply arrived as `"TheHi! 👋"`, the `"The"`
  being a fragment of the model's reasoning, because a hand-written loop took every frame carrying a
  delta. `AgentOutputEvent` is a discriminated union of eight variants and the presenter switches over
  it, so the compiler refuses to let a variant be forgotten. The guarantee is structural rather than
  disciplinary, which is the whole argument for a presenter on this surface.

  It emits exactly ONE message per turn and never splits. A chat surface has no line to rewrite, so
  there is nothing to emit until `finish()`; and all eight gateway splitters already split inside
  `sendMessage`, so a presenter that pre-split would double-split — a no-op almost always, changing
  behaviour only when a chunk lands exactly on the boundary, in production, with no signal from
  either side. Length is the adapter's decision and always was.

  It knows nothing about any platform. Dialect translation is injected, so `loopzero-presenter` keeps
  `dependencies: {}` and the framework acquires no dependency on a gateway package;
  `OutboundMessage` is matched structurally for the same reason. `loopzero-gateway` exports
  `toDialect(text, platform)` for callers that want the pairing, done at the composition root.

  An `error` event becomes a fixed sentence — neither `message` nor `code` reaches the channel, since
  both may carry internal detail, and silence on a channel is indistinguishable from an agent that
  ignored the person. `tool-call`, `tool-result` and `status` are dropped by default; whether a chat
  surface should show them is a product decision, and adding them later breaks nothing.

## 0.9.0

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

## 0.9.0-next.0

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

## 0.8.0

### Minor Changes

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

### Patch Changes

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

## 0.7.0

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

## 0.5.0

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

## 0.4.0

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

## 0.2.0

### Minor Changes

- 70a4daa: Presentation layer (M49): new `loopzero-presenter` package — the canonical `AgentOutputEvent` (narrow-waist normalized event) + the `Presenter` Strategy contract + registry + `UIMessageStreamPresenter` (the web surface) + `fromSdk` source translator. `loopzero-agents` now composes its web `UIMessageStream` path over the shared presenter (`presentUIMessageStream`), replacing the inline `translateToUIMessageStream` (removed — the public export is now `presentUIMessageStream`). Behavior is byte-identical (the full existing web test corpus — unit + M1 E2E — passes unchanged against the new path). This closes the web/terminal translation duplication surfaced by dogfooding agent-builder; terminal/JSON presenters follow in M50/M51. No backward-compat shim (owner-approved clean break).
