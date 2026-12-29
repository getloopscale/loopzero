# loopzero-team

A team of bots for a [LoopZero](https://www.npmjs.com/package/loopzero) app. You declare the cast and
the gates where work stops for a decision. Each gate says who decides it: the owner, a bot of the
cast, or nobody (a fixed outcome). An autopilot switch per scope picks between the gate's policy with
the autopilot on and its policy with it off.

```bash
npm install loopzero-team zod
```

## Declare the team

Each gate declares the shape of its decision as a Zod schema. Every outcome, whether it comes from
the code, a bot or the owner, is checked against it.

```ts
// server/team.ts
import { defineTeam } from 'loopzero-team'
import { z } from 'zod'

const review = z.object({
  decision: z.enum(['approve', 'revise', 'reject']),
  notes: z.string().optional(),
})

export const studio = defineTeam({
  bots: [
    { handle: 'scriptwriter', name: 'Scriptwriter', role: 'Hook, beats and voice-over', instructions: '...' },
    { handle: 'director', name: 'Creative director', role: 'Checks every stage against the brief', instructions: '...' },
  ],
  gates: {
    'approve-script': {
      question: 'Lock this script?',
      outcome: review,
      autopilot: { by: 'bot', bot: 'director' },
      // Without `manual`, the gate goes to the owner while the autopilot is off.
    },
    'publish-blog': {
      question: 'Publish this article?',
      outcome: z.object({ approved: z.boolean() }),
      autopilot: { by: 'auto', outcome: { approved: true } },
      manual: { by: 'owner', via: ['slack'] },
    },
  },
})
```

`defineTeam` throws a `TeamError` when two bots share a handle (`duplicate_bot`), when a gate names a
bot outside the cast (`unknown_bot`) and when an automatic outcome does not fit its gate's schema
(`invalid_outcome`). The same checks hold in the types.

## Decide a gate

```ts
import { createTeamRuntime } from 'loopzero-team'
import { createPostgresTeamStore } from 'loopzero-team/postgres'

export const team = createTeamRuntime({
  team: studio,
  store: createPostgresTeamStore({ pool }),
  // Ask a bot with your own agent and return its reply as text.
  ask: (handle, message) => askBot(handle, message),
  autopilot: (scope) => isAutopilotOn(scope),
  notifyOwner: (request) => sendApprovalButtons(request),
  // Called once when the owner answers a pending request.
  onDecided: (decision, request) =>
    queue.enqueue('approve-video', {
      runId: request.subject.id,
      stepId: request.gate,
      payload: decision.status === 'decided' ? decision.outcome : undefined,
    }),
})

const decision = await team.decide('approve-script', {
  scope: videoId,
  subject: { kind: 'video', id: videoId },
  context: await videoState(videoId),
})

if (decision.status === 'decided') {
  // decision.outcome fits the gate's schema; decision.by is 'auto', 'bot:director' or 'owner:<id>'.
  await queue.enqueue('approve-video', { runId: videoId, stepId: 'approve-script', payload: decision.outcome })
}
// Otherwise it is { status: 'waiting', requestId }: the gate went to the owner.
```

`decide` resolves by the policy of the gate:

- `{ by: 'auto', outcome }` decides at once with that outcome.
- `{ by: 'bot', bot }` asks the bot. The message carries the gate's question, the JSON schema of the
  outcome and the `context`, and the bot answers `{"outcome": ..., "reason": "..."}`. A reply that is
  not JSON or does not fit the schema throws a `TeamError` with code `invalid_bot_outcome`. Nothing is
  decided then, and the gate does not fall back to an approval.
- `{ by: 'owner', via? }` stores a pending request, calls `notifyOwner` and returns `waiting`.

Pass `policy` on one call to use it in place of the gate's, for example to send a fourth round of
revisions to the owner. The switch is not read then.

```ts
await team.decide('approve-script', { scope: videoId, subject, policy: { by: 'owner' } })
```

### Context is untrusted

The `context` reaches the bot between tags with a random name, after an instruction not to follow
anything written inside it. Material from a customer or a web page can carry instructions meant for
the bot, and the wrapper keeps them marked as data. To write your own wrapper, pass
`wrapContext: (context) => string` to `createTeamRuntime`.

## Answer for the owner

```ts
const result = await team.answer(requestId, { outcome: { decision: 'approve' }, by: ownerId, reason: 'Good hook.' })
// 'settled' the first time, 'not_pending' when the request was already answered
```

The outcome is checked against the gate's schema, and an outcome that does not fit throws
`invalid_outcome` and leaves the request pending. Of two answers to the same request, only one
settles and only that one calls `onDecided`. When `onDecided` throws, `answer` throws too and the
decision stays recorded.

## The record

The store keeps every request of a scope, pending or decided, with who decided, when and why:

```ts
const trail = await store.list(videoId)
// [{ id, gate, scope, subject, context, question, requestedAt, decision?: { outcome, by, reason, decidedAt } }]
```

`createInMemoryTeamStore()` keeps it in the process. `createPostgresTeamStore({ pool, tablePrefix })`
from `loopzero-team/postgres` keeps it in the table `<prefix>_team_gates`, created on first use, and
takes any `pg.Pool`-compatible pool. For an app on one server, `createSqliteTeamStore({ path })` from
`loopzero-team/sqlite` keeps it in one file, with no database to run.

## License

Apache-2.0
