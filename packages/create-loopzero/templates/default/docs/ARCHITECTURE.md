# Architecture

How this LoopZero app is organized. Two domains, named by what they are rather than by what they
contain: `src/app/` is the interface — the only code that reaches a browser — and `src/server/` is
the backend, everything that never leaves the machine.

The **agent lives inside the backend**, at `src/server/agents/`, because that is what it is: it
reads your API keys, calls tools that touch the network, and runs where the server runs. Every rule
that applies to `server/` applies to it. Within that folder the agent is still at the center — the
agent file and what composes it (prompts, tools, skills) sit together with clean names, the
"file = identity" convention agent frameworks like [Eve](https://eve.dev) use.

## Project structure

```
.
├── src/
│   ├── server/             # Backend — everything that never leaves the machine
│   │   ├── agents/         #   The agent, and what composes it
│   │   │   ├── chat.ts     #     the agent → POST /api/agents/chat, useAgent('chat')
│   │   │   ├── prompts/    #     system prompts / personas
│   │   │   │   └── instructions.ts
│   │   │   ├── tools/      #     tools the agent can call
│   │   │   │   ├── weather.ts       # remote — current weather via open-meteo (HTTP)
│   │   │   │   └── current-time.ts  # local — date/time in an IANA timezone (no network)
│   │   │   ├── skills/     #     procedures the model loads on demand (Skill.create)
│   │   │   │   └── daily-briefing.ts  # a real skill: time → weather → a one-line nudge
│   │   │   └── hooks/      #     lifecycle interception
│   │   │       └── tool-audit.ts      # one structured line per tool call, with timing
│   │   └── routes/         #   Backend routes / actions (POST/GET handlers, jobs)
│   ├── app/                # Frontend (web surface). tui → tui/, desktop → frontend/
│   │   ├── page.tsx        #   the `/` route — composition root (components + the hook)
│   │   ├── layout.tsx      #   root layout: the sidebar, the top bar and the routed page
│   │   ├── app.css         #   styles that belong to this app
│   │   ├── error/loading/not-found.tsx  #   route surface (special files)
│   │   ├── about/page.tsx  #   an EXAMPLE `/about` route (delete when done)
│   │   ├── components/     #   presentational UI (Tailwind, flat .tsx — no CSS modules)
│   │   │   ├── Sidebar.tsx     #   new chat, saved conversations, links to other screens
│   │   │   ├── TopBar.tsx      #   opens the sidebar, names what is on screen
│   │   │   ├── WelcomeScreen.tsx  # what a new chat shows: one line, the input, things to try
│   │   │   ├── ChatPanel.tsx   #   the messages, following the reply as it arrives
│   │   │   ├── Composer.tsx    #   the input: grows with the text, sends, stops
│   │   │   ├── MessageActions.tsx  # the row under a reply (copy)
│   │   │   ├── ToolActivity.tsx    # one folded line per tool call
│   │   │   └── ApprovalRequest.tsx # the question before a tool that needs a yes
│   │   ├── hooks/          #   custom hooks
│   │   │   ├── use-transcript.ts     # the conversation on screen (messages + streaming)
│   │   │   └── use-conversations.tsx # the saved conversations, shared by sidebar and page
│   │   └── lib/            #   app modules / config
│   │       ├── constants.ts       # welcome line + starter prompts
│   │       ├── conversations.ts   # where conversations are kept (the browser, by default)
│   │       └── renderable.ts      # what the framework streams → what the library renders
│   └── shared/             # Code imported by BOTH sides — and only that
│       ├── agent.ts        #   branding (name, greeting) — one source of truth
│       └── model-label.ts  #   the model the agent reported for the latest reply
├── .loopzero/               # Agent context, read at runtime — no rebuild to change it
│   ├── LOOPZERO.md             #   prepended every turn (priority 60)
│   ├── rules/              #   path-scoped instructions, by glob (priority 45)
│   └── personalities/      #   swappable system prompts (agent.usePersonality)
├── types/                  # Framework ambient declarations (e.g. the job registry)
├── docs/                   # This folder
└── loopzero.config.ts          # App config (name, dirs, plugins)
```

## Two halves: what you compile, and what the agent reads

`src/server/agents/` is **code** — it changes when you deploy. `.loopzero/` is **data** — the agent
reads it at runtime, so a wording change is an edit, not a release.

The SDK loads context from seven sources in priority order, and yours sit inside it:

| Priority | Source                      | Scope                    |
| -------- | --------------------------- | ------------------------ |
| 10       | `AGENTS.md`                 | walks up to the git root |
| 20       | `GEMINI.md`                 | walks up to the git root |
| 30       | `CLAUDE.md`                 | walks up to the git root |
| 40       | `.cursor/rules/*.mdc`       | glob-activated           |
| **45**   | **`.loopzero/rules/*.md`**  | **glob-activated**       |
| 50       | `.loopzero/context/*.md`    | glob-activated           |
| **60**   | **`.loopzero/LOOPZERO.md`** | this directory only      |

Later wins where they conflict, so `LOOPZERO.md` is the strongest thing in the file layer — which is
why it should hold facts rather than preferences. A preference that always wins is a preference you
cannot override with a personality.

**Personalities are not in that table**, and the reason is worth keeping straight: the seven sources
above are _context files_, merged into every relevant turn. A personality REPLACES the system
prompt, only while it is active, and only when someone asks for it:

```ts
await agent.usePersonality('teacher', { save: true })
```

Reserved names — `none`, `default`, `neutral` — clear it.

## Clean names, no phantom routes

An agent is a file: `src/server/agents/<name>.ts` → `POST /api/agents/<name>`. But the framework's scanner is
**folder-semantic** — thirteen sub-folder names under `src/server/agents/` (`tools/`, `skills/`, `prompts/`,
`lib/`, `hooks/`, `channels/`, `connections/`, `subagents/`, `schedules/`, `sandbox/`, `workflows/`,
`evals/`, `memory/`) are **that concern, not routes**.
So the names stay clean (`tools/`, not `_tools/`) and `src/server/agents/tools/weather.ts` never becomes a phantom
`/api/agents/tools/weather` endpoint. Markdown (`skills/*.md`) is never scanned either way. The
prompts/tools/skills are **shared** across every agent in `src/server/agents/`.

An agent that outgrows one file becomes a folder that co-locates its own composition —
`src/server/agents/<name>/index.ts` with `tools/` and `prompts/` beside it. Same route, same identity.

## Composition

`src/server/agents/chat.ts` is thin on purpose — it wires the pieces together:

```ts
export default AgentBuilder.create()
  .input(z.object({ message: z.string() }))
  .model('openrouter/openai/gpt-4o-mini')
  .system(BASE_INSTRUCTIONS) // agents/prompts/instructions.ts
  .tool(weatherTool) // agents/tools/weather.ts
  .tool(currentTimeTool) // agents/tools/current-time.ts
  .skills([dailyBriefingSkill]) // agents/skills/daily-briefing.ts
  .build()
```

Grow the agent by editing its neighbours, not by inflating `chat.ts`: persona → `prompts/instructions.ts`,
a new capability → `tools/<name>.ts` (then `.tool(<name>Tool)`), a documented procedure → a
`Skill.create(...)` in `skills/<name>.ts` (add it to the `.skills([...])` list). A **skill** is
loaded by the model on demand via the `skill_read` tool, so long procedures don't bloat every prompt. Add a
**second agent** as another `src/server/agents/<name>.ts`.

## Surfaces

The same agent is reached from three interchangeable frontends — only the transport differs:

| Surface | Frontend dir | Transport                             |
| ------- | ------------ | ------------------------------------- |
| web     | `src/app/`   | `HttpTransport` (`/api/agents/chat`)  |
| tui     | `tui/`       | `InProcessTransport`                  |
| desktop | `frontend/`  | `ChannelTransport` (`loopzero-tauri`) |

All three render the same `loopzero-ui` chat and read `src/shared/agent.ts` for the greeting; each names the model the agent reports for a reply (`src/shared/model-label.ts`).

## Frontend organization

The web `src/app/` is organized **type-based**, the layout most React apps grow into:

| Folder          | Holds                                                     | Example                                                 |
| --------------- | --------------------------------------------------------- | ------------------------------------------------------- |
| `src/app/` root | the **route surface** — the only files the router serves  | `page.tsx`, `layout.tsx`, `error/loading/not-found.tsx` |
| `components/`   | presentational UI (flat `.tsx`; Tailwind, no CSS modules) | `Header`, `ChatPanel`, `Composer`                       |
| `hooks/`        | custom hooks — where **state** lives                      | `use-transcript.ts`                                     |
| `lib/`          | app modules / config                                      | `constants.ts`                                          |

### Route files are not components

`page` · `layout` · `loading` · `error` · `not-found` are **route conventions**, not components. The
router binds them by **name + location**: matched by `^(page|layout|error|loading|not-found)\.(tsx|ts|jsx|js)$`
at a route segment (the `src/app/` root is the `/` route). `loading.tsx` becomes that route's Suspense
fallback, `error.tsx` its error boundary — _because they sit there, with that name_.

So `loading.tsx` looks like a component (it renders a spinner) but it is **not** one — move it into
`components/` and the router no longer finds it, and the route loses its loading UI. This is exactly the
Next.js App Router model LoopZero implements: the special files live at the route segment, and `components/`
/ `hooks/` / `lib/` sit alongside them. Having both at the `src/app/` root is the convention, not a mismatch.
(If a special file grows big, keep the thin route file and have it render a real component from
`components/` — e.g. `loading.tsx` → `<LoadingScreen/>`.)

Two rules make the rest work and keep it honest:

1. **State in a hook, view in components.** This is the pattern every serious chat frontend converges on
   (Vercel `ai-chatbot`, the AI SDK docs). `page.tsx` is a thin composition root — it lays out `<ChatPanel>`
   - `<Composer>` and pulls transcript state from `useChatTranscript`. The tricky history + in-flight merge
     is isolated + unit-tested (`hooks/use-transcript.test.ts`); the components are dumb and prop-driven.
2. **Folders aren't routes.** A folder is served only when it holds a `page`/`layout`/… file, so
   `components/`, `hooks/`, `lib/` are never routes (Next-style colocation). Add `utils/`, `styles/`,
   `assets/` when you actually have a helper, a global stylesheet, or an image — a scaffold ships the
   folders it _uses_, not empty placeholders (YAGNI).

The entry point is framework-owned — there is no `main.tsx`/`index.js`. Routes are files (`page.tsx`), not
a `pages/` folder you wire by hand: that's the Next.js-style convention LoopZero is built on.

### Adding a screen

Routing is **file-based**: a screen is a folder under `src/app/` with a `page.tsx`. The folder name is the URL
segment; the home screen is the flat `src/app/page.tsx`.

| You want             | Create                              | Serves                                                        |
| -------------------- | ----------------------------------- | ------------------------------------------------------------- |
| a `/settings` screen | `src/app/settings/page.tsx`         | `/settings`                                                   |
| a nested screen      | `src/app/settings/billing/page.tsx` | `/settings/billing`                                           |
| a dynamic screen     | `src/app/users/[id]/page.tsx`       | `/users/:id` (read the param with react-router's `useParams`) |
| a catch-all          | `src/app/docs/[...slug]/page.tsx`   | `/docs/*`                                                     |

The one-command way: **`loopzero generate page settings`** creates `src/app/settings/page.tsx` for you. Each
screen can have its own `layout.tsx` / `loading.tsx` / `error.tsx` / `not-found.tsx` (the route special
files, scoped to that segment).

**Navigation + menus.** The routing runs on react-router (the same router `layout.tsx` renders via
`<Outlet/>`), but prefer LoopZero's own client primitives over the raw react-router ones:

```tsx
import { Link } from 'loopzero/client' // react-router Link + route prefetch (intent | viewport)
import { useLocation } from 'react-router' // for active-link styling

export function SettingsLink() {
  return (
    <Link to="/settings" prefetch="intent">
      Settings
    </Link>
  )
}
```

LoopZero's `loopzero/client` gives you the Next-parity building blocks: **`Link`** (prefetch), **`Metadata`**
(set `<title>`/meta per route — used in `page.tsx` + `about/page.tsx`), **`Image`** (optimized `<img>`),
**`loopZeroFetch`** + the **`loopzero/react-query`** adapter (typed data fetching against your `src/server/`
routes), and **`useAgent`** (the chat stream). Reach for these instead of generic libraries.

Links to other screens live at the foot of `src/app/components/Sidebar.tsx` (LoopZero `Link`). A worked
example ships as `src/app/about/page.tsx` (the `/about` route, linked from the sidebar, with its own `Metadata`
title); it explains this and tells you to delete it once you've got the idea.

### Conversations

The sidebar lists past conversations and reopens them. Two things make that real:

- The messages are kept in the browser's `localStorage` by `src/app/lib/conversations.ts`. That is per
  browser. When your app has accounts, replace `loadConversations` and `saveConversations` there with calls
  to your own API.
- Each conversation has an id, passed to `useAgent` as `chatId`. The server keeps the agent's memory under
  that id (in `~/.loopzero/projects/<project path>/`, outside the app), so a reopened conversation is one
  the agent still remembers. Deleting a conversation in the sidebar removes it from the browser, not from
  the server.

See also: [CUSTOMIZATION](./CUSTOMIZATION.md).
