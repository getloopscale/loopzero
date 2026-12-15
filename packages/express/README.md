# loopzero-express

Serves the [LoopZero](https://github.com/getloopscale/loopzero) agents of an app from an Express server that
already exists.

```bash
npm install loopzero-express loopzero loopzero-sdk
```

```ts
import express from 'express'
import { loopzeroAgents } from 'loopzero-express'

const app = express()

app.use(
  loopzeroAgents<express.Request>({
    projectRoot: process.cwd(),
    prefix: '/ai', // `agents/support.ts` answers on POST /ai/support
    subject: (req) => (req.user ? { id: req.user.id } : null),
  }),
)
```

On the client, `useAgent('/ai/support')`.

Mount it at the root of the app, not under a path: `prefix` says where the agents are, and every other
request goes on to the next middleware. It works before or after `express.json()`, with Express 4 and 5, and
with anything that takes a Connect middleware. The tests run on Express 5.

Each agent exports who may use it (`export const policy`). `subject` tells LoopZero who is asking, from what
your own authentication left on the request; without it everybody is anonymous, and an agent whose policy is
not `'public'` refuses them.

A POST needs the `X-LoopZero-Action: 1` header, which `useAgent` sends. Set `csrf: 'off'` only when
something in front of this route already stops cross-site requests.

## Limits

- The `agents/` directory is read once, at start. Restart the server after you add an agent.
- `loopzero.config.ts`, `server/` and LoopZero plugins are not read. Rate limits and logging are your app's.
