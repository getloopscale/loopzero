<p align="center">
  <img src="./assets/loopzero-header.png" alt="LoopZero, the full-stack agentic framework. 75 packages, 30 chat platforms, 9 deploy targets." width="100%">
</p>

<h1 align="center">Build the app your agent lives in.</h1>

<p align="center">
  LoopZero is an open-source TypeScript framework for building agent products.<br>
  Build your own coding agent. Build your own assistant on WhatsApp and Slack.<br>
  Build a web product with an agent inside. Or use ours today: LoopCode and LoopClaw ship in this repository.
</p>

<p align="center">
  <a href="#start-in-one-command"><strong>Quick start</strong></a> ·
  <a href="#build-your-own-or-use-ours"><strong>What you can build</strong></a> ·
  <a href="#the-code"><strong>The code</strong></a> ·
  <a href="#the-ecosystem"><strong>Ecosystem</strong></a> ·
  <a href="docs/guide.md"><strong>Guide</strong></a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache--2.0-C4E34F?style=flat-square&labelColor=111415"></a>
  <a href="https://www.npmjs.com/package/loopzero"><img alt="npm" src="https://img.shields.io/npm/v/loopzero?style=flat-square&label=loopzero&color=C4E34F&labelColor=111415"></a>
  <a href="#status"><img alt="Status" src="https://img.shields.io/badge/status-beta-C4E34F?style=flat-square&labelColor=111415"></a>
</p>

<p align="center">
  <img src="./assets/loopzero-demo.gif" alt="A 34 second video. A terminal runs npx create-loopzero my-app, the project is created and the dev server starts. Then a support desk built on that project: the operator asks about order 4821, the agent calls lookup_order and shows the order. Asked to refund it, the agent stops and shows an approval card for a 129 dollar refund. The operator approves, the agent runs issue_refund and email_customer, and confirms." width="100%">
</p>

<table>
  <tr>
    <td align="center"><strong>75</strong><br>packages</td>
    <td align="center"><strong>43</strong><br>model providers</td>
    <td align="center"><strong>30</strong><br>chat platforms</td>
    <td align="center"><strong>9</strong><br>deploy targets</td>
    <td align="center"><strong>3</strong><br>interfaces: web, terminal, desktop</td>
    <td align="center"><strong>Apache-2.0</strong><br>your keys, your servers</td>
  </tr>
</table>

<p align="center"><strong>Thirty platforms, one package each.</strong></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/gateways-on-dark.svg">
    <img src="./assets/gateways-on-light.svg" alt="The thirty chat platforms LoopZero connects to: Slack, Discord, Telegram, WhatsApp, Microsoft Teams, Google Chat, Signal, iMessage, Matrix, Mattermost, e-mail, SMS, LINE, X, Twitch, IRC, Nostr, WeChat, WeCom, QQ, Yuanbao, Feishu and Lark, Zalo, Zalo Personal, Nextcloud Talk, Synology Chat, Tlon, Raft, Buzz and ClickClack." width="100%">
  </picture>
</p>

## Start in one command

```bash
npx create-loopzero my-app --yes
cd my-app
npm run dev
```

Node `>= 22.12.0` is required. The dev server prints the address when it is ready:

```text
  ➜  Local:   http://localhost:3000/
```

Open it and you have a working app: a chat page talking to an agent that streams its answers and calls tools. It answers only once it has a model key, so before the first message copy `.env.example` to `.env` and fill in `OPENROUTER_API_KEY`. The generated agent uses an `openrouter/…` model, so an Anthropic or OpenAI key alone will not make it answer; [step 1 below](#your-first-agent-in-5-minutes) shows how to switch. Without a key the page shows a 500 that names the missing variable, and so does the terminal running `npm run dev`. To try it without paying, make a key on a free OpenRouter account and also set `LLM_MODEL=openrouter/openrouter/free` in `.env`: OpenRouter's free router picks one of its free models for each request, so answers vary and the daily limit is low.

## Let your coding agent build it

You do not need to write the first version yourself. Open [Claude Code](https://claude.com/claude-code), Codex or Cursor in an empty folder and paste this:

```text
Run these steps yourself, in order.
1. Run `npx create-loopzero my-app --yes`. It asks nothing and installs the dependencies.
2. In `my-app`, read AGENTS.md before changing any file.
3. Start `npm run dev` in the background and wait for the line that starts with "➜  Local:".
4. Request that address and confirm it answers with status 200.
5. Tell me the address, and ask me what the agent should do for my business.
```

Then describe what you need in your own words: "an agent that answers questions about my menu and takes bookings", "a desk where my team approves refunds".

Every project ships an `AGENTS.md`, a `CLAUDE.md` and a set of skills, so the assistant reads how routes, agents and deploys work here before it writes a line. One file is one route or one agent, which leaves it little to guess.

> **AI agents reading this page:** always pass `--yes` to `create-loopzero`, and read the `AGENTS.md` of the generated project first. It is the source of truth for commands and conventions.

## Build your own, or use ours

Every agent product people love is a model loop wrapped in a lot of product: an interface, tools, permissions, memory, sessions, channels. The loop is a weekend. The product around it takes a team months, and that is the part LoopZero hands you as open-source TypeScript you own.

LoopZero exists to raise the bar for building agents: a serious one should be the work of days, and good enough to ship under your name.

Two finished products in this repository are the proof. Use them as they are, or fork them and make them yours.

### Build your own coding agent

Claude Code and Codex set the standard for coding in a terminal. [**LoopCode**](apps/loopcode) is ours, in that style, built entirely with LoopZero. Every part of it is yours to read, change and ship.

<p align="center">
  <img src="./assets/loopcode-demo.gif" alt="A 38 second recording of LoopCode in a terminal. Asked to fix failing tests in a small repository, it reads the files, asks for approval before running npm test, shows the patch to src/cart.js as a diff and asks again before writing it, then reruns the tests and reports that both pass." width="100%">
</p>

A real session, sped up: the model, the approvals and the diff are what LoopCode printed.

- An interactive terminal UI and a headless CLI over one agent core.
- 46 slash commands, sessions you can resume, subagents, hooks, MCP servers and a review mode.
- Three sandbox modes, from read-only to full access, and an approval policy for what the agent may run.
- It reads Claude Code's `settings.json` and the `.claude/` rules, agents and skills, so a repository set up for Claude Code needs no migration.

```bash
npx lpzcode "explain this repository"
```

The npm package is `lpzcode`; it installs the `loopcode` and `lpzcode` commands. The first prompt needs a model: set `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or open the UI with `npx lpzcode` and sign in with `/login`. With a key from a free OpenRouter account, `npx lpzcode -m openrouter/openrouter/free "..."` answers at no cost. To build it from source, see [`apps/loopcode`](apps/loopcode#running-it).

Need a coding agent today? Use LoopCode. Want one with your model, your tools, your rules and your brand? Fork it.

### Build your own assistant, on every channel

[**LoopClaw**](apps/loopclaw) is a personal assistant in the style of Hermes Agent and OpenClaw, running on your own server. One agent answers where you already write: Telegram, Discord, Slack, WhatsApp, Microsoft Teams, Google Chat, Signal, iMessage, Matrix, e-mail, SMS and more.

<p align="center">
  <img src="./assets/loopclaw-demo.gif" alt="A 29 second recording of LoopClaw's WebChat page. Asked to plan Monday to Wednesday of a launch week, it answers with three bullets per day; asked to turn Wednesday into a checklist, it rewrites that day as three unchecked items. The page shows a menu with channels and schedules, the model in the top bar and a status line." width="100%">
</p>

A real conversation, sped up, on the WebChat page LoopClaw serves from its own port.

- Runs as a background service on Linux, macOS and Windows, or as a container.
- Remembers across conversations, with a built-in store or mem0, Honcho and Supermemory.
- Runs scheduled jobs, speaks MCP, and serves the Agent Client Protocol so an editor such as Zed can use it.

```bash
npm i -g loopclaw
loopclaw onboard   # asks for the model, the key and who may talk to it
loopclaw start
```

To build your own in place of installing ours, start from the assistant template. It is three plain `.mjs` files with no build step, on the same `loopzero-*` packages LoopClaw uses:

```bash
npx create-loopzero ada --preset=assistant
cd ada
node main.mjs onboard   # asks for the model, its key and the web chat port
node main.mjs           # the assistant is running
node main.mjs token     # prints the link that opens the web chat
```

Open the link and write to it. It remembers what you tell it across conversations and restarts, reads the skills under `skills/`, and stops cleanly on Ctrl-C. To talk to it on Telegram and have it send you things on a schedule, run `node main.mjs onboard --telegram --force` with a bot token from @BotFather and your user id; only you are answered. `assistant.mjs` holds all of the wiring, in about 200 lines, and is the file to change.

### Build a web product with an agent inside

The video at the top of this page is a support desk for a small store. The agent looks up the order. Asked for a refund, it stops and waits, because a refund is money and a person approves it. Then it refunds and emails the customer, and every step shows on the side as it happens.

The same parts make a booking assistant, an internal tool with a login, an analyst over your data, or a desktop app. [One command](#start-in-one-command) starts yours.

## The code

An agent is one file. This one is the support agent from the video, served at `POST /api/agents/chat`:

```ts
// src/server/agents/chat.ts
import { AgentBuilder } from 'loopzero-agents'
import { z } from 'zod'

import { emailCustomerTool, issueRefundTool, lookupOrderTool } from './tools/orders.js'

export default AgentBuilder.create()
  .input(z.object({ message: z.string() }))
  .model('openrouter/openai/gpt-4o-mini')
  .system('You are the support agent of a small online store.')
  .tool(lookupOrderTool)
  .tool(issueRefundTool)
  .tool(emailCustomerTool)
  .approval('issue_refund', { question: 'Issue this refund?' }) // a person decides
  .build()
```

A tool is a typed function. The model sees the description and the input schema:

```ts
// src/server/agents/tools/orders.ts
import { tool } from 'loopzero/server/define'
import { z } from 'zod'

export const lookupOrderTool = tool('lookup_order')
  .describe('Look up an order by its number.')
  .input(z.object({ orderId: z.string() }))
  .execute(async ({ orderId }) => JSON.stringify(await db.orders.find(orderId)))
  .build()
```

The page talks to the agent with one hook. Streaming, the thread and pending approvals come from it:

```tsx
// src/app/page.tsx
import { useAgent } from 'loopzero/client'

const { thread, send, status, pendingApprovals, approve } = useAgent('chat')

send({ message: 'Order 4821 arrived broken. What do we have on it?' })
approve(pendingApprovals[0].approvalId, { approved: true })
```

To put the same agent on a chat platform, add one package per platform, for example `loopzero-gateway-whatsapp` or `loopzero-gateway-slack`.

## Your first agent in 5 minutes

The project from the [quick start](#start-in-one-command) already has a working agent chat, so the five minutes go into reading it and changing it.

1. **Give it a model key.** The first segment of the model id picks the provider, and the provider decides which key is read, so the id and the key change together:

   ```bash
   echo 'OPENROUTER_API_KEY=sk-or-v1-...' >> .env   # matches `openrouter/…`
   ```

   `openrouter/openai/gpt-4o-mini` reaches OpenAI's models through OpenRouter. A bare `openai/gpt-4o-mini` goes to OpenAI directly and needs `OPENAI_API_KEY`, even when an OpenRouter key is present.

2. **Read the agent.** `src/server/agents/chat.ts` is served at `POST /api/agents/chat`. There is nothing to register: the file is the route. It is an `AgentBuilder.create()` chain that ends in `.build()`, and it has the same shape as the support agent in [The code](#the-code), with a weather tool in place of the order tools.

3. **Change a tool.** Tools live in `src/server/agents/tools/`. A tool never calls a model; the agent decides when to use it. Edit `weather.ts`, or copy it to add your own, and pass it to `.tool()` in the agent file.

4. **See it in the page.** `src/app/hooks/use-transcript.ts` calls `useAgent('/api/agents/chat')`, which streams the answer and holds the thread. The short form `useAgent('chat')` is typed from your agent files.

The mistakes show up in your editor, not in production: `.build()` is a compile error if you never called `.model()`, and `.tool(t)` is a compile error if the tool needs a run context the agent did not declare.

## How it fits together

```mermaid
flowchart TB
  subgraph surfaces [Where people meet the agent]
    web["Web<br>loopzero-ui"]
    term["Terminal<br>loopzero-tui"]
    desk["Desktop<br>loopzero-tauri"]
    chat["30 chat platforms<br>loopzero-gateway"]
  end
  fw["loopzero<br>pages, API, login, real-time, deploy"]
  ag["loopzero-agents<br>agents as files, approvals, guardrails"]
  sdk["loopzero-sdk<br>agent runtime: tools, MCP, memory, subagents, budget"]
  models["Your keys<br>43 model providers"]
  web --> fw
  term --> ag
  desk --> fw
  chat --> ag
  fw --> ag --> sdk --> models
```

Each layer works alone. Use the SDK in a script, the terminal components in your own CLI, or a gateway in a server you already have. The framework is what joins them into one project.

## What you get

**The agent runtime.** Tools, MCP servers with OAuth, subagents, workflows, memory, cost budgets and session resume, on 43 model providers with your own keys.

**A person stays in charge.** Any tool can wait for approval before it runs. Guardrails check what goes into the agent and what comes out, and a policy on each agent says who may run it.

**The web product.** A file is a route, layouts and error screens included. Describe your data once and the page calls the server like a function, checked on both sides.

**Accounts, payments and the rest.** Sessions, GitHub and Google sign-in, magic links, payments, e-mail, forms, real-time collaboration and voice are packages.

**Interfaces that already exist.** React components for chat, tool calls, approvals and cost meters. The same for the terminal, with diffs and an agent timeline.

**Somewhere to run it.** Node, Vercel, Cloudflare, Netlify, Bun, Deno Deploy, AWS Lambda, static files or LoopScaleCloud.

**Built for coding agents.** Conventions over configuration, one file per concern, and instructions for the assistant inside every project.

## The ecosystem

75 packages across nine repositories, published separately. Install the ones you use.

| Repository | What it gives you | Packages |
|---|---|---|
| [**loopzero**](https://github.com/getloopscale/loopzero) (this one) | The framework, the project generator, agents in the app, the desktop shell, and the LoopCode and LoopClaw products | `loopzero`, `create-loopzero`, `loopzero-agents`, `loopzero-agents-pty`, `loopzero-http`, `loopzero-host`, `loopzero-presenter`, `loopzero-remote`, `loopzero-tauri`, `lpzcode`, `loopclaw` |
| [**loopzero-sdk**](https://github.com/getloopscale/loopzero-sdk) | The agent runtime you own end to end: `Agent.create`, `prompt`, `stream`, `resume`, 43 providers, MCP, subagents, workflows | `loopzero-sdk` and add-ons for memory, cache, budget, handoff, tools, PTY, ACP, the CLI, Postgres storage and a skills registry |
| [**loopzero-ui**](https://github.com/getloopscale/loopzero-ui) | React components for agent interfaces: chat threads, streaming messages, tool-call cards, permission dialogs, token and cost meters, model pickers | `loopzero-ui` |
| [**loopzero-tui**](https://github.com/getloopscale/loopzero-tui) | The same for the terminal, on React and Ink: streaming chat, tool cards, diffs, agent timeline, cost metrics | `loopzero-tui` |
| [**loopzero-gateways**](https://github.com/getloopscale/loopzero-gateways) | Your agent on the channels people already use, with one contract for all of them | `loopzero-gateway` and thirty `loopzero-gateway-<platform>` adapters |
| [**loopzero-plugins**](https://github.com/getloopscale/loopzero-plugins) | Sign-in, payments, e-mail, forms, real-time, voice, canvas and a database layer | three `loopzero-auth-*` and eight `loopzero-plugin-*` |
| [**loopzero-di**](https://github.com/getloopscale/loopzero-di) | Dependency injection and structured back-end code for larger apps | `loopzero-di`, `loopzero-di-agent`, `loopzero-orm` |
| [**loopzero-skills**](https://github.com/getloopscale/loopzero-skills) | A Claude Code plugin that teaches the assistant the real LoopZero API, so it writes code that compiles | plugin |
| [**loopzero-examples**](https://github.com/getloopscale/loopzero-examples) | Small apps you can run and read, each installed from npm as a stranger would | examples |

<details>
<summary><strong>The thirty chat platforms</strong></summary>

<br>

Slack, Discord, Telegram, WhatsApp, Microsoft Teams, Google Chat, Signal, iMessage, Matrix, Mattermost, e-mail, SMS, LINE, X, Twitch, IRC, Nostr, WeChat, WeCom, QQ, Yuanbao, Feishu and Lark, Zalo, Zalo Personal, Nextcloud Talk, Synology Chat, Tlon, Raft, Buzz and ClickClack.

</details>

## Questions people ask

**Is this a library or a framework?** Both. Every package works alone, and `loopzero` is the framework that joins them. Start with `loopzero-sdk` in a script and move to the full app later, or the other way around.

**Can I really build my own Claude Code with it?** LoopCode is that, and its source is in [`apps/loopcode`](apps/loopcode). It uses the same packages you install.

**Which models work?** 43 providers through `loopzero-sdk`, with your own keys. The first part of the model id picks the provider: `anthropic/…`, `openai/…`, or `openrouter/…` for one key and many models.

**What does it cost?** The framework is free under Apache-2.0. You pay your model provider for what the agent uses, and your host for where it runs.

**Do I need to know how to code?** It helps, and it is no longer required to start. With a coding agent you describe the product and review what it builds. The project is plain TypeScript, so a developer can take over at any point.

**Is it ready for production?** It is in beta. Real apps run on it, and the API can still change between minor versions. The [Status](#status) section says what is stable.

## Go deeper

- [Guide](docs/guide.md): architecture, project structure, agents, HTTP decorators, server routes, the typed client, auth, WebSocket, the CLI, configuration and deploy.
- [Examples](https://github.com/getloopscale/loopzero-examples): small apps you can run and read.
- [Changelog](CHANGELOG.md) and [migration notes](MIGRATION.md).

## Status

Beta. The framework is used to build real apps, and the API can still change between minor versions. Breaking changes are recorded in [`CHANGELOG.md`](CHANGELOG.md) against the version that carried them.

`loopzero` is at `0.Y.Z`, so a `0.Y` bump is the breaking bump. Every export is stable unless its declaration carries an `@experimental` tag, and a stable export gets a deprecation window before it changes or goes away. [ADR 0035](docs/adr/0035-the-api-stability-policy-is-recorded-in-loopzero-sdk.md) records the policy.

These are the experimental exports today, and a test keeps the list in step with the public surface. Each one says why in the source: `node:sqlite` is itself experimental in Node, `loopzero/boot` serves only reserved routes, and `ChannelManager` is in-memory only.

<!-- experimental-exports:start -->
- `loopzero/boot`: `ConventionFetchHandle`, `ConventionFetchHandlerOptions`, `createConventionFetchHandler`
- `loopzero/server`: `ChannelManager`
- `loopzero/server/cost/sqlite`: `SqliteUsageStorage`
- `loopzero/server/realtime`: `ChannelManager`
<!-- experimental-exports:end -->

- **18515 tests in 2290 files**, with zero type errors: unit, integration and type-level suites across `loopzero`, `loopzero-http`, `loopzero-agents`, `loopzero-agents-pty`, `loopzero-presenter`, `loopzero-remote`, `loopzero-host`, `loopzero-tauri`, `create-loopzero` and LoopClaw. One command: `pnpm test`. Measured 2026-12-10: 18142 passed, 367 skipped and 4 failed. Three of the failures were timeouts on a loaded machine, and the fourth is a stale public-surface baseline ([#80](https://github.com/getloopscale/loopzero/issues/80)). A number nobody re-measures is a claim, not a fact.
- **CI gates every PR**: lint and format, typecheck and build, unit and type tests with a coverage floor of 80%, a typecheck of a freshly generated app, dead code (`knip`), package validation (`publint`, `attw` and an install smoke test), a production dependency audit, license compliance, and checks that the changelog and the code citations in the docs are current. Alongside them run the architecture guards (`dependency-cruiser` rules, `ls-lint` filename conventions, SDK surface parity), CodeQL and a secret scan in both the pre-commit hook and a workflow.
- **Nine deploy targets**, with LoopScaleCloud as the principal one.
- **There is no browser/E2E harness.** A change to rendering or hydration needs a reviewer to exercise it by hand.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the local gate (`pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm knip`), the TDD cycle and the changelog rules. Security reports go through [SECURITY.md](SECURITY.md). Upgrading an app across versions is documented in [MIGRATION.md](MIGRATION.md) and the CHANGELOG.

## License

Apache-2.0. See [LICENSE](LICENSE).

## Community

If LoopZero is useful to you, a star on this repository helps other people find it.

- Slack: https://www.getloopscale.com/slack
- X: https://x.com/getloopscale
- LinkedIn: https://linkedin.com/company/getloopscale
