# loopzero-fastify

Serves the [LoopZero](https://github.com/getloopscale/loopzero) agents of an app from a Fastify server that
already exists.

```bash
npm install loopzero-fastify loopzero loopzero-sdk
```

```ts
import Fastify from 'fastify'
import { loopzeroAgents } from 'loopzero-fastify'

const app = Fastify()

await app.register(
  loopzeroAgents({
    projectRoot: process.cwd(),
    prefix: '/ai', // `agents/support.ts` answers on POST /ai/support
    subject: (request) => (request.user ? { id: request.user.id } : null),
  }),
)
```

On the client, `useAgent('/ai/support')`.

Register it on the app itself and give the prefix to `loopzeroAgents`, not to `register`. Your hooks run for
its routes, and the headers they set are kept. The body parsers of your own routes do not change.

Each agent exports who may use it (`export const policy`). `subject` tells LoopZero who is asking, from what
your own authentication left on the request; without it everybody is anonymous, and an agent whose policy is
not `'public'` refuses them.

A POST needs the `X-LoopZero-Action: 1` header, which `useAgent` sends. Set `csrf: 'off'` only when
something in front of this route already stops cross-site requests.

## Limits

- The `agents/` directory is read once, at start. Restart the server after you add an agent.
- `loopzero.config.ts`, `server/` and LoopZero plugins are not read. Rate limits and logging are your app's.
