# loopzero-agent-store

Agents of a [LoopZero](https://www.npmjs.com/package/loopzero) app whose instructions, model and tools are
edited while the app runs. Each change is saved as a version, runs get the active one, and activating an
earlier version is the rollback.

```bash
npm install loopzero-agent-store loopzero-agents zod
```

## A stored agent

```ts
// server/agent-store.ts
import { AgentBuilder } from 'loopzero-agents'
import { defineAgentStore } from 'loopzero-agent-store'
import { createPostgresAgentStorage } from 'loopzero-agent-store/postgres'

export const store = defineAgentStore({
  storage: createPostgresAgentStorage({ pool }),
  base: AgentBuilder.create()
    .model('anthropic/claude-sonnet-5-5')
    .system('Never promise a refund.')
    .tool(findOrder)
    .tool(refund)
    .approval('refund', { question: 'Refund this order?' })
    .build(),
  models: ['anthropic/claude-sonnet-5-5', 'openai/gpt-5.2'],
})
```

```ts
// agents/support.ts, served at /api/agents/support
import { store } from '../server/agent-store.js'

export const policy = 'public'
export default store.agent('support')
```

```ts
await store.create({ id: 'support', config: { instructions: 'Answer in one line.' } })
await store.activate('support', 1)

const { version } = await store.update('support', {
  config: { instructions: 'Answer in one line. Link the help page.' },
  author: 'ana',
  note: 'people ask for the link',
})
await store.activate('support', version)
await store.activate('support', 1) // back to the first one
```

The active version is read from the storage at the start of each run, so an activation reaches every
instance at once. A run that is waiting for an approval continues with the version active when the answer
arrives.

`store.remove('support')` forgets the agent and its versions.

## What can be edited

A configuration is data. It names tools and models and cannot define any, so whoever edits an agent chooses
among what the code offers:

| Field | Meaning |
|---|---|
| `instructions` | The text every run gets, after the `system` of the base agent, which cannot be edited |
| `blocks` | More text, each block under its own conditions |
| `tools` | Which of the base agent's tools this one has. Absent: all of them. Approvals stay as the code set them |
| `model` | One of `models`, or any with `models: 'any'` |
| `maxIterations` | The ceiling of steps in a run |
| `details` | What the app keeps with the version, such as a display name. A run never reads it |

The base agent's guardrails, hooks and everything else apply to every stored agent. A configuration that
names something the store does not offer is refused when it is saved, with an `AgentConfigError`.

## Blocks with conditions

```ts
export default store.agent('support', {
  context: async (run) => ({ plan: await planOf((await run.subject?.())?.id) }),
})

await store.update('support', {
  config: {
    instructions: 'Answer in one line.',
    blocks: [
      { name: 'priority', content: 'Offer a call.', when: [{ key: 'plan', is: ['team', 'enterprise'] }] },
      { name: 'upsell', content: 'Mention the Team plan once.', when: [{ key: 'plan', is: 'free' }] },
    ],
  },
})
```

A block is in the prompt when all its conditions hold. `is` takes a value, a list of accepted values, or
`null` for a key that is absent. When the prompt passes `maxInstructionChars` (100,000 by default), the block
with the lowest `priority` is cut first and `onWarn` is told.

## Routes and the devtools tab

```ts
// server/routes/agent-store/index.ts, and the same in server/routes/agent-store/[...path].ts
import { createAgentStoreHandler } from 'loopzero-agent-store'
import { defineRoute } from 'loopzero/server'
import { store } from '../../agent-store.js'

const handle = createAgentStoreHandler(store, { author: async (request) => await emailOf(request) })
const route = defineRoute({
  policy: ({ subject }) => isEditor(subject),
  handler: ({ request }) => handle(request),
})
export { route as GET, route as POST }
```

The handler does not decide who may call it. Whoever reaches it can change what your agents say, so give the
routes a `policy`. With them in place, the "stored agents" tab of the LoopZero devtools lists the versions
and activates them.

| Request | Body |
|---|---|
| `GET /api/agent-store` | |
| `POST /api/agent-store` | `{ id, config, note? }` |
| `GET /api/agent-store/:id` | |
| `POST /api/agent-store/:id/versions` | `{ config, note?, basedOn? }` |
| `POST /api/agent-store/:id/activate` | `{ version }` |

Send `basedOn`, the version the person started from, and a change somebody else saved meanwhile is answered
with a 409 instead of being overwritten.

## Storage

`createInMemoryAgentStorage()` is for tests and development. `createPostgresAgentStorage({ pool })` creates
`loopzero_stored_agents` and `loopzero_stored_agent_versions` on first use. `createSqliteAgentStorage({ path })`
from `loopzero-agent-store/sqlite` keeps the agents of an app on one server in one file. All three pass the same
suite, and `AgentStorage` is the interface for one of your own.
