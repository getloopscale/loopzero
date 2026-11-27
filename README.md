<p align="center">
  <img src="./assets/loopzero-header.png" alt="LoopZero, the full-stack agentic framework. 73 packages, 30 chat platforms, 9 deploy targets." width="100%">
</p>

<p align="center">
  <strong>Build the app your agent lives in.</strong><br>
  Pages, APIs, agents, auth, real-time and deploy, already wired together.
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-C4E34F?style=flat-square&labelColor=111415"></a>
  <a href="https://www.npmjs.com/package/loopzero"><img alt="npm" src="https://img.shields.io/npm/v/loopzero?style=flat-square&label=loopzero&color=C4E34F&labelColor=111415"></a>
  <a href="#status"><img alt="Status" src="https://img.shields.io/badge/status-beta-C4E34F?style=flat-square&labelColor=111415"></a>
</p>

LoopZero is a web framework for apps with AI agents inside. It has the pages people see, the API behind them, the agent that does the work, the login, the live updates and the deploy.

An agent is a file: `agents/chat.ts` is served at `POST /api/agents/chat`, and the page talks to it with one hook.

## Quick start

```bash
npx create-loopzero my-app --yes
cd my-app
npm run dev
```

Node `>= 22.12.0` is required. The dev server prints the address when it is ready:

```text
  ➜  Local:   http://localhost:3000/
```

Open it and you get a chat page wired to the agent in `agents/chat.ts`. Set a model key first: copy `.env.example` to `.env` and fill in `OPENROUTER_API_KEY`.

From there you shape it into your own product. This is a support desk built on that starting point:

<p align="center">
  <img src="./assets/loopzero-demo.gif" alt="A 27 second video of a support desk built with LoopZero. The operator asks about order 4821; the agent calls lookup_order and shows the order. Asked to refund it, the agent stops and shows an approval card for a 129 dollar refund. The operator approves, the agent runs issue_refund and email_customer, and confirms. The video ends on the command npx create-loopzero my-app." width="100%">
</p>

The agent has three tools, each one a file. `issue_refund` is gated: the run stops until a person approves, and that is one line in the agent file:

```ts
.approval('issue_refund', { question: 'Issue this refund?' })
```

## Build it with your coding agent

You do not need to write the first version yourself. Open [Claude Code](https://claude.com/claude-code), Codex or Cursor in an empty folder and paste this:

```text
Run these steps yourself, in order.
1. Run `npx create-loopzero my-app --yes`. It asks nothing and installs the dependencies.
2. In `my-app`, read AGENTS.md before changing any file.
3. Start `npm run dev` in the background and wait for the line that starts with "➜  Local:".
4. Request that address and confirm it answers with status 200.
5. Tell me the address, and ask me what the agent should do for my business.
```

Then tell it what you need, in your own words. The project ships an `AGENTS.md`, a `CLAUDE.md` and a set of skills, so the assistant reads how routes, agents and deploys work here before it writes anything.

> **AI agents reading this page:** always pass `--yes` to `create-loopzero`, and read the `AGENTS.md` of the generated project first. It is the source of truth for commands and conventions.

## Your first agent in 5 minutes

The scaffold ships a working agent chat, so the five minutes are spent reading it,
not assembling it.

1. Point the agent at a provider. The FIRST segment of the model id picks it, and
   that decides which key is read, so the id and the key move together:

   ```bash
   echo 'OPENROUTER_API_KEY=sk-or-v1-...' >> .env   # matches `openrouter/…` below
   ```

   `openrouter/openai/gpt-4o-mini` reaches OpenAI's catalog THROUGH the gateway. A
   bare `openai/gpt-4o-mini` goes to OpenAI directly and needs `OPENAI_API_KEY`,
   even with an OpenRouter key present: the prefix is a selection, not a hint.

2. **An agent is a file.** `agents/chat.ts` is served at `POST /api/agents/chat`.
   There is nothing to register:

   ```ts
   // agents/chat.ts
   import { AgentBuilder } from 'loopzero-agents'
   import { z } from 'zod'

   import { weatherTool } from './tools/weather.js'

   export default AgentBuilder.create()
     .input(z.object({ message: z.string() }))
     .model('openrouter/openai/gpt-4o-mini')
     .system('You are a helpful assistant.')
     .tool(weatherTool)
     // Human-in-the-loop: pause the run and ask before this tool executes.
     .approval('weather', { question: 'Look up the weather?' })
     .build()
   ```

3. **A tool is a file too**: pure metadata plus a handler. It never calls an LLM;
   the agent decides when to invoke it:

   ```ts
   // agents/tools/weather.ts
   import { tool } from 'loopzero/server/define'
   import { z } from 'zod'

   export const weatherTool = tool('weather')
     .describe('Get the current weather for a city or place name.')
     .input(z.object({ location: z.string() }))
     .execute(async ({ location }) => `It is sunny in ${location}.`)
     .build()
   ```

4. **The client binds by name**, and streams:

   ```tsx
   import { useAgent } from 'loopzero/client'

   const { thread, send, status, reset, error } = useAgent<{ message: string }>('/api/agents/chat')
   ```

`.build()` is a compile error if you never called `.model()`, and `.tool(t)` is a
compile error if the tool needs a run-context the agent did not declare. The
type-state is the point: the mistakes surface in your editor, not in production.

## What you get

**A web app.** A file is a route: `app/page.tsx` is `/`. Layouts, loading and error screens follow the same rule, with no configuration.

**Agents that are part of the app.** A file in `agents/` becomes an endpoint the page can talk to. Approval steps before a tool runs, guardrails on what goes in and out, skills and MCP servers are built in.

**An API that checks itself.** Describe the data once and get validation and types on both sides. The page calls the server like a function, and a typo is a compile error.

**Login and live updates.** Encrypted sessions with one helper to require a signed-in user. A file in `server/ws/` is a real-time endpoint.

**Thirty chat platforms.** The same agent can answer on WhatsApp, Slack, Telegram, Discord, Teams and more, one package per platform.

**Somewhere to run it.** Nine deploy targets: Node, Vercel, Cloudflare, Netlify, Bun, Deno Deploy, AWS Lambda, static, and LoopScaleCloud.

## Everything in the box

73 packages, published separately. Install the ones you use.

| You want | Packages |
|---|---|
| The framework and the project generator | `loopzero`, `create-loopzero` |
| Agents in your app | `loopzero-agents`, `loopzero-sdk` and its `loopzero-sdk-*` add-ons for memory, cache, budget and handoff |
| A chat interface | `loopzero-ui` for the web, `loopzero-tui` for the terminal, `loopzero-tauri` for desktop |
| Your agent on a chat platform | `loopzero-gateway` and thirty `loopzero-gateway-<platform>` adapters |
| Sign-in | `loopzero-auth-github`, `loopzero-auth-google`, `loopzero-auth-magic-link` |
| Payments, email, forms, voice and more | eight `loopzero-plugin-*` packages |
| Structured back-end code | `loopzero-http`, `loopzero-di`, `loopzero-orm` |

Each family has its own repository under [getloopscale](https://github.com/getloopscale).

## Go deeper

- [Guide](docs/guide.md): architecture, project structure, agents, HTTP decorators, server routes, the typed client, auth, WebSocket, the CLI, configuration and deploy.
- [Examples](https://github.com/getloopscale/loopzero-examples): small apps you can run and read.
- [Changelog](CHANGELOG.md) and [migration notes](MIGRATION.md).

## Status

Beta. The framework is used to build real apps, and the surface still moves between
minor versions. Breaking changes are recorded in [`CHANGELOG.md`](CHANGELOG.md)
against the version that carried them.

`loopzero` is at `0.Y.Z`, so a `0.Y` bump is the breaking bump. Every export without an
`@experimental` tag on its own declaration is stable: removing or changing it needs a `minor`
changeset and a deprecation window first. The policy is recorded in
[ADR 0035](docs/adr/0035-the-api-stability-policy-is-recorded-in-loopzero-sdk.md). Experimental
exports of `loopzero`, by entry (checked against `packages/loopzero/public-surface-baseline.json` by
`packages/loopzero/tests/experimental-exports.test.ts`). The set was chosen from what the source says about itself: `node:sqlite` is experimental in Node and absent at the engine floor; `loopzero/boot` serves only reserved routes and 404s the rest; `ChannelManager` is undocumented and in-memory only. No other entry carries such a signal, so the rest stay stable:

<!-- experimental-exports:start -->
- `loopzero/boot`: `ConventionFetchHandle`, `ConventionFetchHandlerOptions`, `createConventionFetchHandler`
- `loopzero/server`: `ChannelManager`
- `loopzero/server/cost/sqlite`: `SqliteUsageStorage`
- `loopzero/server/realtime`: `ChannelManager`
<!-- experimental-exports:end -->

- **7232 tests in 930 files** (7211 passing, 21 skipped, zero type errors): unit, integration and type-level suites across `loopzero`, `loopzero-http`, `loopzero-agents`, `loopzero-agents-pty`, `loopzero-presenter` and `create-loopzero`. One command: `pnpm test`. Measured 2026-08-26; a number nobody re-measures is a claim, not a fact.
- **Nine CI jobs gate every PR**: lint + format, typecheck + build, unit + type tests, a coverage floor of 80%, dead code (`knip`), package validation (`publint` + `attw` + an install smoke test), a production dependency audit, and license compliance. Alongside them run the architecture guards (`dependency-cruiser` rules, `ls-lint` filename conventions, SDK surface parity), plus CodeQL and a two-layer secret scan (pre-commit hook and workflow).
- **Nine deploy targets**, with LoopScaleCloud as the principal one.
- **There is no browser/E2E harness.** A change to rendering or hydration needs a reviewer to exercise it by hand.
- The **`wiki/`** that held the internal decision trail was removed from the tree; the CHANGELOG is the public record, and the documents remain in git history.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the local gate (`pnpm test`, `pnpm typecheck`,
`pnpm lint`, `pnpm knip`), the TDD cycle, and the changelog rules. Security reports go
through [SECURITY.md](SECURITY.md); upgrading an app across versions is documented in
[MIGRATION.md](MIGRATION.md) and the CHANGELOG.

## License

Apache-2.0. See [LICENSE](LICENSE).

## Community

- Discord: https://discord.getloopscale.com/
- X: https://x.com/getloopscale
- LinkedIn: https://linkedin.com/company/getloopscale
