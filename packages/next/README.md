# loopzero-next

Serves the [LoopZero](https://github.com/getloopscale/loopzero) agents of an app from a Next.js app router.

```bash
npm install loopzero-next loopzero loopzero-agents loopzero-sdk
```

```ts
// app/api/agents/[...path]/route.ts
import { loopzeroRoutes } from 'loopzero-next'

export const { GET, POST, PUT, OPTIONS } = loopzeroRoutes({
  subject: async (request) => userOf(request), // { id } or null
})
```

```ts
// next.config.ts
import { withLoopZero } from 'loopzero-next'

export default withLoopZero({})
```

`agents/support.ts` then answers on `POST /api/agents/support`, where `useAgent('support')` looks for it. To
serve the agents elsewhere, put the route in that folder and pass its path as `prefix`.

`withLoopZero` keeps the LoopZero packages out of the bundle, because they import the agent files at run
time, and adds those files to a traced output. It takes `{ agentsDir }` when the agents are not in `agents/`.

The route needs the Node.js runtime, which is the default. Agent cards and the OAuth metadata of an MCP agent
live under `/.well-known`; to publish them, export the same handlers from `app/.well-known/[...path]/route.ts`.

Each agent exports who may use it (`export const policy`). `subject` tells LoopZero who is asking, from what
your own authentication left on the request; without it everybody is anonymous, and an agent whose policy is
not `'public'` refuses them.

A POST needs the `X-LoopZero-Action: 1` header, which `useAgent` sends. Set `csrf: 'off'` only when
something in front of this route already stops cross-site requests.

## Limits

- The `agents/` directory is read once, at start. Restart the server after you add an agent.
- `loopzero.config.ts`, `server/` and LoopZero plugins are not read. Rate limits and logging are your app's.
