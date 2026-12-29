# loopzero-board

A work board for [LoopZero](https://www.npmjs.com/package/loopzero) agents. Cards enter by hand or from a
webhook, an agent works on a card in each phase until a goal is reached, and a card goes only where its phase
allows.

```bash
npm install loopzero-board loopzero-agents
```

## Define the board

```ts
// server/board.ts
import { Agent } from 'loopzero-agents'
import { createBoardEngine, defineBoard } from 'loopzero-board'
import { createPostgresBoardStore } from 'loopzero-board/postgres'

const board = defineBoard({
  phases: [
    { key: 'triage', nextPhases: ['build'] },
    {
      key: 'build',
      runner: {
        instructions: 'You fix bugs in this repository. Open a pull request.',
        goal: 'A pull request with a passing test is open.',
        agent: ({ instructions, tools, sessionId }) =>
          Agent.getOrCreate(sessionId, {
            model: { id: 'anthropic/claude-sonnet-5-5' },
            systemPrompt: instructions,
            tools: [...tools],
          }),
        options: { maxTurns: 10, judgeModel: 'anthropic/claude-haiku-5-5' },
      },
      tools: [editFile, openPullRequest],
      nextPhases: ['review', 'triage'],
      outcomes: { completed: 'review', blocked: 'triage' },
      autoStart: true,
    },
    { key: 'review', nextPhases: ['done', 'build'] },
    { key: 'done' },
  ],
})

export const engine = createBoardEngine({ board, store: createPostgresBoardStore({ pool }) })
```

The agent of a phase is asked again until a judge model finds the `goal` reached, finds it impossible, or a
limit in `options` runs out. `outcomes` says where the card goes then: `completed`, `blocked`, `failed` or
`budget_limited`. `options` can be a function of the work, asked each time it starts, for a judge model or a limit
that changes while the app runs. Without an entry it stays for a person, and `card.results` says how the work ended.

A phase whose work needs no model has a `handler` in place of the `runner`, such as one that tells somebody the
result:

```ts
{ key: 'report', handler: ({ card }) => sendEmail(card.results.at(-1)?.response), autoStart: true }
```

A string it returns is the result's `response`, and an error stops the card. A restart can call it again for the same
work, with the same `sessionId`.

Phases that send a card back to each other would go on, and cost, for as long as they disagree. After
`maxAutomaticMoves` (10) in a row the card stops until a person moves it.

On one server, `createSqliteBoardStore({ path })` from `loopzero-board/sqlite` keeps the cards in one file, with
no database to run.

## Cards and moves

```ts
const { card } = await engine.addCard({ title: 'Login fails on iOS', phase: 'triage' })

await engine.requestMove({
  cardId: card.id,
  to: 'build',
  requestId: crypto.randomUUID(),
  by: 'ana',
})
```

`details` keeps your own data with the card, such as `{ assignee: 'ana' }`. The agent of a phase reads it in
`card.details`.

A move to a phase that is not in `nextPhases` throws a `MoveRejectedError`, with the phases that are, and the
card stays. The same `requestId` sent twice moves the card once. Moving a card while its agent works discards
that work at the end of the turn. `engine.start(cardId)` starts the agent of a phase without `autoStart`, or
again after it stopped.

The engine does not decide who may move a card. Call it from routes with a `policy`, and take `by` from the
session.

## Cards from a webhook

```ts
// server/webhooks/github.ts
import { createIntake, githubSource, intakeRoute } from 'loopzero-board'
import { defineWebhook, github } from 'loopzero/server/webhook'
import { engine } from '../board.js'

export default defineWebhook({
  verify: github({ secret: process.env.GITHUB_WEBHOOK_SECRET! }),
  handler: createIntake(engine, {
    source: githubSource,
    routes: [
      intakeRoute({
        on: 'issues.opened',
        when: ({ payload }) => payload.issue?.user?.login === 'ana',
        target: 'build',
      }),
      intakeRoute({ on: 'issues.opened', target: 'triage' }),
    ],
  }),
})
```

The first route that matches decides. An issue or a pull request has one card, so a delivery that GitHub
repeats finds the card it made. For another service, `source` is a function from the delivery to
`{ name, card: { key, title, body }, payload }`.

Anyone who can open an issue writes the text of its card, and the agent reads it. Send strangers' issues to a
phase where a person looks first, as above, and give each phase only the tools it needs.

## Work that outlives a deploy

By default the work runs in this process. For an app with one process and a store that lasts, call
`await engine.resume()` when it starts: what a restart interrupted goes on with the same `sessionId`. With
several processes, give the work to a job instead:

```ts
export const engine = createBoardEngine({
  board,
  store,
  schedule: async (work) => {
    await jobs.enqueue({ name: 'board-work', input: work, idempotencyKey: workKey(work) })
  },
})

// server/jobs/board-work.ts
export default defineJob<CardWork>('board-work', {
  maxRunSeconds: 3600,
  handOffOnShutdown: true,
  handler: ({ input, signal }) => engine.run(input, { signal }),
})
```

`jobs` is the backend in `loopzero.config.ts`, such as a `PostgresJobBackend`. When a worker stops, another
one continues the card with the same `sessionId`, so an agent that keeps its sessions goes on with the same
conversation.

## Show it

`LaneBoard` of [`loopzero-ui`](https://www.npmjs.com/package/loopzero-ui) takes any lanes:

```tsx
<LaneBoard
  lanes={board.phases.map(({ key }) => ({
    id: key,
    label: key,
    cards: cards
      .filter((card) => card.phase === key)
      .map(({ id, title, state }) => ({ id, title, footer: state })),
  }))}
/>
```

## Checks

The tests run the engine with a local model server as the judge, a LoopZero job, an agent of the SDK, signed
GitHub deliveries made locally, and PostgreSQL. No paid model and no real GitHub webhook has run it.

## License

Apache-2.0
