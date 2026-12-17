# loopzero-team

## 0.1.0

### Minor Changes

- b3d856c: New package: a team of bots whose gates the owner, a bot or a fixed outcome decides. `defineTeam` declares the cast and the gates, each with a Zod schema for its outcome and a policy for the autopilot on and off. `createTeamRuntime` decides a gate with `decide`, asking the bot with the context marked as untrusted data, and applies the owner's answer once with `answer`. Requests and decisions are kept in memory or in PostgreSQL.
