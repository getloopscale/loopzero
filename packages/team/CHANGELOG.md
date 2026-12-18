# loopzero-team

## 0.2.0

### Minor Changes

- daf9b1b: `decide` takes a `key`: a later call with the same gate, scope and key returns the first call's result and stores no second record, so a redelivered job neither asks the bot again nor leaves the owner two requests. A keyed request still waiting is sent to `notifyOwner` again with the same id. `TeamStore` gains `insertIfAbsent`, which both bundled stores implement; a custom store needs it too ([#143](https://github.com/getloopscale/loopzero/issues/143)).

## 0.1.0

### Minor Changes

- b3d856c: New package: a team of bots whose gates the owner, a bot or a fixed outcome decides. `defineTeam` declares the cast and the gates, each with a Zod schema for its outcome and a policy for the autopilot on and off. `createTeamRuntime` decides a gate with `decide`, asking the bot with the context marked as untrusted data, and applies the owner's answer once with `answer`. Requests and decisions are kept in memory or in PostgreSQL.
