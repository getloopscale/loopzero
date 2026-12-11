# `create-loopzero`

Scaffold a [LoopZero](https://github.com/getloopscale/loopzero) app — a working agent chat, wired end to
end.

```bash
npx create-loopzero my-app
cd my-app
npm run dev
```

The project installs with the package manager that ran the command (`--use-pnpm`, `--use-yarn` or
`--use-bun` picks another), and its README uses the same one.

Node `>= 22.12.0` is required; the CLI checks before it writes anything.

## What you get

The default scaffold is not a placeholder. The thread streams real replies, the example tools run
(weather over HTTP, local time with no network), and the approval prompt really gates the
side-effecting one.

```
my-app/
├── src/
│   ├── server/
│   │   ├── agents/
│   │   │   ├── chat.ts     # the agent → POST /api/agents/chat
│   │   │   ├── prompts/    #   persona
│   │   │   ├── tools/      #   capabilities
│   │   │   ├── skills/     #   procedures loaded on demand
│   │   │   └── hooks/      #   run around tool calls
│   │   └── routes/         # API routes
│   ├── app/                # file-based routing (page/layout/loading/error/not-found)
│   └── shared/agent.ts     # branding, one source of truth
├── docs/                   # ARCHITECTURE · CUSTOMIZATION · ENVIRONMENT
└── loopzero.config.ts
```

Point it at a provider before the first run — `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, or
`OPENAI_API_KEY` in `.env` (start from `.env.example`).

To try it without paying, make a key on a free OpenRouter account and add
`LLM_MODEL=openrouter/openrouter/free` to `.env`. OpenRouter's free router then picks one of its
free models for each request; the answers vary and the daily limit is low.

## Surfaces

The same agent, three frontends — only the transport differs:

```bash
npx create-loopzero my-app                      # web (default) — HTTP transport
npx create-loopzero my-app --surface=tui        # terminal (Ink) — in-process transport
npx create-loopzero my-app --surface=cli        # one-shot command: prompt in, answer out
npx create-loopzero my-app --surface=desktop    # desktop (Tauri) — channel transport
```

## Presets

A preset is a different starting point, picked with `--preset=<name>`.

| Preset | What it creates |
|---|---|
| `bot` | the web app, with two unattended agents, a schedule and an approval seam layered over it |
| `daemon` | a long-running agent app on `loopzero-host`: a config file, a login service and a Dockerfile, with no web app |
| `assistant` | a personal assistant: a web chat, Telegram, memory, skills and scheduled jobs, with no web app |

`daemon` and `assistant` are templates of their own, so they cannot be combined with `--template`, `--bare`, `--surface`, `--example` or `--backend`.

### `--preset=assistant`

```bash
npx create-loopzero ada --preset=assistant
cd ada
node main.mjs onboard
node main.mjs
node main.mjs token     # the link that opens the web chat
```

```
ada/
├── assistant.mjs       # the agent's options, the web chat, the channel, the scheduler
├── app.mjs             # the name and the settings it reads
├── main.mjs            # onboard, token, daemon, and running
└── skills/
    └── daily-briefing/SKILL.md
```

There is no build step and no framework server: `node main.mjs` is the assistant. Each capability comes from a package.

| Capability | From |
|---|---|
| web chat | `createWebChat` of `loopzero-host/web-chat` |
| channel and who may talk | `createChannelAssistant` of `loopzero-host/channel-assistant`, `loopzero-gateway-telegram`, `createAgentHandler` of `loopzero-gateway-agent` |
| memory | the `memory` option of `loopzero-sdk`, and `loopzero-memory-loopmem` when a LoopMem server is configured |
| skills | the `skills` option of `loopzero-sdk` and `assistantSkills()` of `loopzero-agents/tools` |
| scheduled jobs | `createScheduler` and `createScheduleTools` of `loopzero-agents/tools` |

The shell tool is off until the setting ending in `_SHELL` is `on`, because an agent that runs commands on your machine is a decision to make, and the web chat answers on loopback only. The generated README lists every setting.

## Options

| Flag | Effect |
|---|---|
| `--yes` | Take the recommended defaults, skip the prompts |
| `--template=<name>` | Template to use (default `default`) |
| `--surface=<web\|tui\|desktop\|cli>` | App surface (default `web`) |
| `--bare` | Minimal app: no agent, no `loopzero-*` runtime deps, a plain Hello LoopZero page |
| `--skip-install` | Write the files, skip the install |
| `--disable-git` | Skip `git init` |
| `--use-npm` / `--use-pnpm` / `--use-yarn` / `--use-bun` | Pick the package manager |
| `--import-alias=<alias>` | Import alias (default `@/*`) |
| `--example=<name\|github-url>` | Bootstrap from a GitHub example |
| `--biome` | Use Biome instead of ESLint |
| `--agents-md` | Include `AGENTS.md` (default: true) |

`--bare` cannot be combined with a non-web surface — a TUI or desktop shell needs the agent
dependencies `--bare` removes, so the CLI refuses the contradiction instead of scaffolding something
that cannot run.

## Licence

Apache-2.0 — see `LICENSE`.
