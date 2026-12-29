# loopzero-connect

Accounts the users of a [LoopZero](https://www.npmjs.com/package/loopzero) app connect, such as their mailbox
or their issue tracker. Each user signs in to the provider once, and the agent's MCP tools then run with the
access of whoever is asking.

```bash
npm install loopzero-connect loopzero
```

## Define the providers

```ts
// server/connections.ts
import { defineConnections, oauthProvider } from 'loopzero-connect'
import { createPostgresConnectionStore } from 'loopzero-connect/postgres'

export const connections = defineConnections({
  store: createPostgresConnectionStore({ pool }),
  secret: process.env.CONNECTIONS_SECRET!, // 32 characters or more: `openssl rand -hex 32`
  providers: {
    github: oauthProvider({
      authorizationUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId: process.env.GITHUB_CLIENT_ID!,
      clientSecret: process.env.GITHUB_CLIENT_SECRET!,
      scopes: ['repo'],
      mcpUrl: 'https://api.githubcopilot.com/mcp/',
    }),
  },
})
```

For a remote MCP server that says where to sign in, its address is enough. `mcpProvider` reads the server's
sign-in and registers your app there:

```ts
linear: mcpProvider({ url: 'https://mcp.linear.app/mcp', clientName: 'My app' }),
```

GitHub and Google do not register apps by themselves (seen on 2026-12-29). Without `client`, connecting one
of them comes back with `connect_error=client_required`:

```ts
gmail: mcpProvider({
  url: 'https://gmailmcp.googleapis.com/mcp/v1',
  clientName: 'My app',
  client: { id: process.env.GOOGLE_CLIENT_ID!, secret: process.env.GOOGLE_CLIENT_SECRET! },
  scopes: ['https://www.googleapis.com/auth/gmail.modify'],
  authorizationParams: { access_type: 'offline', prompt: 'consent' },
}),
```

An app that people install on their own server can have each of them create its GitHub App with one click.
`githubAppForm` gives the form your page sends to GitHub, and `createGitHubApp(code)` exchanges what GitHub
returns with for the `client`, and for the address where the person chooses the repositories.

## Add the routes

```ts
// server/routes/connect/[...path].ts, served at /api/connect
import { createConnectHandler } from 'loopzero-connect'
import { defineRoute } from 'loopzero/server'
import { connections } from '../../connections.js'

const handle = createConnectHandler(connections, {
  basePath: '/api/connect',
  userId: async (request) => (await sessionOf(request))?.userId ?? null,
  onError: (error) => console.error(error),
})

export const GET = defineRoute({ policy: 'public', handler: ({ request }) => handle(request) })
```

`userId` decides who is connecting, and nobody gets a 401. Link your page to
`/api/connect/github/start?returnTo=/settings`. After the consent page the user is back at `/settings` with
`connected=github`, or with `connect_error=<code>`. Register
`https://<your app>/api/connect/github/callback` as the redirect URI at the provider. Behind a proxy that
changes the host, set `origin`.

## Give the tools to an agent

```ts
// agents/assistant.ts
import { AgentBuilder, defineAgentSource } from 'loopzero-agents'
import { connections } from '../server/connections.js'

export const policy = ({ subject }) => subject !== null

export default defineAgentSource(async (run) => {
  const user = await run.subject?.()
  const servers = user ? await connections.connectionTools({ userId: user.id }) : {}
  return AgentBuilder.create().model('anthropic/claude-sonnet-5-5').mcp(servers).build()
})
```

`connectionTools` takes the user from your server, never from the request body or the model. It returns one
MCP server for each provider, or for the ones in `providers`. When the user has not connected one of them, it
throws a `ConnectionRequiredError` whose `provider` says which. To offer only what is connected, ask first:

```ts
const connected = (await connections.list(user.id)).filter((one) => one.connected)
const servers = await connections.connectionTools({
  userId: user.id,
  providers: connected.map((one) => one.provider),
})
```

A token with less than five minutes left is refreshed before the run, once, even when several instances ask
for it together. A run that outlives its token gets the provider's refusal from then on.

| `reason`     | Why the user has to connect                             |
| ------------ | ------------------------------------------------------- |
| `missing`    | They never did, or disconnected                         |
| `expired`    | The provider ended the grant. The connection is removed |
| `unreadable` | It was saved with another `secret`                      |

`connections.disconnect(userId, provider)` forgets the credentials. With a `revocationUrl` it then revokes
them at the provider too.

## Through Composio

[Composio](https://composio.dev) runs the consent and keeps the tokens for the toolkits it has:

```ts
import { composioToolkit } from 'loopzero-connect'

const providers = {
  gmail: composioToolkit({ apiKey: process.env.COMPOSIO_API_KEY!, toolkit: 'gmail' }),
}
```

Each user gets a Composio session limited to that toolkit and to the account they connected. The project key
stays on your server. Composio's remote shell is off; `session` takes the other fields of its
[session API](https://docs.composio.dev/reference/api-reference/tool-router/postToolRouterSession), such as
`{ preload: { tools: 'all' } }`.

## What is stored

Credentials are encrypted with `secret` together with the user and the provider they belong to, so a row
copied to another user does not open. `createSqliteConnectionStore({ path })` from
`loopzero-connect/sqlite` keeps the connections of an app on one server in one file. `createInMemoryConnectionStore()` is for development: a restart
disconnects everyone.

## Checks

The flow runs in the tests against a local OAuth server with single-use refresh tokens, a local MCP server and
PostgreSQL. The Composio provider was written from its API reference and has not run against Composio.

## License

Apache-2.0
