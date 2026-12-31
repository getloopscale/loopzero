# Changelog

All notable changes to this product are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versioning follows [Semantic Versioning](https://semver.org/).

**Work done in an upstream repository is named as such.** This product is assembled from
`loopzero-*` packages, and some entries will record a change that landed in `loopzero-gateways`,
`loopzero-sdk` or the framework packages rather than here. Those carry the repository name.

## [Unreleased]

## [0.11.4] - 2026-12-31

### Fixed

- A watch asked for in the chat no longer ends after one look. `loopzero-agents` 0.21.5 refuses a job that runs once and is also told to go on until something happens, so the agent makes a repeating one.

## [0.11.3] - 2026-12-31

### Security

- `ws` moves from 8.23.1 to 8.23.4. A malformed WebSocket frame could stop the process (GHSA-w7p6-25gg-jppr).

## [0.11.2] - 2026-12-30

### Changed

- Runs on `loopzero-ui` 0.22.

### Fixed

- WebChat operator pages: a long value, such as a folder path on the Configuration page, breaks onto more lines. It used to run over the text beside it and off the edge on a phone.
- The Dreaming page says what to turn on when the instance has no memory, where it used to show two "method is not supported" errors.
- Tables in a reply keep a margin on the left of their first column.

## [0.11.1] - 2026-12-29

### Changed

- Text fields, text areas and selects have a softer border. The focus ring and the red border of an invalid field are the same as before.

## [0.11.0] - 2026-12-28

### Added

- With `LOOPCLAW_BROWSER_OBSERVER`, the watched browser keeps its logins and tabs between restarts, in `<workspace>/.loopclaw/observer-profile`.

### Fixed

- With `LOOPCLAW_BROWSER_OBSERVER`, the browser starts again on its next use when its container was stopped or killed. Before, every use failed until LoopClaw restarted.

### Security

- The watched browser's container runs on a Docker network of its own, so other containers on Docker's default network cannot open its ports, nor it theirs.

## [0.10.6] - 2026-12-28

### Changed

- Runs on `loopzero` 0.22.5. (getloopscale/loopzero#217)

## [0.10.5] - 2026-12-28

### Changed

- The web chat and the operator pages use `loopzero-ui` 0.17, with one outline color, one inner spacing and corners of 10px for a panel, 7px for a button or a field and 4px for a chip.

## [0.10.4] - 2026-12-28

### Changed

- Every table, select, checkbox, text box and small button of the web chat and the operator pages comes from `loopzero-ui` 0.16, with one height, one focus ring and a field border you can see in both themes.

## [0.10.3] - 2026-12-27

### Changed

- Runs on `loopzero-ui` 0.14. The brand color marks what is selected or running, and space separates the details of a turn, an automation, a device or a session.

## [0.10.2] - 2026-12-25

### Changed

- Runs on `loopzero-ui` 0.13.1: labels are set in the mono font, and the sparkle icon no longer stands for a model or an agent.

## [0.10.1] - 2026-12-24

### Fixed

- Runs on `loopzero-acp` 0.1.23 and `loopzero-memory-loopmem` 0.2.20, which accept `loopzero-sdk` 0.22. The versions in 0.10.0 asked for 0.21, so an install carried a second copy of the SDK.
- The knowledge scribe keeps an identifying number the owner states, such as a badge number. The model used to leave it out in most runs. (#202)

## [0.10.0] - 2026-12-23

### Changed

- Runs on `loopzero-ui` 0.12.0: code in the web chat is easier to read, and a long link or table no longer pushes the page sideways.
- Runs on `loopzero-sdk` 0.22.1, with `loopzero-acp` 0.1.22, `loopzero-memory-loopmem` 0.2.19 and `loopzero-storage-postgres` 0.9.0, the releases that accept it as their peer. (`loopzero-sdk` 0.19.0 to 0.22.1)

## [0.9.0] - 2026-12-20

### Changed

- The npm package is bundled by `tsup` (`build:npm`, `build:web`), and `browser:install` runs `install-browser.mjs` from the package root instead of `tools/`.
- Runs on `loopzero-sdk` 0.18.0, with `loopzero-acp` 0.1.18, `loopzero-memory-loopmem` 0.2.15 and `loopzero-storage-postgres` 0.8.4, the releases that accept it as their peer. The SDK's new user level (`LOOPZERO.md`, `rules/` and `agents/` under `LOOPZERO_HOME`) is read only when `settingSources` names `user`, and LoopClaw passes only `plugins` and `project`, so nothing it loads changes. (`loopzero-sdk` 0.16.0 to 0.18.0)

### Removed

- The standalone single-file executable build (`build:sea`) and its install guide.

### Fixed

- The memory reviewer no longer saves what the owner said holds only for this conversation, nor a temporary value such as a code word, a one-time code or a password. It had saved a code word given "for this conversation" as a long-term fact, so the code word came back after `/reset`. (getloopscale/loopzero#158)

## [0.8.0] - 2026-12-19

### Changed

- Runs on `loopzero-sdk` 0.15.0, with `loopzero-acp` 0.1.15, `loopzero-memory-loopmem` 0.2.12 and `loopzero-storage-postgres` 0.8.1, the releases that accept it as their peer. The SDK now writes its agent registry, credential pool and active personality under `<LOOPZERO_HOME>/projects/<encoded working directory>/` (or `LOOPZERO_STATE_DIR`), and still reads a file an earlier version left in the old place. LoopClaw's own memory directory does not move. (`loopzero-sdk` 0.15.0)
- `loopclaw backup` also copies what the SDK keeps for the workspace, the agent registry among it, into `sdk/` of the backup, and `loopclaw restore` puts it where the SDK reads it for the target workspace. `loopzero-sdk` 0.15 keeps that state under `~/.loopzero/projects/` instead of the workspace, so without this a restored instance would lose it. A backup taken before this change still restores. (getloopscale/loopzero#155)

### Fixed

- After `/reset` or `/new`, the first turn's `memory_search` no longer finds the turn sent right before the reset. The SDK writes that turn's transcript after the run has ended, and the next turn could start before the write landed; it now waits for the retired agent's disposal, which waits for the write, and a turn still running at the reset has its transcript removed once its agent is disposed. (getloopscale/loopzero#151)

## [0.7.0] - 2026-12-15

### Added

- Talk mode can run on one OpenAI model that hears and speaks: `LOOPCLAW_TALK_REALTIME_MODEL`. It hands every request beyond small talk to the chat's agent, so tools and approvals work as for typed messages. (getloopscale/loopzero#125, getloopscale/loopzero-sdk#50)
- A QA scenario can have a model score the conversation, with a `judge` step and `LOOPCLAW_QA_JUDGE_MODEL`. (getloopscale/loopzero#123, getloopscale/loopzero-sdk#48)

### Changed

- The oldest supported Node is 22.19. It was 22.18.
- Runs on `loopzero-sdk` 0.8.0 and the gateway packages of the same day. On an Anthropic model, an image an MCP tool returns now reaches the model. (getloopscale/loopzero-sdk#24, getloopscale/loopzero-sdk#38)

## [0.6.6] - 2026-12-13

### Fixed

- `/new` and `/reset` now also delete the memory reviewer's transcripts of the conversation. The reviewer that runs after each turn writes a transcript of its own that quotes the turn, and it stayed on disk under the workspace's `.loopzero/memory/sessions/` after a reset. ([#90](https://github.com/getloopscale/loopzero/issues/90))

## [0.6.5] - 2026-12-12

### Security

- The knowledge scribe no longer stores text planted in a pasted note. An owner message that addresses the assistant is not taken as evidence, and a record stating a code or number only such a message holds is refused. ([#86](https://github.com/getloopscale/loopzero/issues/86))

### Fixed

- The turn after `/compact`, or after a compaction at `LOOPCLAW_COMPACT_AT`, now carries the summary and the preserved messages; it used to run with no history at all. ([#87](https://github.com/getloopscale/loopzero/issues/87))

- `llm_task` now reaches the model with a JSON Schema for its parameters. The provider used to receive the tool's Zod object with no `properties`, and gpt-5-mini called the tool without `prompt` every time. ([#85](https://github.com/getloopscale/loopzero/issues/85))

- `/new` and `/reset` now take the conversation's earlier turns out of `memory_search` too, `corpus: "all"` included. Before, a model that searched its memory after a reset found the turns the owner had just reset away. The owner's other conversations stay searchable, and `/fork` and the rewind cut, which carry their history forward, keep theirs. ([#84](https://github.com/getloopscale/loopzero/issues/84))

- `loopclaw doctor` no longer fails a fresh profile with "LOOPCLAW_WORKSPACE must be an existing directory". The start creates a profile's workspace, so the doctor now accepts it before the first start, as onboarding does. A `LOOPCLAW_WORKSPACE` set by hand must still exist. ([#83](https://github.com/getloopscale/loopzero/issues/83))

- The WebChat turn after an approved shell command no longer says the command was never run. The model's history for the next turn held only the reply text, without the tool call and its result, so asked about it the model denied running the command and offered to run it again. `loopzero-sdk` 0.4.5 keeps the calls and results of a turn in that history. ([#82](https://github.com/getloopscale/loopzero/issues/82))

### Changed

- The optional `better-sqlite3` goes back to 12.11.1. `loopzero-sdk` and `loopzero-agents` now accept only better-sqlite3 12, because 13 crashes the process on Node 22.12, the framework's lowest Node (getloopscale/loopzero-sdk#17), and a LoopClaw on 13 would get a second copy of the SDK, the defect #37 fixed. 12.11.1 declares Node 20 to 26, so npm prints `EBADENGINE` on Node 27 and later until better-sqlite3 12 widens its range or the framework's Node floor rises. ([#37](https://github.com/getloopscale/loopzero/issues/37))

## [0.6.4] - 2026-12-10

### Fixed

- The Telegram channel connects again. Since 0.6.1 the bundle renamed abort-controller's `AbortSignal` class, and node-fetch, grammY's fetch on Node, refused every request because it checks that class name, so the adapter logged `telegram: start timed out after 30000 ms` and never answered. The bundle now keeps class and function names. ([#79](https://github.com/getloopscale/loopzero/issues/79))

## [0.6.3] - 2026-12-10

### Fixed

- The agent is told when the owner changes a chat's permission mode in the WebChat composer. The message sent in the new mode carries a note naming the old mode, the new one and what the new one allows. Without it, a chat moved from read-only to auto review took its earlier refusals for mistakes and "corrected" an answer that had been right.

## [0.6.2] - 2026-12-10

### Fixed

- The reasoning effort picked in the WebChat composer, `/think` and `LOOPCLAW_THINKING` reach the model request in a chat that already exists. The SDK reopens a saved session on the model it saved, without the level, so on 0.6.1 every OpenRouter request of such a chat went out with no `reasoning` field, whatever was picked. The level now rides on each send, and changing it no longer rebuilds the chat's agent. ([#56](https://github.com/getloopscale/loopzero/issues/56))
- Retrying a WebChat reply works after the effort was changed mid-chat. With transcripts off (the default) the rebuilt agent started a new transcript, so the rewind found fewer owner messages than the page showed and was refused with 409. ([#61](https://github.com/getloopscale/loopzero/issues/61))
- Retrying the reply to a chat's first message works. The rewind staged an empty copy of the chat, and the next turn failed with "has no message to fork yet"; it now starts the chat over, as `/new` does. ([#61](https://github.com/getloopscale/loopzero/issues/61))
- A refused WebChat rewind writes its reason to the LoopClaw log, where the page tells the owner to look. ([#61](https://github.com/getloopscale/loopzero/issues/61))
- The menu's close button and the list of recent conversations have Portuguese and Swedish labels; both were fixed English text. ([#58](https://github.com/getloopscale/loopzero/issues/58))
- `loopclaw onboard --help` describes each flag on a line of its own; `--yes`, `--model`, `--api-key-env`, `--port`, `--owners`, `--workspace` and `--force` had no description. ([#51](https://github.com/getloopscale/loopzero/issues/51))

## [0.6.1] - 2026-12-10

### Changed

- `npm install -g loopclaw` adds 156 packages and 232 MB, against 642 packages and 587 MB for 0.6.0. The package now ships its JavaScript dependencies bundled with esbuild in `dist/service/`, and installs beside the bundle only what a bundle cannot hold: the native `@number0/iroh` and the optional `better-sqlite3` and `indexeddbshim`, the OpenTelemetry packages the SDK loads by name, `@playwright/mcp`, `loopzero-memory-loopmem`, `ws`, `zod` and `jsonrepair`. In clean `node:24-bookworm-slim` containers on 2026-12-10 it installed in 12 to 14 s, while OpenClaw 2026.12.7 took 26 to 41 s in the same minutes. The `loopclaw` command now runs `dist/service/cli.js`. ([#62](https://github.com/getloopscale/loopzero/issues/62))

### Fixed

- `loopclaw acp` answers `initialize` with the installed version; it reported `0.1.0` whatever was installed. ([#78](https://github.com/getloopscale/loopzero/issues/78))

## [0.6.0] - 2026-12-10

### Added

- Esc stops a streaming WebChat reply, as the stop button does, unless a picker or dialog has the key; the stop button names the key. ([#73](https://github.com/getloopscale/loopzero/issues/73))
- Each WebChat message has a reply action that quotes it, as Markdown, at the start of the composer with the cursor after the quote, keeping what was already typed. ([#74](https://github.com/getloopscale/loopzero/issues/74))
- Each WebChat reply can be marked good or bad. A second click clears the mark; the mark stays while the chat is open in the tab and is written to the LoopClaw log (`webchat: reply 2 of chat ... marked bad`), never sent to the model. ([#75](https://github.com/getloopscale/loopzero/issues/75))
- The WebChat composer dictates: with a key that reaches the speech endpoint (`OPENROUTER_API_KEY` by default), the owner records, the server transcribes through `POST /webchat/dictation`, and the text goes in at the cursor without being sent. `LOOPCLAW_DICTATION=off` turns it off; a visitor signed in through a trusted proxy is refused. ([#76](https://github.com/getloopscale/loopzero/issues/76))
- The WebChat composer offers five permission modes for a chat: the instance default, read only (the tools that write or run are refused), ask, auto review (a reviewer model decides on a command in place of the owner, with its reason given to the agent and kept in the approvals history) and full access. A chat starts on the instance default. ([#77](https://github.com/getloopscale/loopzero/issues/77))

## [0.5.4] - 2026-12-10

### Fixed

- A WebChat turn that failed on every model of the fallback chain says why, as a turn on one model does: with `LOOPCLAW_MODEL_FALLBACK` set and a refused key, 0.5.3 showed only "This turn failed" and pointed at the log, because the error named the failure of each model in a form the page did not read. The page now gets the primary model's failure and shows its fix. ([#48](https://github.com/getloopscale/loopzero/issues/48))

## [0.5.3] - 2026-12-10

### Fixed

- An owner's WebChat gets the shell with `LOOPCLAW_HOST_TOOLS=on` alone. In 0.5.2 an owner's chat held tools only when `LOOPCLAW_TOOL_PROFILE` was set as well, so an instance with host tools on and no profile gave the owner no shell, and the agent answered that it had no terminal. With host tools on and no profile set anywhere, the instance's profile is now `coding`. ([#52](https://github.com/getloopscale/loopzero/issues/52))
- `loopclaw onboard` asks whether the owners' chats get a shell and file tools, and `--host-tools` turns them on with `--yes`. The answer offered is `on` where bubblewrap can confine the shell and `off` where it cannot, and `on` without bubblewrap is refused before anything is written. `LOOPCLAW_HOST_TOOLS=off` is accepted. ([#52](https://github.com/getloopscale/loopzero/issues/52))
- The WebChat menu, the status line and the schedules page count a job the agent scheduled from a request. In 0.5.2 the page read the instance's overview once, when it loaded, so a reminder scheduled in the chat fired two minutes later while the page still said nothing was scheduled. The overview is read again when a reply ends and when the schedules or channels page opens. ([#53](https://github.com/getloopscale/loopzero/issues/53))
- The usage page writes costs in the page's language, as the replies do: "US$ 0,0008" in Portuguese, where 0.5.2 wrote "$0.0008". ([#58](https://github.com/getloopscale/loopzero/issues/58))

## [0.5.2] - 2026-12-10

### Fixed

- A WebChat reply shows its tokens, its time and, on OpenRouter, its cost, and the composer shows the context the last reply used. With a real model none of them appeared in 0.5.1: the reply's stream ended without its usage, because a local SDK run sends no terminal status and so the turn never produced the event the usage rides on. The tests had fed that event by hand. In `loopzero-agents`, `turnEventStream` now closes a finished turn with it. ([#56](https://github.com/getloopscale/loopzero/issues/56), [#57](https://github.com/getloopscale/loopzero/issues/57))
- A reply names the model it ran on. A model picked in the composer answered, and the usage line named it, but the reply was labelled with the instance's model. ([#56](https://github.com/getloopscale/loopzero/issues/56))
- In `loopzero-sdk` 0.4.4, a run on OpenRouter is priced from the cost OpenRouter reports. 0.4.3 read that cost and then lost it on the way to the run's result, so every OpenRouter reply still logged `cost=unpriced`. ([#57](https://github.com/getloopscale/loopzero/issues/57))

## [0.5.1] - 2026-12-09

### Fixed

- `loopclaw onboard` generates `LOOPCLAW_WEBCHAT_TOKEN`, so an onboarded instance serves the WebChat and `loopclaw open` signs a browser in to it. In 0.5.0 the file had no WebChat token, the start said `webchat off`, and `loopclaw open`, which onboarding tells you to run, refused with "the instance has no sign-in links". A file onboarded by 0.5.0 gets the token with `loopclaw onboard --force`, or by adding a `LOOPCLAW_WEBCHAT_TOKEN` of 32 characters or more. ([#60](https://github.com/getloopscale/loopzero/issues/60))

## [0.5.0] - 2026-12-09

### Changed

- Built on `loopzero` 0.7.3, `loopzero-agents` 0.5.0, `loopzero-host` 0.5.0 and `loopzero-sdk` 0.4.3.

### Added

- The WebChat composer attaches files, picks the model and the reasoning effort, shows the context the last reply used and, in a browser signed in as the owner, switches the chat's permission mode. An image reaches the model as an image and a text file is added to the message; the model list is `LOOPCLAW_MODEL` and the fallback and fast models of its provider, and a picked model is the one asked and the one the usage line names; a picked effort is the chat's `/think` level; "Full access" is `/elevated on` for that chat. The fields travel in a `composer` object of `POST /webchat/chat`, and one this instance refuses answers 400 `composer_invalid`. ([#56](https://github.com/getloopscale/loopzero/issues/56))
- Every owner's direct chat, on a channel or in a WebChat browser signed in as the owner, holds the three schedule tools, bound to that chat: "in 2 minutes, send me X here" schedules a job that answers in the same chat, and the chat lists and cancels only its own jobs. `schedule_job` takes `at` (an instant) or `after` (a delay such as `2m`) for a job that runs once, beside `cron`. A WebChat chat's job answers into the local inbox, and the chat shows it. In `loopzero-agents`, the scheduler runs `@at` jobs once and `createScheduleTools` takes a bound `target`. ([#53](https://github.com/getloopscale/loopzero/issues/53))
- A browser signed in as the owner (by `loopclaw open`, paired by code, or an owner's Telegram Mini App) chats as the owner's direct chat, with the tools of the owner's profile. A tab holding only the WebChat token, and a visitor let in by a trusted proxy, still get no tool. Each owner WebChat chat keeps its own session whatever `LOOPCLAW_DM_SCOPE` says; a chat opened before this release starts a new session the first time it is reached from a signed-in browser. ([#52](https://github.com/getloopscale/loopzero/issues/52))
- A shell command from the owner's WebChat chat waits for an answer in the browser: a card in the chat, and on the Approvals page, offers Allow once, Always allow and Deny, the same decisions as `/approve`, `/approve always` and `/deny` on a channel. The page reads `GET /webchat/approvals` and answers with `POST /webchat/approvals/<id>`, open to the owner's browser session or the control token; no answer within two minutes refuses the command. A command refused because nobody can approve it now says how to make approval possible: an owner's direct chat on a channel, the WebChat signed in with `loopclaw open`, or `LOOPCLAW_EXEC_REVIEWER=on`. ([#54](https://github.com/getloopscale/loopzero/issues/54))
- The WebChat's operator pages open for a browser signed in as the owner (by `loopclaw open`, paired by code, or a Telegram Mini App of an owner) with no control token typed. The page calls the admin RPC and the browsers route under `/webchat/operator/` with its session cookie, and LoopClaw makes the call with the control token, which never reaches the browser. A tab signed in with the WebChat token still asks for the control token. `loopclaw onboard` asks whether to turn the pages on (`LOOPCLAW_ADMIN_RPC`, `--operator-pages` with `--yes`) and ends by naming `loopclaw open`. ([#55](https://github.com/getloopscale/loopzero/issues/55))
- `loopclaw open` prints a link that signs a browser into the WebChat, and opens it on a desktop (`--no-browser` only prints it). The link carries a one-use ticket that expires after five minutes, never a token; the page spends it, drops it from the address bar and keeps a session cookie of its own. It works on an install made by `loopclaw onboard`, with pairing by code off. ([#60](https://github.com/getloopscale/loopzero/issues/60))
- Actions on WebChat messages: copy any message as its Markdown source (over plain HTTP too), retry the last reply, and edit an earlier message of the owner to send it again. Retry and edit call the new `POST /webchat/rewind`, which moves the chat's session to a new generation holding the conversation up to just before that message, with transcripts on or off; the page then cuts its thread at the same message. A rewind the server refuses leaves the conversation as it was and says so. ([#61](https://github.com/getloopscale/loopzero/issues/61))
- Each WebChat reply shows its tokens, how long it took and, when the turn was priced, its cost in dollars; a chat with two or more replies shows its total tokens and cost, and says how many replies had no price instead of counting them as free. ([#57](https://github.com/getloopscale/loopzero/issues/57))
- `loopclaw doctor` checks two more things. The model key goes to OpenRouter's key lookup, which runs no model: a refused key fails with its HTTP status, a used-up spending limit fails, and an account that never bought credit gets a warning that paid models answer 402. A `GET /health` on the configured port says whether LoopClaw is running, and prints `loopclaw start` when nothing answers. A provider that cannot be reached is a warning. `--offline` skips both checks. ([#59](https://github.com/getloopscale/loopzero/issues/59))
- The WebChat in Brazilian Portuguese (`Português (Brasil)` in the language switch). With no choice made in the tab, the page opens in the first of the browser's languages it has, matching `pt-PT` to Brazilian Portuguese and `sv-SE` to Swedish, and falls back to English; `<html lang>` follows the choice. ([#58](https://github.com/getloopscale/loopzero/issues/58))

### Fixed

- A reply on OpenRouter is priced from the cost OpenRouter reports for it, so the WebChat and the usage line show its cost instead of `unpriced` on a model the SDK's price list lacks. In `loopzero-sdk` 0.4.3. ([#57](https://github.com/getloopscale/loopzero/issues/57))
- The owner's WebChat chat gets the owner's scope too: the owner's memory and the tools only an owner's direct chat adds (research jobs, schedules). The change for #52 gave it the owner's tool profile but left the sender unauthenticated, so those stayed out. ([#52](https://github.com/getloopscale/loopzero/issues/52))
- A model, key or thinking level changed in the configuration file reaches the chats already open, on every surface, on their next turn; a turn in flight finishes on the agent it started with. Until now only new conversations got it, and an open one kept the old key until a restart. ([#49](https://github.com/getloopscale/loopzero/issues/49))
- A turn that fails at the model provider shows in the WebChat thread. A refused key, an empty balance, a rate limit, an unavailable model and a conversation that is too long each say what to fix; any other failure points to the server log. The provider's own text stays in the log, since it can name a host or a path. It used to leave the owner's message alone on screen. ([#48](https://github.com/getloopscale/loopzero/issues/48))
- The WebChat works over plain HTTP from a LAN or container address. It drew conversation ids from `crypto.randomUUID`, which browsers leave out of a page that is not a secure context, and went blank after the token. In `loopzero-agents`, the client draws its ids the same way. ([#50](https://github.com/getloopscale/loopzero/issues/50))
- `--help` or `-h` after any command prints that command's usage and exits 0. `loopclaw onboard --help` used to fail with `Unknown option '--help'` and exit 2. `logout` has its own usage line. ([#51](https://github.com/getloopscale/loopzero/issues/51))

## [0.4.2] - 2026-12-09

### Changed

- Built on `loopzero` 0.7.2 and `loopzero-sdk` 0.4.2.

### Fixed

- The optional `better-sqlite3` moves to 13.2.0, which supports every Node version LoopClaw accepts; 12.11.1 declared Node 20 to 26 only. In `loopzero-sdk`, 0.4.2 widens the `better-sqlite3` peer to accept 13. Without that, pnpm installed a second copy of the SDK, and the scheduler registered stored jobs in one copy while `Cron.list()` read the other. ([#37](https://github.com/getloopscale/loopzero/issues/37))

## [0.4.1] - 2026-12-09

### Changed

- Built on `loopzero` 0.7.1, `loopzero-agents` 0.4.0 and the `loopzero-host` and `loopzero-remote` versions of that release, which LoopClaw takes from this repository at pack time.
- `loopzero-ui` 0.3.0 in place of 0.1.0, and `@getloopscale/ui` is no longer a dependency. No file of LoopClaw imported the kit; it was declared because `loopzero-ui` 0.1.0 required it as a peer. `tests/dependency-required-peers.test.ts` checks that no pinned `loopzero-*` package asks for it again.

## [0.4.0] - 2026-12-08

### Added

- A message sent to the Raft agent reaches the chat with its text, its author and its conversation (direct message, channel or thread), read with `raft message resolve`, and a reply Raft holds while it catches up is sent again. `loopzero-gateway-raft` goes from 0.2.0 to 0.3.0 for this (parity row OC-159).
- A clip from `video_generate` plays in the Telegram chat instead of arriving as a file to download. `loopzero-gateway` and `loopzero-gateway-telegram` go from 0.2.0 to 0.4.0 for this (parity row OC-64).
- With `LOOPCLAW_DATABASE` set to a `postgres://` URL, the chat sessions' transcripts, usage records and memory search index are kept in PostgreSQL (`loopclaw_chat` schema, through `loopzero-storage-postgres` 0.1.1, a new dependency), so another instance with an empty disk resumes the sessions (parity row OC-131).
- `LOOPCLAW_VOICE_DEEPGRAM_API_KEY` transcribes voice notes with Deepgram, on its own or as the second provider when OpenAI fails; the key is masked like the other audio keys (parity row OC-103).
- `LOOPCLAW_TEMPLATE_OWNER_CHAT=on` gives the owner's direct chat with an agent made from a template that template's MCP servers and accepted plugins, which until now reached only its automations; guests and groups still get none (parity row OC-130).

### Changed

- `loopzero-acp`, `loopzero-memory-loopmem` and `loopzero-storage-postgres` move to 0.1.3, 0.1.3 and 0.1.2, the releases whose `loopzero-sdk` peer accepts the 0.4 line LoopClaw runs on. With the earlier pins `npm install loopclaw` printed three "ERESOLVE overriding peer dependency" warnings.
- LoopClaw needs Node 22.18.0 or newer on Node 22, or 24.11.0 or newer (`engines.node` is `^22.18.0 || >=24.11.0`). Node 22.16 and 22.17, every 23.x and 24.0 to 24.10 are no longer supported, and `loopclaw` and `install.sh` refuse them with the supported range. That is the range `indexeddbshim`, the optional dependency behind Matrix end-to-end encryption, declares in every 19.x release; before, `npm install loopclaw` printed `EBADENGINE` on those versions and failed with `engine-strict=true` (#36).
- LoopClaw runs on `loopzero-sdk` 0.4.1 and `loopzero-sdk-tools` 0.3.0. The computer-use tool and its screenshot decoder are imported from `loopzero-sdk-tools/computer`, where 0.3.0 moved them; the tool itself is unchanged.
- An image, clip or track that the chat platform refuses to attach is sent again as a file before the reply falls back to saying where it was saved, so a platform that takes files but not that kind still gets it (parity row OC-64).
- A chat answer shows while it is written: on a platform whose adapter can edit a sent message, such as Telegram, the reply goes out with its first paragraphs and is edited in place as the rest arrives, instead of arriving whole at the end. A spoken reply, or one under a progress card, is still sent whole, and files the answer produced follow it in a message of their own. `loopzero-gateway-agent` goes from 0.2.0 to 0.3.0 for this (parity row OC-49).

### Fixed

- `npm install loopclaw` on Node 22 no longer prints `EBADENGINE` for `unpdf`. LoopClaw pinned `unpdf` 2.1.0, which declares `node >=24`; it now pins 2.2.3, which declares no engine range (#29).
- `install.sh` builds the workspace packages one at a time with a heap sized to the machine's memory, so it finishes on a 5 GiB machine, where it used to run out of memory near the end even with 8 GiB. Below 5 GiB it now stops before building and points to `npm i -g loopclaw` (#35).

## [0.3.0] - 2026-12-06

### Added

- `LOOPCLAW_MATRIX_ENCRYPTION=on` lets the Matrix bot read and answer end-to-end encrypted rooms, with its crypto store under `LOOPCLAW_STATE_DIR` and an optional `LOOPCLAW_MATRIX_ENCRYPTION_PASSWORD`. `indexeddbshim` is a new optional dependency for that store (parity row OC-8).
- `LOOPCLAW_TOOL_SEARCH` and `LOOPCLAW_SKILL_SEARCH` (`auto`, `always` or `off`) keep the tools and the skills out of the request until the agent finds them with `tool_search` or `skill_search`, as OpenClaw's tool search and installed-skill tools do; unset lists everything, as before (parity rows OC-145 and OC-139).
- `LOOPCLAW_XAI_CODE_EXECUTION=on` gives an owner's direct message `code_execution`, which runs a Python analysis in xAI's sandbox and is billed per call on `XAI_API_KEY`; `LOOPCLAW_XAI_CODE_EXECUTION_MODEL` picks the model (parity row OC-157).

### Changed

- Voice notes are transcribed and answered on every platform whose adapter reads them, not only on Telegram: `LOOPCLAW_VOICE_OPENAI_API_KEY` (or `LOOPCLAW_TTS_OPENROUTER=on` for speech) is enough, and `LOOPCLAW_TELEGRAM_TOKEN` is no longer required to turn voice on (parity row H-2).
- On the `ssh` sandbox backend, and on Crabbox and OpenShell in `remote` mode, `apply_patch`, `view_image`, `read_pdf` and `extract_document` now act on the remote directory, as the other file tools do, in place of being off (parity row OC-83).
- `/fast` is OpenClaw's fast mode: `/fast on` asks the provider for its priority tier on the chat's own model (`service_tier` on OpenAI, OpenRouter and Google, `speed: "fast"` on Anthropic), and with `LOOPCLAW_FAST_MODEL` also moves the chat to that model. `/fast status` and `/fast default` are accepted, and `/fast auto` and `/fast ultrafast` are refused with the reason. On a provider with no fast tier, `/fast` still needs `LOOPCLAW_FAST_MODEL` (parity row OC-105).
- `/controlui` answers an owner with an Open LoopClaw button that opens the panel as a Telegram Mini App, carrying a one-use launch ticket, in place of pointing at the chat's menu button. It needs loopzero-gateway 0.2.0 and loopzero-gateway-telegram 0.2.0, which LoopClaw already installs (parity row OC-153).

### Fixed

- MCP events reach a server that implements the MCP Events extension (SEP-3415, the profile ChatGPT uses). Until now the subscription spoke a contract no such server accepts, so `LOOPCLAW_MCP_EVENTS_*` worked only against LoopClaw's own test server. `LOOPCLAW_MCP_EVENTS_ARGUMENTS` (a JSON object) is sent with every subscription, and a failed renewal is written. The fix is in `loopzero-sdk`, which goes from 0.2.1 to 0.3.0 for this (getloopscale/loopzero-sdk#9, parity row OC-126).
- `loopclaw doctor` no longer reports healthy a configuration the start refuses: it now fails naming `LOOPCLAW_OWNERS`, `LOOPCLAW_STATE_DIR` (under `LOOPCLAW_DM_POLICY=pairing`) or `LOOPCLAW_WORKSPACE` when the start would stop on it (#31).

## [0.2.0] - 2026-12-05

### Added

- `LOOPCLAW_VIDEO_MODEL` and `LOOPCLAW_MUSIC_MODEL` (`openrouter/<model>` or `fal/<model>`) give an owner's direct message `video_generate` and `music_generate`: a clip is saved under `videos/` or `music/` in the workspace and goes out with the reply, a video as a file and a track as audio (parity row OC-64).
- `LOOPCLAW_GITHUB=on` gives an owner's direct message the GitHub read tools, commits, Actions runs and job logs, and checks included, with `GITHUB_TOKEN` when set; `LOOPCLAW_HUGGINGFACE=on` gives it the Hugging Face Hub search, read and papers tools, with `HF_TOKEN` when set (parity rows OC-141 and OC-156).

### Changed

- The Raft channel wakes through `raft agent bridge`, Raft's documented agent bridge, and replies with `raft message send`; `raft wake` and `raft reply` are no longer used. Sign the CLI in as an external agent with `raft agent login`, and set `RAFT_PROFILE` when it holds more than one profile (parity row OC-159).

### Security

- LoopClaw runs on loopzero-sdk 0.2.1, loopzero-sdk-tools 0.2.0 and loopzero-gateway 0.2.0 with its adapters, and on ws 8.23.1, past GHSA-37g9-w4hg-h9qr.

## [0.1.0] - 2026-12-04

- `LOOPCLAW_SANDBOX_BACKEND` accepts `openshell`, `crabbox` and `mxc`, configured by `LOOPCLAW_SANDBOX_OPENSHELL_*`, `LOOPCLAW_SANDBOX_CRABBOX_*` and `LOOPCLAW_SANDBOX_MXC_*`; with `openshell` and `crabbox` the remote directory is seeded from the tool root once and the file tools act on it, and the start is refused when the runtime does not answer its probe (parity row OC-77).
- `LOOPCLAW_SANDBOX_OPENSHELL_MODE` picks `mirror` (the default, as in OpenClaw) or `remote`: in `mirror` the tool root is copied into the OpenShell sandbox before each command and back after it, and the file tools, `apply_patch` included, act on the tool root; a file both sides changed keeps the local version, and `shell_exec` returns the command's output with the conflict and the path of the saved sandbox copy in its `stderr` (parity row OC-77).
- A Notifications page in the operator panel turns on Web Push for the browser it is open in: the owner is told, with the panel closed, when a shell command waits for `/approve` in a chat and when a device asks to pair, and a second push replaces the alert once it is answered. The text names no command, chat or person. On by default with `LOOPCLAW_ADMIN_RPC=on` and `LOOPCLAW_STATE_DIR`; `LOOPCLAW_WEB_PUSH=off` turns it off and `LOOPCLAW_WEB_PUSH_SUBJECT` sets the contact the push services see (parity row OC-153).
- Dreaming: with memory on, LoopClaw reviews the owner's recent conversations every night at 3 (`LOOPCLAW_DREAMING`, `LOOPCLAW_DREAMING_SCHEDULE`, `LOOPCLAW_DREAMING_TIMEZONE`), saves only memories the owner repeated across sessions, never a stranger's or a group's words or a secret, and writes a Dream Diary. `/dreaming` shows the status to anyone and lets an owner in a direct message turn it on or off, run it, preview it, undo a run and read the diary; the WebChat panel has a Dreaming page with the same actions, in English and Swedish (parity row OC-153).
- The Skills and tools page and the admin RPC turn a skill, plugin or MCP server off or back on while LoopClaw runs: the next turn reads it with no restart, a switched-off plugin's code is never imported, and the switch is kept in `extension-switches.json` across restarts (parity row OC-153).
- `LOOPCLAW_PROJECTS` works with `LOOPCLAW_SANDBOX_BACKEND=openshell` in `mirror` mode: a session moved into a project gets a mirrored OpenShell sandbox of its own for that directory, named after it. It is still refused in `remote` mode and when `LOOPCLAW_SANDBOX_OPENSHELL_NAME` fixes one sandbox for every project (parity row OC-77).
- `/allowlist --store` removes a pairing and takes `--account`; `remove dm` without `--config` also removes the pairing; `--resolve` asks Slack, Discord or Telegram for each sender's name and says when it fell back to names seen; `/export-trajectory` also writes `artifacts.json` and `prompts.json` (parity row OC-105).
- With `LOOPCLAW_KNOWLEDGE_SLACK=on`, the history of the Slack channels the bot is in is read once on start, bounded by `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY` (200, `0` for none) and `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS` (30), with a cursor so a restart reads only what came after (parity row OC-121).
- The WebChat page has an Operator section, behind the control token, in English and Swedish: overview with a manual method call; channel status with each platform's settings and the WhatsApp login QR; agents; automations (create, edit, pause, resume, run now, remove, run history); stored sessions (rename, archive, reasoning level); usage since start; standing shell approvals (revoke) and the gate's decision history; paired devices (remove), device and browser pairing (approve, reject, revoke); a live log tail; the configuration, where the model, its fallbacks and the thinking level are edited live and written to the config file while every other setting is shown as needing a restart; secrets by name and presence; models and providers; skills, plugins and MCP servers; and the installed version against the update channel, with the memory state. It needs `LOOPCLAW_ADMIN_RPC=on`, which now also offers `logs.tail`, `sessions.usage`, `sessions.list`, `sessions.patch`, `exec.approvals.get`, `exec.approvals.revoke`, `exec.approvals.history`, `config.get`, `config.set`, `secrets.list`, `models.list`, `extensions.list`, `update.status`, `memory.status`, `channels.login.code`, `cron.add`, `cron.update`, `cron.pause`, `cron.resume` and `cron.runs`, and `device.pair.list` now lists the paired devices too (parity row OC-153).
- `LOOPCLAW_BROWSER_OBSERVER=on` (or `control`) lets a person watch a sandboxed Chromium live in noVNC: `loopclaw observer` prints a `127.0.0.1` URL that opens one connection within a minute, view-only unless the setting is `control`. Needs Docker and `LOOPCLAW_CONTROL_TOKEN`; the container comes from `startSandboxBrowserObserver` in `loopzero-agents/sandbox-backends`. With the observer on, the agent's `browser` tool drives that container's Chromium through its token-guarded CDP relay, so the person watches what the agent does; no local Chromium build is needed then (parity row OC-77).
- `/allowlist` takes `--account`, `--resolve`, `--config` and `--store`; `/export-trajectory [folder]` writes a folder with a manifest and timed events in place of one JSONL file; `/tts` gains `limit`, `summary`, `provider` and `persona`, with `LOOPCLAW_TTS_OPENROUTER` and `LOOPCLAW_TTS_PERSONAS`; the Telegram Mini App sign-in answers 429 after 10 attempts a minute from one address (parity rows OC-105 and OC-153).
- `loopclaw portals list|open <port>|open --target <name>|close <id>` and the `portal` tool open a dev server through an authenticated portal: a loopback port from `LOOPCLAW_PORTALS` (`5173,3000-3010`) or a target from `LOOPCLAW_PORTAL_TARGETS` (`name=url`). Needs `LOOPCLAW_CONTROL_TOKEN` (parity row OC-147).
- `loopclaw infer <family> <action>` prints one JSON object with a `version` field, for `model run`, `model list`, `embedding create`, `image generate` and `web search`, and exits 0, 1 or 2 (parity row OC-154).
- Interactive onboarding and `/model list` show the recommended models (parity row OC-142).
- `LOOPCLAW_SYNTHETIC_CHANNEL=on` adds an in-process chat platform for tests, driven at `/synthetic` and shown in the QA Lab at `/qa-lab`, both behind the control token. `loopclaw qa validate <file>` and `loopclaw qa run <file> [--scenario <id>] [--fail-fast] [--json]` run scenario files against it (parity row OC-161).
- `LOOPCLAW_ADMIN_RPC=on` serves `POST /api/v1/admin/rpc` behind the control token, with OpenClaw's method names for health, status, channels, agents, cron and device pairing (parity row OC-160).
- `loopclaw path read` and `loopclaw path list`, and `--json` on `resolve` and `list` (parity row OC-158).
- `LOOPCLAW_AGENT_GUIDANCE_DIR`, with `LOOPCLAW_AGENT_GUIDANCE_AGENTS`, `_PREPEND` and `_APPEND`, adds shared guidance files to the agents listed (parity row OC-124).
- `LOOPCLAW_AUTOREVIEW=on` gives the `/control` agent `autoreview`. It needs a Git repository in `<workspace>/files` and an enforced sandbox (parity row OC-125).
- `LOOPCLAW_SKILL_LIBRARY=on` gives each person who sends a direct message on a platform that authenticates senders a skill library of their own and the `skill_library` tool. It is refused under `LOOPCLAW_DM_SCOPE=main` (parity row OC-140).
- `LOOPCLAW_CREATIVE_SKILLS=on` offers every agent `create-blobster`, `create-template` and `creative-project`; their scripts need `LOOPCLAW_HOST_TOOLS=on` (parity row OC-143).
- Changed: `loopclaw path` addresses use `lzero://` instead of `oc://`, and the old scheme is refused.
- Fixed: a skill a person created in a chat was not found on the next turn, because the channel's options replaced the session's skills.
- Fixed: a chat agent routed by `LOOPCLAW_AGENTS` and `LOOPCLAW_ROUTES` read the skills of the main workspace instead of its own workspace's `skills` folder.
- Browser pairing (`LOOPCLAW_BROWSER_PAIRING=on`, parity row OC-129): a browser without the WebChat token shows a code an owner approves with `/pair <code>` in a direct message or `loopclaw browsers approve <code>`; `loopclaw browsers list` and `revoke <id>` manage paired browsers.
- The panel opens as a Telegram Mini App (`LOOPCLAW_TELEGRAM_MINI_APP_URL`, an HTTPS URL ending in `/webchat/telegram`, parity row OC-153): the bot's menu button opens it, and only Telegram users in the owner list are signed in.
- Session tools (`LOOPCLAW_SESSION_TOOLS=on`, parity rows OC-136, OC-137 and OC-138): `sessions_create` opens a session in the owner's chat or one listed in `LOOPCLAW_SESSION_CHATS`; `session_snooze` and `/snooze` set a conversation aside until a time and bring it back with a reminder, across restarts; `session_project` and `/project` move a conversation into a project of `LOOPCLAW_PROJECTS`, on its own Git worktree.
- `LOOPCLAW_PROGRESS_CARD=on` shows a long turn as one message, edited as tools and plan steps move and ending as a summary (parity row OC-146).
- Fixed: under `LOOPCLAW_TOOL_PROFILE`, a chat agent now holds the profile's tools; before, `skill_read` replaced them.
- Chat commands `/fork`, `/btw` (`/side`), `/export`, `/loop <interval> <prompt>` (with `list` and `stop`), `/allowlist` (with `add` and `remove`, kept in `LOOPCLAW_STATE_DIR/allowlist.json`) and `/fast [on|off]` (parity rows OC-135, OC-144 and part of OC-105). `/loop` and `/allowlist` answer an owner only. `/export` answers as text: no chat adapter sends a file yet.
- `LOOPCLAW_FAST_MODEL` names the model `/fast` switches a chat to. It must use the same provider as `LOOPCLAW_MODEL`.
- `LOOPCLAW_DEEP_RESEARCH=on` gives `/control` agents the `deep_research` tool (parity row OC-122). Research also runs as background jobs (`deep_research_start`, `_status`, `_result`, `_cancel`, in `/control` and an owner's direct chat) that read PDF sources, resume after a restart and deliver the report to the chat that asked; `loopclaw research list|show` reads them. It needs web search (`LOOPCLAW_SEARCH`, `BRAVE_API_KEY` or `LOOPZERO_SEARCH_API_URL`) and refuses the start without it.
- `LOOPCLAW_KNOWLEDGE=on` gives `/control` agents six `knowledge_*` tools over `<workspace>/.loopclaw/knowledge/knowledge.json` (parity row OC-121). An extractor reads an owner's direct-chat turns and records the facts and commitments the owner stated, with their source, replacing contradicted facts. Every change is a Git checkpoint, and `loopclaw knowledge timeline|checkpoints|restore` reads and restores them. A file that cannot be read refuses the start.
- `LOOPCLAW_SANDBOX_BACKEND` accepts `podman` and `ssh` (parity row OC-77, not closed: Podman has not run on a machine that has it). With `ssh`, `shell_exec`, `read_file`, `write_file`, `edit_file`, `list_dir` and `git_diff` act in `LOOPCLAW_SANDBOX_SSH_REMOTE_DIR` on the host named by `LOOPCLAW_SANDBOX_SSH_HOST`, `_USER` and `_KEY` (optional `_PORT`, `_KNOWN_HOSTS`); `apply_patch`, `view_image`, `read_pdf` and `extract_document` are off there.
- The widget tool also answers to `canvas`, the name OpenClaw gives it, so a prompt written for OpenClaw finds the tool it asks for (parity row OC-61). `show_widget` is unchanged.
- Sixteen skills are bundled, up from two: `github`, `git-helper`, `tmux`, `weather`, `json-data`, `pdf-text`, `media-convert`, `code-search`, `one-password`, `transcribe-audio`, `sqlite-data`, `summarize-text`, `obsidian-notes`, `notion`, `docker-containers` and `image-edit` (parity row OC-74, from `loopzero-agents`). A skill is offered only while its program is installed.
- `LOOPCLAW_INCOGNITO=on` is documented and checked against a real model: the words of a turn are in no file of the workspace or the state directory once the session is disposed (parity row OC-92).
- `npm install loopclaw` resolves. The OpenTelemetry packages are on the 2.x line that `loopzero-sdk` accepts as peers (`@opentelemetry/api` 1.9.1), where a mix of 2.x and 3.x made npm stop with `ERESOLVE`. The manifest also names the repository, so the npm page links to it (#13).
- `LOOPCLAW_MEMORY_BACKEND=loopmem` keeps memory on a LoopMem server, named by `LOOPMEM_URL` and `LOOPMEM_API_KEY` (parity row OC-57, on `loopzero-memory-loopmem` 0.1.0). A saved fact is mirrored to the server and recalled by an instance that starts on empty directories.
- `LOOPCLAW_MODEL=ollama/<model>` and `lmstudio/<model>` start with no model key and answer from the local server (parity row OC-45). A cloud key in the environment is not sent to it.
- A picture a person posts reaches the model with the message, so the agent can answer about what it shows (parity row OC-104). Mattermost hands the pictures over today, on `loopzero-gateway` 0.1.1, `loopzero-gateway-mattermost` 0.1.1 and `loopzero-gateway-agent` 0.1.2 from `loopzero-gateways`. The same release lets a generated picture go out as an attachment on Mattermost.
- `LOOPCLAW_MODEL_KEYS` names more keys of the model's provider. A turn whose key is throttled, out of credit or refused goes on with the next one (parity row OC-47, on `loopzero-sdk` 0.1.2).
- `LOOPCLAW_TRIGGER_<NAME>_TEMPLATE` gives a trigger's run a text built from the fields of the JSON body it names, in place of the raw body (parity row OC-86). A body the template cannot read answers 400.
- The `/control` agent has `llm_task`: one model call with no tools that answers only with a JSON object, optionally held to a JSON Schema (parity row OC-66).
- `/activation mention|always` changes a group's mode while the instance runs on Slack, Mattermost, WhatsApp, Discord, Matrix and Teams, as it already did on Telegram (parity row OC-20). `LOOPCLAW_GROUP_ACTIVATION` now applies to Discord, Matrix and Teams too: under `always` they answer an unmentioned group message, which their adapters used to drop.
- `LOOPCLAW_THINKING` and `/think` take three more levels, `minimal`, `xhigh` and `max` (parity row OC-48).
- Fixed: a chat with reasoning shown never received the reasoning of a turn that called no tool. It now arrives ahead of the answer.
- Typing and the reaction to an inbound message are set per platform: `LOOPCLAW_TYPING` and `LOOPCLAW_TYPING_<PLATFORM>` (`on` or `off`), and `LOOPCLAW_ACK_REACTION_<PLATFORM>` (an emoji or `off`), the platform's own variable winning (parity row OC-106).
- `LOOPCLAW_MODEL_FALLBACK` takes several models separated by commas and tries them in order (parity row OC-47, the model list).
- More chat commands are answered without the model (parity row OC-105): `/skills`, `/plugins`, `/mcp` and `/config` for an owner in a direct message, `/reasoning on|off` in any chat, and `/new`, `/reset`, `/help` and `/commands` in WebChat. `/config` prints setting names and never a value.
- `LOOPCLAW_IMAGE_MODEL=<provider>/<model>` gives an owner's direct message the `image_generate` tool: the picture is saved under `images/` in the workspace and the reply carries it as an attachment (parity row OC-64, the image part). A platform whose adapter cannot send attachments gets the text and a line saying where the picture is.
- `loopclaw logs --follow` prints each new log line as it is written, masked like the rest (parity row OC-96).
- `loopclaw health` asks the running instance's `/health` and exits 0 or 1 (OC-95).
- A skill written for OpenClaw is gated on the binaries it names under `metadata.openclaw.requires.bins`, with no edit to the file; `metadata.requires.bins` is read too (parity row OC-71).
- The owner's `/control` agent opens with the workspace persona files (`SOUL.md`, `IDENTITY.md`, `USER.md`, `AGENTS.md`, `STANDING-ORDERS.md`), as a chat session does (OC-55).
- `LOOPCLAW_EXEC_REVIEWER=on` makes a model review a shell command no saved approval covers before the owner is asked (parity row OC-78). Only a plain `allow` or `deny` from it decides.
- `loopclaw devices code | pending | approve <id> | revoke <id>` is the owner's side of device pairing, which until now took hand-written `/control` frames (parity row OC-91).
- The agent can write skills for itself (parity row OC-73). In an owner's direct message it has `skill_write`, and `/learn [what]` asks for a skill of what was just done. A skill is saved only after a second model run answers its example with the expected text. `LOOPCLAW_SKILL_WORKSHOP=off` removes the tool.
- `loopclaw plugins install <dir>` copies a plugin folder into `LOOPCLAW_PLUGIN_WORKSPACE` and trusts it, and the owner's `/control` agent loads its tools (parity row OC-75). A plugin's entry exports a `Plugin` of `loopzero-sdk`; the unused `defineLoopClawPlugin` wrapper is removed.
- Nine more chat platforms start from their own variables: IRC, Nextcloud Talk, Nostr, Feishu/Lark, Synology Chat, Twitch, Zalo Personal, ClickClack and Buzz (parity row OC-10). An IRC, Nextcloud Talk or Nostr sender can chat and is never an owner, because those adapters do not declare the sender authenticated. The nine have unit coverage only, and their packages are not on npm yet, so an install from npm fails until they are published.
- `loopclaw backup --live` no longer fails when the running instance renames a temporary file away during the copy (#19, fixed in `loopzero-host`).
- The parity ledger records eleven rows as verified on 2026-11-30: OC-35, OC-54, OC-72, OC-84, OC-85, OC-87, OC-89, OC-98, OC-99, OC-116 and H-4. Open rows went from 58 to 51.
- New live checks: `/compact` (OC-53), pruned tool results (OC-54), the skills registry (OC-72), standing orders (OC-87) and the MCP relay (OC-116). The backup check turns transcripts on and memory off, and accepts an HTTPS target signed by a test certificate through `NODE_EXTRA_CA_CERTS`.
- `/compact` works on a model id that names its provider, such as `openrouter/...`: LoopClaw now runs on `loopzero-sdk` 0.1.1, which carries the fix (getloopscale/loopzero-sdk#1). Parity row OC-53 is verified against a real model.
- `/think <level>` and `LOOPCLAW_THINKING` reach the model: the level travels as the model's `thinking` parameter, which is where the SDK reads the reasoning effort. Before, the request carried no effort at any level (#15).
- `/stop` works on a chat channel. It cancels the turn that is running and answers `Stopped the running turn.`, or `Nothing is running to stop.`; it used to be sent to the model as a prompt (#16).
- `loopclaw channels` prints one line per chat platform: `configured`, or `not configured (missing <VARIABLES>)`. It exits 3 when none is configured and prints no value. Two skills of the system agent already named this command (#17).
- `LOOPCLAW_MODEL_FALLBACK` applies to chat sessions, so a channel turn whose model fails before any output is rerun on the fallback as a `/control` turn is (#18).
- Ten functions whose names matched an export of a `loopzero-*` package were renamed for what they do in this app, and `run_code` throws the framework's `CodeModeResultTooLongError` in place of a local copy. The error text for a result over the limit is now the framework's. `pnpm joinery` exits 0.
- The WebChat page has the frame of the LoopScale panels. A menu on the left holds the chat, a channels page and a schedules page with their counts, `New chat`, and the conversations of the tab by their first message. A bar on top names the model and holds the language and the light or dark switch, and a status line under the page counts channels and scheduled jobs. The model, the platforms and the jobs come from the new `GET /webchat/overview` (same token as a chat post; a job's prompt and target are not sent). An empty conversation opens on the composer with three first requests, the agent's answers carry its name and model, and tool calls fold into one line that shows a failure without opening it. Each conversation has a chat id of its own, so its turns share one session agent; conversations live in the tab's memory and end with it. The page's own labels follow the language switch, in English and Swedish. The menu hides, and on a narrow window it lies over the page. The page loads the brand's two typefaces from its own origin (`font-<hash>.woff2`) (#7).
- The WebChat page has a layout of its own: the LoopScale theme, dark when the system is dark, a header naming the product, the owner's and the agent's messages told apart, the agent's Markdown rendered, and the newest message kept in view. The bundle is split, so the first load is `app.js` and `app.css` and the Markdown parser, code highlighting and diagrams arrive as `chunk-<hash>.js` files when an answer needs them; the routes serve those by name from a list fixed at start (#7).
- The live OC-88 prompt tells the model to fetch the page with its web fetch tool: that fetch is the precondition of the check (a turn that never reads the page measures nothing, and the fetch count of 5 asserts it). The live OC-60 failure now prints every tool call's name, status and full output instead of a 2000-character prefix, so the next failure shows what the browser returned (#3086).
- The state-directory veto test accepts the SDK's protected-path floor refusal as a refusal, beside the plugin veto and the tool's own error (#3083).
- The live computer test accepts the screen code when the model spaces its characters, and the live shell test checks the digest in the shell tool's output instead of the model's transcription of it (#3068).
- The live LAN withdrawal test expects the shared adapter's `DiscoveryError` (code and route) from `unpublishAll`, not `LoopClawDiscoveryError`; an offline test covers the same rejection (#3061).
- Tests cover a malformed workflow file skipped beside a valid one, and a refused approval that stops the later steps and keeps the earlier result (#2959).
- `loopzero-gateway` 0.31.0, `gateway-x` 0.6.0 and `gateway-whatsapp` 0.10.0 are pinned. The channel variables are read with `configFromEnv`'s `rename` and `require` options, and X's credential store and Baileys' QR sink and pairing wait go through the channel entry's `deps`, so the hand-built X and Baileys adapters are gone. `LOOPCLAW_IMESSAGE_ENABLED` and `LOOPCLAW_RAFT_ENABLED` still count any non-blank value as on (#2898).
- The proxy test marks its fake local proxy credential `trufflehog:ignore`, so the secret scan passes (#3036).
- The `loopclaw` vitest project typechecks `tests/**/*.test-d.ts`, so `agent-port.test-d.ts` now runs its type assertions (#3032).
- The e-mail and MCP event triggers run, frame, mask and deliver through `createEventRun` (`loopzero-gateway-agent` 0.6.0, now pinned); the hook, the subscriptions, the sender/server heading and the "event received" notice stay here. Failure lines now read as the framework writes them, `trigger <name>: <code>`, instead of `email trigger: run failed (<code>)` (#2958).
- `buildTools`, `readOnlyTools` and the `minimal` profile are built by `assistantAgentTools` and `assistantWorkerTools` from `loopzero-agents/presets`; the tool set, its order apart from `widget` and the ACP tools now following the preset's, and the `LOOPCLAW_*` parsing, `/elevated` wrapper and startup off lines stay here (#2909).

- The TUI's turn inbox is the framework's `createControlStreamInbox`, and the control client asks `createControlClient` to drop `interrupt_ok`, `steer_ok` and `no_turn` (`dropAcknowledgements`); the app's `createTurnInbox` and its frame filter are gone (#2945).
- Channel commands (`/new`, `/reset`, `/steer`, `/think`, `/compact`, `/goal`) are built from `sessionCommands` and matched without regard to case, with a Telegram `/cmd@bot` suffix accepted, by the router instead of `normalised` and a hand-made strip (#2919). A newline after a command name still ends it (router option `anyWhitespace`); every channel command, `/new` and `/goal` included, now ignores case.
- Chat sessions are leased from `Agent.sessionPool`; the 314-line `SessionAgents` is gone (#2899). Agent ids and the generation file are unchanged, so stored transcripts resume. Differences: idle agents are retired by the SDK's sweep (every half of the idle limit, so within 1.5 times it); the open-session bound is enforced when a session is leased, not when a turn ends, and its warning goes to the SDK's diagnostics instead of the LoopClaw log; `heldIds()` omits an agent still opening.
- `profileToolOptions` builds the owner chat's tools once as a `Toolset` with the four profiles and calls `narrow(profile)`; `resolveToolSettings` and `withInteractiveShell` return the tools left off as `offTools` (`OffTool[]`), and the start lines (`offLines`) are formatted from them (#2912).
- `exitAfterFlush` now comes from `loopzero-agents/commands` and gives up on a stream that never flushes after 3 s, so a closed pipe cannot hold the process (#2944).
- The inbox target is described to the model through `createScheduleTools`' described platforms; `withInboxGuidance` and its rewrite of the `schedule_job` schema are gone (#2942).
- `loopclaw sandbox list` and `recreate` list and remove containers with `listSandboxContainers` and `removeSandboxContainers` from `loopzero-agents/sandbox` instead of their own Docker parsing (#2941).
- Voice replies read the note with the gateway's `event.audio.read()` and send the spoken reply as an `audio` attachment through `ctx.reply`, so the Telegram adapter's own Bot API root is used; the app's `getFile`, file download and `sendVoice` calls are gone. The attachment is `audio/mpeg`, because plugin-voice 0.12.0 always synthesizes MP3, and carries the caption `AI-generated voice` alone, not the answer text. A failed attachment still falls back to text once (#2934).
- `logs`, `update` and the Windows task arguments run on `ServiceBackend` and `loopclawConfig` (#2915). `loopclaw update` now restarts an installed Task Scheduler task, and `loopclaw logs` reads the Windows tee file; both were Linux/macOS only. `update` stops with an error when the service state cannot be read, and a service restart failure names the host's message. `logs` without a file on Linux or macOS reports the host's error, and a missing default log file prints nothing. The entry's `--config`/`--profile` parsing is the host's `applyEntryArgs`; its messages and exit code 2 are unchanged.
- The browser server and the shared browser come from `loopzero-host/browser` (`browserMcpServer`, `createSharedBrowser`); `src/tools/shared-browser.ts`, `tools/browser-proxy.mjs` and `tools/browser-config.json` are gone. The proxy's temporary directories are named `loopzero-browser-*` (the host proxy now also serializes calls and reports an unreadable snapshot, as the app's did), and its error messages no longer start with `loopclaw:`. `build:sea` is unchanged: the executable runs `process.execPath` with a script path for the browser server, which a SEA binary cannot do, before and after this change (#2910).
- `daemon install|uninstall|status|restart` run on `daemonCommands` from `loopzero-host/service`; the app's own linger check (`loginctl`) is gone, and the output and exit codes are the same (#2914).
- The stored import (`writeImport`, `readImport`, `import-store.ts`) lives in `loopzero-agents/foreign-setup` as `writeForeignImport` and `readForeignImport`; the on-disk layout is unchanged, and `ForeignImportError` maps to `LoopClawConfigError` in `import-start.ts` (#2928).
- `startComposed` registers its subsystems (browser, app, ACP sessions, schedule store, scheduler, MCP events, MCP relay) as `createAppHost` services where they start: the nine-step `teardown` and the two hand-written rollback blocks are gone, and a failed start, a signal and `close()` share one reverse-order, once-only stop (#2911).
- The MCP server (`loopclaw mcp` and `/mcp`) passes `pathVetoPlugin` to `serveMcpToolsStdio` and `handleMcpToolsHttp` as `plugins`; `vetoedTools` is gone. A refused call answers a tool result with `isError: true` (#2927).
- `announceOnLan` publishes and withdraws through `announceService` from `loopzero-host/discovery`; the app's own byte-bounded stop and the `PublishedService`/`ServicePublisher` interfaces are gone (re-exported from the host) (#2930).
- `installShutdown` hands the process's signals to `createAppHost` (`attachSignalsEarly`, `detachSignals`, the signal named in `onError`); its listener-forwarding and `disarmed` shim is gone (#2929).
- `TurnRun` streams the bridge's `SdkMessage` and `SdkTimelineEvent` directly: `toSdkMessage`, `toSdkTimelineEvent` and the scheduler's `handleOf` are gone, and `agentRunPort` takes the worker agent as it is. A scheduled run now drains its stream before waiting (#2908).
- Restore re-homes session transcripts with `rehomeTranscripts` from `loopzero-host/backup`; the app's own `rehomed` is gone (#2932).
- Every event run (trigger routes, the e-mail trigger, MCP events) opens one shared tool-less agent boundary, `withEventAgent`, instead of three containers. `composeLoopClaw` is built on `createChannelAssistant` (`loopzero-host/channel-assistant`): the channel set, hook order (e-mail trigger, owner policy, product hooks, help), webhook router, transcript sweeper and the ordered stop (channels, sweeper, sessions) come from the framework; `startChannelLoop` is a wrapper over its `startChannels` (#2897).
- Peer tools no longer wrap their handler to name a refused connection: `createA2ATool` in `loopzero-agents` now rejects with `A2A call to "<name>" failed: ...` and the original as `cause` (#2913).
- The MCP relay runs on `createMcpRelayServer`, `startMcpRelayConnector` (`loopzero-agents/mcp-relay`) and `createGrantStore` (`loopzero-http/guards`); `mcp-relay/` keeps `command.ts` only (#2916). **Operator action:** an existing `mcp-relay-grants.json` (`tokenHash`, `tools`) is refused with a message; move it aside and run `loopclaw mcp-relay grant <name>` again for each client, since the old tokens cannot be converted. The job field on the wire is now `scopes` (was `allowedTools`), so upgrade the hosted relay and the instance together. A grant always carries a tool list; the old `null` (no filter) is gone.
- The terminal UI renders `AgentSession` from `loopzero-tui` 0.83.10 (0.83.9 was published without it) instead of its own transcript, queue and Esc logic (#2933). A message typed during a turn is queued and counted in the footer, with no "sent when the running turn ends" notice; a draft can still span lines (`AgentSession`'s composer is multi-line by default). `/new` after Esc is allowed, and the new session's first chat waits for the interrupted one to finish unwinding.
- `ops/proxy.ts` installs the proxy dispatcher with `applyOutboundProxy` and `proxy validate` uses the host's `validateProxy`; the app's own copies are gone (#2931). `validate` now sends `Proxy-Authorization` from the URL's user info, accepts any 2xx CONNECT answer, and reports host failure messages. A blank `LOOPCLAW_DEBUG_PROXY_URL` now falls back to `LOOPCLAW_PROXY_URL`.
- The tool route uses the bridge's default `validateAgainstInputSchema`; `validateToolArgs` is gone, and a wrong argument type still answers 400 with `<path>: <message>`. `completeWith` stays, because `runLoopClawTurn` masks the model id and records usage, and an SDK-cancelled run on `/v1/chat/completions` stays a completion (#2951).
- Config, MCP-relay grant, visitor grant and relay identity files are written under `withFileLock` from `loopzero-sdk/persistence` (a `<path>.lock` file, via `proper-lockfile`) instead of an in-process queue, so `loopclaw mcp` and the daemon no longer interleave writes to one file; `serial-queue.ts` is gone (#2943).
- The LAN publisher is the shared `loopzero-host/discovery-bonjour` adapter; the app-local copy is gone (#2948).
- The sessionless turn builds its usage record from the `usage` of `runAgentTurn`'s outcome and no longer wraps the agent to catch `wait()`; the record is the same. A run that reports neither token count is `in=0 out=0`, unpriced, even if it reported a cost (#2952).
- `installPlugin` calls the SDK's `installWorkspacePlugin` (with `replace`), and `plugins/manifest.ts` is gone in favour of the SDK's `parsePluginManifest`; the `trustFile` input is removed because the SDK resolves its own trust record. A trust record that cannot be parsed now fails the install instead of being replaced (#2940).
- The computer live test tells the model the code is the six capital characters in the large heading, and renders the typed text small and monospace, so the describer no longer reports the typed word as the code (#2882).
- The live authorization tests count a finished run once even when both the reply handler and the gateway handler wait on it, and the TUI live test matches the interruption notice regardless of case (#2876).
- The TUI feeds `useAgentStream` from the framework's `createControlStreamSource`, replacing its own frame conversion.
- The transcript sweep passes its generation and held-session rule to `planTranscriptGC` as `isProtected`, asked at planning and again at apply, instead of filtering the plan afterwards; a transcript with no owner is kept (#2746).
- The `/control` and WebChat turn runs through the framework's `runAgentTurn`, the `worker` of `delegate_all` through `delegationPortFromAgentFactory`, and the stream-event validator is the framework's `isAgentStreamEvent`; the app's copies are gone. A worker's message may carry images, and an SDK run that ends as `cancelled` is still an ok turn (#2734).
- Telemetry registers its tracer, meter and log providers with `registerTelemetry` from `loopzero-sdk/telemetry-node` (SDK 12.0.0, which exports logs and returns a `log` function); `src/telemetry/otel.ts` builds no trace or metric provider. The settings reader, the masking and the anonymous meter stay. Visible differences: diagnostics now include warnings, and a tracer or meter provider that is already registered is left alone and reported on one line instead of being replaced (#2755).
- Runs on `loopzero-sdk` 12.0.0. The SDK explains the `<untrusted-tool-output>` tag in the system prompt while `toolResultGuard` delimits, so `untrusted-content.ts` no longer defines the notice and LoopClaw's own sentence is gone from the prompt; the guard stays on through `sendDefaults` (#2744).
- The output mask flushes through the `flush` of the handle `Security.createMask().wrapStreams` returns (`loopzero-sdk` 12.0.0) instead of unwrapping and wrapping the streams again (#2758).
- Named storage locations and the offsite transfer now come from `loopzero-host/backup` (`createStorageRegistry`, `uploadDirectory`, `downloadDirectory`); `src/backup/storage.ts` is gone. The host reads the existing flat `storage.json` and `.tcb` archives (encrypted or not), so nothing needs converting; new backups are written as `.tcbk` and the registry is rewritten in the host format at the next `storage init`. Observable differences: `storage list` prints `name`, `root`, `encrypted` and `state` (no free space), and a stalled HTTPS request ends after 60 s (#2751).

- `loopclaw import` now reads the Claude Code and Hermes setups with `readForeignSetup` from `loopzero-agents/foreign-setup`; the four reader files under `src/migration/` are gone. Visible difference: a URL server with a transport other than `http` or `sse` is dropped at read time (`transport is not http or sse`) instead of being staged for the import to refuse (#2717).

- Telegram runs on `loopzero-gateway-telegram` 0.14.0 and its own descriptor: the adapter reads a voice note's audio lazily, after the owner and group hooks, so the local descriptor and the 0.4.0 pin are gone. LoopClaw still reads only `LOOPCLAW_TELEGRAM_TOKEN`; the descriptor's `allowedUsers`, `apiBase` and `requireMention` stay unset (#2834).
- A start the gateway abandoned that later fails is written once (by the runner, masked) instead of twice; the channel loop's own second timer is gone (#2777).

- The `/webchat` routes are mounted by `createHostedChat` from `loopzero/server/http`; `webchat/routes.ts` keeps the token check, the trusted-proxy and visitor gate and the turn adapter. No change in what a client sees (#2733).
- Channels, WebChat and the terminal UI route their slash commands through one `createCommandRegistry` each, in place of regular expressions, a `switch` and `if` chains. `/new` and `/reset` are `exact`, so `/new chat` is a message to the agent. `/think` with extra words (`/think a b`) now answers the usage line instead of going to the model (#2726).
- Pairing and the owner policy hook now come from `loopzero-gateway` 0.30.0 (`createFilePairingStore`, `createAccessPolicyHook` with its `messages` option, `senderKey`); `pairing-store.ts` is gone and `owner-policy-hook.ts` wraps the gateway hook with LoopClaw's reply texts. LoopClaw still answers an owner's bare `/approve` in a DM with the invalid-code text, lets an owner's `/approve` in a group go on to the agent without pairing anyone (only a DM pairs), and admits an unauthenticated-platform DM under `open`. Observable differences: pairing codes run 100000 to 999999 (no leading zeros); a failed write is no longer logged with its path (the code is still kept for a retry); an owner's DM no longer fails when the pairing store's `isPaired` throws, since the owner is known before the store is read; a pairing file that cannot be read still stops the start and names the path and `LOOPCLAW_STATE_DIR` (#2704).
- `loopzero-sdk-tools` moves from 0.29.0 to 0.34.0, so the computer tool, the XWD helpers, `resolveWebSearchAdapter` and `baseDir` on the patch and edit tools are reachable from the app (#2696).

### Changed

- A pairing approved from now on is kept for the bot account it was made on, under `accounts` in `pairing.json`. Pairings approved before stay valid on every account, and an older LoopClaw does not see the new ones.
- The knowledge document scribes quarantine injected instructions written in Portuguese, Spanish, French, German, Chinese, Japanese and Russian, not only English (parity row OC-121).
- With `LOOPCLAW_DATABASE` set to a `postgres://` URL, exec approval receipts are kept in PostgreSQL and `loopclaw audit` reads them there. The scheduled jobs use the framework's PostgreSQL job store in place of LoopClaw's own copy.
- A resumed workspace workflow reports `{ "result": ... }` without the `approved` flag, and workflow files now compile through the SDK's `Workflow.fromDefinition`. A run suspended by an earlier version may refuse to resume, with `resume failed` and the reason in the log; start that workflow again.
- Skill layers come from `loopzero-agents/skills`. Skill bodies gated through the legacy `requires:` key use LF line endings.
- The sandbox posture, the model credential of each route, the key pool and the thinking level now come from `loopzero-agents`; behaviour and messages are unchanged.
- The inbound access hook, the unserved-platform report, the schedule inbox, fixed job specs, per-job agents and team report delivery now come from `loopzero-host` and `loopzero-agents`; behaviour is unchanged.
- Channels read from the environment and the access policy (owners, DM policy, group activation, allowlists, broadcast groups) now come from `loopzero-host/channel-accounts` and `loopzero-host/channel-access`; the platforms refused as owners or allowlist entries are the same seven.
- The control socket, WebChat and OpenAI-compatible API run their turns through `loopzero-agents/bridge` and `loopzero-agents/control`; behaviour is unchanged.
- Reply display, progress lines, `/usage`, reply delivery, webhook routing, the e-mail trigger and MCP events now come from `loopzero-host/reply-output`, `loopzero-host/event-bridge` and `loopzero-agents/usage`; behaviour is unchanged.
- `/allowlist` takes a `dm|group|all` scope and `--channel`, an entry without a platform belongs to the current channel, and an entry on a platform that does not authenticate its sender is refused; `/export` includes the system prompt and the tool list.
- `/export` is owner-only and writes the conversation as an HTML file in the workspace, never over an existing file; `/loop` accepts `status`, `help` and a bare `stop`, which ends every loop of the chat.
- Channels and the WebChat share one turn control. On a channel, `/new` now stops the running turn and resets the conversation's thinking level; on the WebChat, `/new` answers "Started a new conversation." and `/stop` "Stopped the running turn.", as channels do.
- `loopclaw backup` refuses a target that is a symbolic link to a directory, and an I/O error other than a missing target while checking it stops the backup instead of being read as an absent target.
- A `LOOPCLAW_ROUTES` rule with no `@<account>` binds the platform's default account only, as in OpenClaw.
- The scheduled team report (`LOOPCLAW_TEAM_REPORT`) is built from GitHub activity and, optionally, a Discord channel, with the model writing only its summary instead of running an agent turn. It takes several repositories and `LOOPCLAW_TEAM_REPORT_PERIOD` (`daily`, `weekly` or `monthly`).
- `sessions list|show|export|share|resume` read transcripts through `readThreadHistoryFile` and `threadToUIMessages` from `loopzero-agents/session` instead of staging a copy in a temporary directory. Output is unchanged: `export` still prints text only, and the message count still counts each assistant record (#2753).
- The `computer` tool is `createComputerTool` and the framebuffer reader is `readXwdHeader` from `loopzero-sdk-tools` 0.34.0; the app's own `xwd.ts` is gone and only the screenshot describer stays. Behaviour that changes: `left_click` needs both `x` and `y` (a click at the pointer is no longer offered), failures are plain `Error`s reading `computer <action>: ...`, and a pointer action answers `<action> done; pointer at ...` (#2697).

- Web search is now chosen by `resolveWebSearchAdapter` from `loopzero-sdk-tools` (pinned to 0.34.0) instead of code of LoopClaw's own. The rules are unchanged: `LOOPCLAW_SEARCH` still wins, a `TAVILY_API_KEY` alone still leaves search off, every search key is still masked, and a bad value is still a `LoopClawConfigError` naming the variable (#2698).

- The per-turn usage line and `/usage` footer now format the cost with `formatUsd` from `loopzero-agents/usage`; the app's own copy is gone, and the output matches `formatUsd` (#2710).

- Removed the unwired `media/understanding.ts` (and its tests): nothing called it, and the pinned `gateway-telegram` adapter does not produce `event.audio`, so it could not be wired (#2763).
- The transcript sweeper's timer now comes from `startInProcessSweeper` in `loopzero-agents/session`; the schedule and reports are unchanged.
- `loopzero-tui` is pinned at 0.83.8 (was 0.83.4) and the TUI drops its own stream reducer for an interrupted turn: the framework's `interrupted` and `notice` events now fold it. Visible differences: a tool still running when the owner presses Esc is shown as cancelled (it stayed running), and the line reads "Interrupted by user" (was "interrupted"); a notice posted after the interruption is drawn below the turn (#2728).

- The profile of `LOOPCLAW_PROFILE` is now resolved and applied by the SDK's `resolveProfile` and `applyProfile` (`loopzero-sdk/persistence`); the app keeps the name message, the conflict refusal before the instance lock and `LoopClawConfigError` (#2715).

- Session generations (`sessions.json`) are read and written by the SDK's `jsonGenerations`; the app no longer defines the file format. The file is the same, and an unreadable or foreign file is still refused with a `LoopClawConfigError` naming it (#2709).

- `loopzero-gateway` is pinned at 0.30.0 (was 0.25.0). It brings `keys` on `scopedStrategy`, `reconnect.retryFalse` with the late-connect `failed` event, and `messages` on `createAccessPolicyHook`; the app code that these replace is left for later issues (#2703).

- Voice notes are transcribed and answered through `loopzero-plugin-voice` instead of hand-written OpenAI speech requests. Spoken replies are now MP3 (sent as `reply.mp3`) because the plugin requests MP3 from OpenAI; the 60-second timeout and the no-redirect policy are kept.

- `loopzero-sdk` is pinned at 11.0.0 (was 9.0.0), so `binaryOnPath`, `resolveSkillRoots`, `explainSkills` and `userDir` from `loopzero-sdk/skills` and `sendDefaults.doomLoop` are reachable (#2700).

- `LOOPCLAW_LOG_FILE` is now mirrored by the host's `teeOutput`, bounded at 10 MiB with two rotated files (`.1`, `.2`); the app's own unbounded tee is removed (#2757).

- The channel loop passes `reconnect.retryFalse` and uses the gateway's `maskSecrets`, replacing its `watchConnect` wrapper and its own copy; a connect that fails after its timeout is now reported as `start failed` (was `abandoned start failed`) (#2706).

- The default model key resolves through the framework's `resolveAgentCredential` (`LOOPZERO_API_KEY`, then `OPENROUTER_API_KEY`; still no credentials file), and custom-provider plugins come from `customProviderPlugin` in `loopzero-agents/auth`.

- `tests/fakes.ts` re-exports `FakeAgent` from `loopzero-agents/testing` and no longer defines it. The gateway's `FakeAdapter` and `messageEvent` stay local: `loopzero-gateway` 0.30.0 has no `testing` subpath yet (#2759).

- Display settings `cleanup_progress` and `streaming` are removed: nothing read them, so `LOOPCLAW_DISPLAY_CLEANUP_PROGRESS` is now ignored. Per-platform display tiers stay in LoopClaw as product policy; the gateway's `progressFor` keeps deciding by edit capability alone (#2756).

- `sessions gc` now runs through the shared `sessionsGcCommand` from `loopzero-agents/commands`, and accepts `--json`; the generation protection and default are unchanged.

- Exec approval installs the framework's `gate.plugin` and the ACP permission prompt uses the gate's own timeout, with no timer of its own. A shell call with no command is now refused as `loopclaw: exec refused: the decision failed: the command is missing`.

- The turn event mask moved into `loopzero-agents/bridge` as `createAgentEventMask`, and `runAgentTurn` takes the same masking as `secrets`; `control-plane/event-mask.ts` is gone (#2735).
- `loopclaw skills publish` now reads `LOOPCLAW_SKILLS_REGISTRY` and `LOOPCLAW_SKILLS_TOKEN` from the instance configuration file too, as `skills search` and `skills install` do; before, it read the process environment only (#2764).

- `loopclaw worker pair` redeems its setup code with `redeemPairing` from `loopzero-agents/control` instead of a hand-written POST. A control URL whose scheme is not `http(s)` or `ws(s)` is now refused with exit code 1 (#2711).
- A fact the post-turn reviewer saves now reaches the configured memory mirror through the SDK itself, and the legacy-facts import writes through the SDK's `addMemoryFact`; the app no longer mirrors by hand and imports nothing from `loopzero-sdk/internal/`. The SDK 11.0.0 does not mirror the reviewer's fact, so the repository carries a pnpm patch (`patches/@getloopscale__loopzero-sdk@11.0.0.patch`) until an SDK release does (#2743).
- `loopzero-gateway` is pinned at 0.30.0 (was 0.25.0). It brings `keys` on `scopedStrategy`, `reconnect.retryFalse` with the late-connect `failed` event, and `messages` on `createAccessPolicyHook`; the app code that these replace is left for later issues (#2703).
- `loopzero-gateway-sms` is pinned at 0.7.0 (was 0.6.0), and the phone-call route is built with `createVoiceCallHandler`; the app no longer builds TwiML. Caller-visible differences: a silence repeats the greeting instead of "Are you still there?"; a disallowed caller is hung up on without a spoken refusal; the goodbye text is "Goodbye."; call state expires after an hour instead of an LRU of 1000 calls; a request without `CallSid` or `From` answers 400; the `<Redirect>` after `<Gather>` is gone, so a call left silent may end without posting again (#2708).

- `loopzero-gateway-agent` is pinned at 0.5.0 (was 0.3.2). The reply handler now uses its `onTurnStart`, `decorateReply`, `onTurnEnd` and `createBroadcastGroups` in place of its own stream wrapper, running-turn count and fan-out. Visible differences: a broadcast thread is kept as 10 exchanges (it was 20 turns), its prompt reads `Conversation so far:` and `New message:` and no longer names each platform, and a cancelled run now answers with the error sentence and fails the turn, as the package does. The thread still holds masked text, and a member that could not be reached is still written (#2707).

- Session keys are now built by the gateway `scopedStrategy` (gateway `keys` option, pinned at 0.30.0). The `main`, `peer-<name>` and raw platform segments (`google_chat`, `tlon_urbit`) are kept, so stored sessions are still found (#2705).

### Changed

- Skill roots come from `resolveSkillRoots` and the binary gate from `binaryOnPath`, both in `loopzero-sdk/skills` (SDK pinned at 11.0.0), instead of local mirrors.
- The `loopclaw` command line (`dist/cli.js`) now exits once stdout and stderr are flushed, on success and on error. It called `process.exit` at once, so a pipe reader (`docker exec`) lost the `updated <from> -> <to>` line after a long update output (#2681).
- The browser wrapper now sends the browser server one tool call at a time. A model that sent `browser_navigate` and `browser_snapshot` in one turn got the snapshot of a page still loading, and reported that the page was empty (the OC-60 live failure, #2673). It also no longer hands the model an empty answer or a dead link when a snapshot file cannot be read: the answer says why and tells the model to call `browser_snapshot` again.
- `loopclaw update` now starts its `updated <from> -> <to>` line on a line of its own when the build's output ends without a newline; before, the line ran on to the build's last line and a reader of the output did not find it.
- `loopclaw update` printed only the first 64 KiB of its output when stdout was a pipe, so the `updated <from> -> <to>` line after install.sh's output was lost; the process now exits once stdout and stderr are flushed.
- Task worktrees, cloud-worker environment setup and per-turn usage now come from the framework (`worktreeProvider`, `prepareWorkspace`, `usageFromRun`). Worktrees also copy `.worktreeinclude` files; a malformed devcontainer lifecycle command now fails the recipe instead of being ignored; an unsafe task id reads `invalid task id`. The external tools file reads its `mcpServers` with `loadMcpServersFile`; the app keeps only the `acpAgents` key, the LoopClaw server names, an http(s)-only `url` and the OAuth `auth` shape, listed at the top of `external-tools.ts`. A warning of the loader (a server the operator policy does not admit, or a `${VAR}` reference to an unset variable) now fails the start instead of being dropped; `${VAR}` in a header or env value is now expanded from the environment (#2599, gap: #2657).
- The interactive shell is `createConfinedPtyBackend` and `probeConfinement` from `loopzero-sdk-pty` 0.4.0; the hand-written `env -i` backend and probe are gone (#2577).
- Repeated-call blocking is the SDK window guard, set once as `sendDefaults.doomLoop` (window 20, limit 3), on `loopzero-sdk` 11.0.0; `loop-detection.ts` is gone. The SDK counts a blocked call in its window, compares arguments with sorted keys, and its consecutive guard can stop a run that keeps retrying (#2702).
- The untrusted tool-output framing and pruning now travel as the agent's SDK `sendDefaults` (set once in `loopClawAgentOptions`); no send site passes `untrustedContentSendOptions()` any more (#2601).
- Five app modules now run on SDK 5.32.0 features, and their files are gone (#2601): the instance lock is `acquireInstanceLock` (`instance.ts`; `backupInstance` and `restoreInstance` are async), `LOOPCLAW_MODEL_FALLBACK` is `AgentOptions.modelFallback`, the output and stream masks are `Security.createMask`, and the Docker sandbox uses `readOnlyWorkspace`, `labels` and `keepLast`. **The lock file is now the SDK's JSON claim: stop a running older LoopClaw before starting this one on the same state directory.** `tools/loop-detection.ts` stays, with the SDK difference named in its header; the SDK issue for it is not yet filed (#2659).
- The login service, self-restart and shutdown now run on `loopzero-host`: `loopclaw daemon install|uninstall|status` call `serviceBackend` from `loopzero-host/service`, a changed restart-required setting calls `restartSelf` and a successor calls `waitForPredecessor`, and SIGTERM/SIGINT stop the process through `createAppHost` (runners first, then the control plane; the whole teardown is bounded at 60 s: a runner drain longer than that is cut off and the exit code is 1). LoopClaw's `daemon-systemd.ts`, `daemon-launchd.ts`, `daemon-schtasks.ts`, `ops/self-restart.ts` and its own command runner are gone. New: `loopclaw daemon restart`. What a user can see: (1) `daemon status` prints `running`, `stopped`, `not-installed` or `unknown` and exits 0 only when running; (2) the systemd and launchd definitions are written private (0600); (3) an unsupervised self-restart is not available on Windows, because `restartSelf` supports Linux and macOS only (the process says the change needs a restart by the owner); (4) a successor started by an older version's `LOOPCLAW_RESTART_AFTER_PID` no longer waits for it; (5) the Windows task has no service log until the package supports it (#2569; entry arguments on Windows are #2570); (6) on Windows `daemon uninstall` stops when it cannot read the task's processes or some survive, and leaves the task in place, where it used to warn and delete it (#2595).
- `tools/loop-detection.ts` documents why it stays local next to the SDK doom-loop window guard (opt-in, stops the run, canonical keys vs. an always-on per-call block); the differences are filed as getloopscale/loopzero-sdk#1502 (#2659).
- The relay runs on `sealedTransport`, `jsonSequenceStore` and the HTTP mailbox of `loopzero-sdk/a2a`; `relay-crypto.ts` and the app's own mailbox are gone, and `RelayTurnGate` stays in the app (#2594). **Envelopes written before the change no longer open**: the wire format differs, so a message sealed by an older instance is dropped by a new one, and the mailbox file is now `relay-mailbox-v2.json` (a queue in `relay-mailbox.json` is ignored; drain it before upgrading). An instance keeps its identity and its counters: `relay.json` still holds the key, and the counters move to `relay-sequences.json` on first start, so peers need no new public key.
- `loopclaw skills install`, `search` and `publish` and the skills registry server run on `loopzero-skills-registry` 0.1.0 (`downloadSkill`, `installSkill`, `searchSkills`, `buildSkillPackage`, `publishSkill`, `createSkillsRegistryHandler`); the app keeps only the command wording and its skills directory. Visible differences: search drops malformed entries instead of failing, the server answers 413 over 1 MiB, publish accepts only https or loopback http registries, and package, version and path checks are the package's. Registry directories written by the old server may need to be republished (#2591).
- The configuration file, hot reload, `loopclaw onboard` and `loopclaw security audit` run on `defineInstanceConfig` from `loopzero-host/instance-config`; `config-file.ts` declares LoopClaw's keys once and the other modules keep only its wording and its settings checks (#2596).
- `loopzero-tui` is pinned at 0.83.4 (was 0.80.0) (#2607).
- The joinery gate (`tools/measure-app-joinery.mjs`) now reports, and fails on, every app file that declares a function or class named like an export of a `loopzero-*` dependency, unless `ALLOWED` lists it with a reason; `resolveSecretRefs` and `hookFingerprint` are no longer listed because #2597 and #2598 already moved them to the framework (#2610). The gate is red on purpose today: it lists 14 same-named declarations (`parsePort`, `senderKey`, `assistantText`, `maskSecrets` and others) still to be moved to the framework or put in `ALLOWED` with a reason.
- `loopclaw backup` and `loopclaw restore` now run on `backup` and `restore` from `loopzero-host/backup`; LoopClaw keeps its instance lock, exclusions, workspace re-homing, named storage and HTTPS transfer. Backups written before the change still restore, and new ones still record the workspace (#2603).
- Chat transcripts are collected: the daemon removes transcripts older than `LOOPCLAW_TRANSCRIPT_RETENTION_DAYS` (default 30) at start and daily, never a chat's current one, and `loopclaw sessions gc [--dry-run]` runs the same collection by hand (#2602).

- Control plane: the listener runs on `createNodeServer` with its trusted-proxy stamping, the bind and bearer rules are `loopzero-http/guards`, and the `/control` socket, device pairing, `/control/pair` route and terminal, desktop and worker client are `loopzero-agents/control` (`attachControlSocket`, `createDevicePairing`, `pairRoute`, `createControlClient`). The `/control` sessions are the framework's `createSessionStore` with the app's turn (secret masking, timeline events, usage) as its `runTurn`. Changes visible to a client: a trusted-proxy identity is stamped as `x-loopzero-trusted-identity`, and an internal server error answers `Internal Server Error` as text (#2608).
- Secret references and the exec approval gate now run on `resolveSecretRefs`, `createApprovalGate` and `createJsonlLedger` from `loopzero-agents/auth`; LoopClaw's own copies are gone and `secretStores` takes the framework's `SecretStore[]`. **Standing exec approvals saved before this change (`exec-approvals.json`) are no longer read and must be granted again** (`/approve always`); new ones are kept in `.loopzero/tool-permissions.json` under the state directory and still match the exact command. The activity ledger (`activity.jsonl`) keeps its file; `loopclaw audit` still shows old receipts, and now fails on a damaged line instead of skipping it (#2597).
- Hook approval: a hook's fingerprint now comes from `hookFingerprint` in `loopzero-agents/hooks` and covers the matcher, so widening a matcher asks for approval again. **Hooks approved before this change must be approved again**: run `loopclaw hooks list` and put the new fingerprints in `LOOPCLAW_APPROVED_HOOKS` (#2598).
- Model credentials: custom-provider keys now resolve through the framework chain (`resolveAgentCredential`), and the `openai-chatgpt/` route is detected with `isSubscriptionRoute` (#2576).

### Changed

- The channel reply turn runs on `createAgentHandler`, the owner's `/approve` and `/deny` on `createChatApprover`, signed webhook triggers on `createTrigger`, and e-mail and MCP event bodies are framed with `frameUntrusted`, all from `loopzero-gateway-agent` 0.3.2; LoopClaw's own typing loop and stream loop are gone (the runner shows typing). What a user can see: (1) a turn that fails after streaming some text now answers with the error sentence only, not the partial text; (2) a failed turn throws the package's `AgentTurnError` (code only) and a refused reply is `reply_refused`; (3) a turn's progress lines for one event (a reasoning line and the tool call after it) are sent as one message joined by a newline, where they were sent separately (loopzero-gateways#712); (4) a trigger's failure and undelivered-reply lines use the package's wording and codes (`unknown` for a code it does not know), and its body is framed in `<payload>`. `createStreamMasker` and `ackReaction` are not exported by the published 0.3.2, so the app's `createStreamMask` (`channels/stream-mask.ts`) stays: the reply path no longer uses it (the package handler masks the stream itself), but `channels/output-mask.ts` (process output) and `control-plane/event-mask.ts` (control-plane events) still do, and move to the package masker once a release exports it; its removal and the end-of-turn hooks (usage, compaction, advisor, broadcast, here done by wrapping the agent) wait on loopzero-gateways#711, #712 and #713 (#2600).
- The live computer-tool test (OC-62) drives the real model one step per turn (screenshot, pointer and typing, then a second screenshot asked for the code), so a model that stops early or a screenshot description that omits the code no longer fails the promotion's `Live model` check (#2551).
- Teams verifier injection is infeasible after the move to `loopzero-gateway-teams`: `teamsChannel.webhook.handle` builds `teamsActivityVerifier` from the client id inside the package and the descriptor takes no verifier option. Mitigation: the Teams webhook tests drive refusals (401, 405, 413, 503, 404) through the real descriptor, and delivery and acknowledgement (200, non-message ack, `handler_threw` 500, `no_handler` 503) through a stand-in `handle` over the real Teams adapter using `statusForDeliver` (#2546).
- `/webhooks/<platform>` is served by `createWebhookHandler` from `loopzero-gateway` 0.25.0 over each channel's descriptor (`webhook.handle`, or verify and ingest); LoopClaw's own routes for WhatsApp, LINE, Teams, SMS, Google Chat, WeChat, WeCom, Yuanbao, QQ and Zalo, its delivery-status mapping and its route table are gone, and `webhooks/router.ts` keeps only the `/hooks/*` triggers and the voice path. The phone-call webhook verifies with `twilioRequestVerifier` and speaks with the `twiml` builders from `loopzero-gateway-sms`, and `loopclaw call` builds its TwiML with them (#1830). `loopzero-gateway-google-chat` moves to 0.4.0, which ships the Chat webhook. What a user can see: (1) a WhatsApp subscription check with a wrong verify token answers 403 (the descriptor's) where it answered 401; (2) a LINE event with a null `message` or `source` is acknowledged without delivery where it answered 400; (3) the Teams verifier is built by the package from the client id alone, so a verifier that cannot be built is the package's refusal, not a `teams: the activity verifier could not be built` line; (4) a route that does not fit its adapter fails the request (500, written) instead of the platform's start. Failed WhatsApp delivery statuses are still written, from LoopClaw's own wrapper of the descriptor.
- Channels are built from the gateway packages' descriptors (`configFromEnv`, `createChannels`) and started by one `GatewayRunner` (`connectFailure: "isolate"`, `connectTimeoutMs`, `reconnect`, `secrets`); LoopClaw's own platform table, adapter wrappers (`GuardedSlackAdapter`, `NumberKeyedSignalAdapter`, the Google Chat stub app), per-platform runners and retry loop are gone, and every platform still starts from the same `LOOPCLAW_*` variables. The gateway packages move to `loopzero-gateway` 0.24.0 and the adapter releases that ship descriptors (#1829, descriptor part). What a user can see: (1) a platform's inbound messages are wired when the runner's start settles, so while a platform is still connecting (the QR pairing of WhatsApp Baileys waits up to two minutes) the others answer only once it connects or times out; (2) the X rotated refresh token is kept by the gateway's file credential store, still as `x-refresh-token` under `LOOPCLAW_STATE_DIR`. Telegram stays on `loopzero-gateway-telegram` 0.4.0, with its own mention gate, per-group `/activation` and voice download: every later release reads a voice note before the owner checks run.
- `loopclaw triage` writes its archive with `writeDiagnosticBundle`, and `loopclaw doctor` words credential defects through `credentialShape`, both from `loopzero-agents/doctor`; LoopClaw's own tar writer and shape checks are gone. Output and wording are unchanged (#1841, diagnostics part).
- Triggers, the voice call turn, MCP events, broadcast fan-out and the scheduler's delivery now run on `loopzero-gateway-agent` (`runAgentText`, `deliverText`, `gatewayDeliverPort`); LoopClaw's own `channels/deliver.ts` and `runText` are gone. A scheduled answer is now rendered for its platform (a plain-text send carries `format: plain`), and an undelivered scheduled job reports `not_started` instead of `no_adapter` (#1832, first part).
- The path veto on the workspace's `.loopzero` and `.loopclaw` directories and the provenance guard now run on the framework (`createPathVetoPlugin`, `vetoPathCall`, `resolveRealPath` from `loopzero-agents/tool-scope`; `createProvenanceGuard` from `loopzero-agents/bridge`), and LoopClaw's own `real-path.ts` is gone. A `git_diff` path with a wildcard is now refused too. Plugin names and refusal wording are unchanged; `run_code`, `/mcp` and the relay are tested to give the same verdict as a model call (#1837).

### Fixed

- A skill file that cannot be read is no longer offered without its binary gate; it is withheld and logged.
- A scheduled job whose delivery to the schedule inbox fails now writes the cause to the log; the failure used to be dropped.
- An MCP event subscriber that fails to close is now written to the log instead of ignored.
- `/stop` on a channel stops a turn whose session agent is still opening or whose model request is still being sent; it used to answer that nothing was running.
- Mail that arrives while LoopClaw is stopped is summarized once after the restart: the read position of each mailbox is kept under `LOOPCLAW_STATE_DIR`.
- The e-mail trigger shows the reader the mail's subject and sender name, framed and escaped as untrusted data like the body.
- `loopclaw doctor` fails, naming the variable, on a configuration the start refuses (an invalid `LOOPCLAW_THINKING` or `LOOPCLAW_PORT`, a short `LOOPCLAW_CONTROL_TOKEN`) instead of reporting it healthy.
- `loopclaw status` reports an instance started in the foreground that answers `/health` on `LOOPCLAW_PORT` as running (exit 0), instead of only the login service.
- A `LOOPCLAW_MODEL` on a provider's own route (such as `anthropic/...` or `huggingface/...`) starts with only that provider's key set, and the refusal names the variable it expects.
- `meta/` (Muse) routes run without a key and are never handed a cloud key.
- WebChat reads its post body with the shared `readCappedBody`, which no longer waits on cancelling an oversized body, so a cancel that rejects or stalls still gets HTTP 413 (#2318).
- The live session tests keep their memory in a state directory of their own, so a code word saved by another case or an earlier run is no longer recalled in place of the one the test sent (#2504).
- A scheduled run's agent send now carries the untrusted content options itself, next to the scheduler's cancellation signal.
- The CI live and container checks route `LOOPCLAW_MODEL` through OpenRouter (`openrouter/` prefix) instead of sending the OpenRouter key to Google's own endpoint (#2482).

### Changed

- `loopclaw doctor` is a list of checks run by `loopzero-agents/doctor`'s `diagnose` and `renderDiagnosis`, so its report uses the framework's layout; the exit codes stay 0 and 3 (#1779).

- Persona files (SOUL.md, IDENTITY.md, USER.md, AGENTS.md, STANDING-ORDERS.md) load through the framework instruction loader, same order and 20,000-character cap per file. Their YAML frontmatter is now stripped, `@path` imports expand, and a symlink pointing outside the workspace is skipped (#1836).
- Memory now uses the SDK's own memory: each DM sender has a separate partition (the owner identities in `LOOPCLAW_OWNERS` share one), a finished turn is reviewed by the SDK, and a hosted `LOOPCLAW_MEMORY_BACKEND` is mirrored and recalled through the SDK. Facts and the `session_search` turn log now live under `<LOOPCLAW_STATE_DIR>/memory`, not `<workspace>/.loopclaw/memory`; facts kept by earlier versions in `<workspace>/.loopclaw/memory/facts.jsonl` are copied into the owning scope's partition the first time that scope opens a session (the old file stays where it was and is not read again once copied). With `loopzero-sdk` 5.32.0 a hosted backend receives the facts of a `Remember: …` message and recalls from it first; a fact the post-turn reviewer saves is mirrored by LoopClaw once the review settles, because the SDK mirrors only `Remember: …` facts.
- The scheduler uses the framework's `createPostgresJobStore`, `copyJobs`, `agentRunPort` and `fileTransientJob` instead of LoopClaw's copies (#1835, parts of #1812 and #1813). `state port` now copies the jobs in one atomic statement; a scheduled run that fails reports `run ended with error: <code>`, `run ended with status cancelled` or `run finished without a result`. `LOOPCLAW_HEARTBEAT` and `LOOPCLAW_TEAM_REPORT` crons are checked with the SDK's `validateCron` (same refusal naming the variable, SDK wording of the cron problem), and workflow runs resume through the SDK's `WorkflowSet` without casts (an unknown token still answers as unknown; the failure message no longer names the workflow) (loopzero-sdk#1028-1030).
- The agent port (`TurnAgent`, `TurnRun`, `TurnTimelineEvent`) uses `InteractionUpdate` and typed timeline events, with `toSdkMessage`, `toSdkTimelineEvent`, `typedEvents` and `isAgentStreamEvent` (which checks the discriminant, every required field of the variant, and the optional fields when present) converting without casts. `TurnEvent` is the bridge's `AgentStreamEvent`, and the event mask takes and returns it, masking each known field, so the control-plane turns and the desktop sidecar no longer cast SDK messages or events (#2317, follow-up of #1802).
- `loopzero-gateway` is raised to 0.22.0. Chat commands (`/help`, `/usage`, `/activation`, `/approve`, `/deny`, `/elevated`, `/acp`) are now read with the gateway's `parseChatCommand`, so the command name is matched case-insensitively. Agent routes are chosen by the gateway's `createAgentBindings`. Session keys stay in LoopClaw: the gateway's `scopedStrategy` keys `main` as `_m-dm` and a linked peer as `_p-dm-<name>` (LoopClaw: `main`, `peer-<name>`), which would orphan stored history; `tests/session-key.test.ts` pins both differences. The owner policy and pairing store stay too: the gateway's access policy words the pairing code, invalid-code and failed-save replies differently (`tests/gateway-access-parity.test.ts`), so moving it would change what users see (#1831).
- `/help` now builds its lines for `/status`, `/model`, `/think`, `/compact`, `/stop` and `/steer` from `CHAT_COMMANDS`, so their descriptions are the commands' own (`/think` and `/compact` lose their parenthetical notes). `/new` and `/goal` stay described in `help-hook.ts` because the reply handler answers them without a command definition. Account routing (`account` on a route, as before) goes through the gateway bindings' `accountOf`.
- Skills cleanup (#2336): `skills publish` sorts its collected files in place. No behavior change.
- ACP agents are spawned directly with the framework `env` option (`allowlistedEnv` plus the XDG variables) instead of through `env -i`, for `acpAgents` tools and `/acp` sessions alike; the interactive shell takes its variables from `allowlistedEnv` too (#1782).
- The TUI folds a turn's text and tool status with `loopzero-tui`'s `useAgentStream` instead of its own reducer; `tui/frames.ts` keeps only the control-frame adapter and its interrupted/error notices (#1785).
- Skills load through the SDK's `SkillsSettings` (`bundledDirs`: workspace, user, then the bundled `skills/` folder) instead of a LoopClaw loader. A skill's binaries now come from the `requires-bins:` key, as in every other LoopZero app. The old `requires:` key still works for one release and logs a deprecation warning naming the file.

### Fixed

- WebChat's terminal event is typed as the bridge's `DoneEvent`: a `done` from the runner is completed (empty `result` and zero `durationMs` when missing) and then given the usage line and model, a failed turn's `done` is forwarded unchanged, and a command answered locally (`/think`, `/compact`, `/steer`, `/stop`, `/status`) ends with a complete `done` holding its reply, zero usage and zero duration, so no usage line is written for it.
- With `LOOPCLAW_BROWSER=on` the instance runs one Chromium, started with the first `/control` session and restarted if it dies, on a persistent profile (`.loopclaw/browser-profile`) that every `/control` session attaches to over loopback CDP, so a login survives between turns and two sessions can use the browser at once (#1152).
- `sessions` (list, show, export, share) and `resume` read transcripts with the SDK's `readSessionMessages` instead of parsing the JSONL by hand, so a change in the transcript format no longer breaks them silently (#1780).
- `/sessions` now lists through the SDK listing (async, newest first), so a transcript whose first line is malformed is identified by a later record. (#1943)
- Trigger delivery ids use the framework `SeenIds`, WebChat reads its body with `readCappedBody`, and the Google Chat route no longer caps the body a second time after the webhook router (#1781).
- The configuration file, the daemon unit and plist files, the pairing, device, exec-approval, MCP relay grant, visitor grant and relay state and mailbox files are written through `loopzero-sdk/persistence`, so two writers in one process no longer share a `<pid>.tmp` temporary name.
- `close()` on a running instance now also stops the channel adapters and disposes the session agents; the signal shutdown, `close()` and both start failure paths share one teardown (#1784).
- CodeQL alerts (#1726): the capture proxy forwards only `http:` URLs, `skills publish` and the control client accept only http(s) and ws(s) addresses, and `sessions share` creates its file without following a planted link.

### Added

- `LOOPCLAW_KNOWLEDGE_RECALL=on`: full-text search over the knowledge store and recall of what the owner said into the owner's direct chats; hand edits of the vault pages flow back into the store. `better-sqlite3` is an optional dependency for it.
- `LOOPCLAW_KNOWLEDGE_MAIL`, `LOOPCLAW_KNOWLEDGE_SLACK` and `LOOPCLAW_KNOWLEDGE_MEETING_NOTES`: the knowledge scribe also reads received mail, the Slack channels the bot is in and a folder of meeting transcripts. Their records are never recalled as trusted, and an instruction inside a mail is recorded as data, not obeyed.
- `loopclaw id` and `loopclaw worker join`: remote access by invite over an iroh tunnel behind `LOOPCLAW_REMOTE=on`, with operator and guest members and headless workers; a guest's tools run only in a container sandbox.
- `loopclaw id invite --role viewer` admits a member who only watches `/control/watch`; `loopclaw id connect --browser` opens the instance in a browser on the device; a rebind now reaches connected devices by itself.
- `loopclaw onboard --install-daemon` installs and starts the login service once the configuration is written, so a headless machine is set up in one command.
- `install.sh` installs the Node release pinned in `node-release.sha256` (22.23.5, Linux x64 and arm64) when `node` is missing or too old, after checking the tarball against its pinned SHA-256; `LOOPCLAW_INSTALL_NODE=no` keeps the old refusal.
- Install guides for an NVIDIA Jetson and for a Boat VM, as host or as worker.
- Talk mode detects the wake phrase in the browser (`LOOPCLAW_TALK_WAKE_DETECTION=device`, the default when wake words are set) and sends no audio until it hears it; `loopclaw talk fetch-wake-model` fetches the model. Write the phrase as it is spoken (`hey loop zero`).
- `/controlui` answers an owner on Telegram in a direct message with the way to open the panel as a Mini App, and a refusal names the requester's numeric id.
- A knowledge explorer and timeline at `/control/knowledge` and `/webchat/knowledge`, Markdown pages per entity under `.loopclaw/knowledge/vault/`, and `LOOPCLAW_KNOWLEDGE_SCRIBE`, `LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY` and `LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY` to switch off and bound the scribe.
- `/export-trajectory` (alias `/trajectory`) writes the conversation as JSONL trajectory events with the system prompt, the tools and every tool call and result, secrets masked.
- `/loop` runs every 30 seconds or more, or self-paced with no interval, each run picking the next delay; `LOOPCLAW_LOOP_PACING_MIN` lowers the self-paced minimum.
- `/tts` turns spoken replies on or off for one chat or for every chat (`on|off|inbound`, `chat on|off|default`, `audio <text>`, `latest`, `status`), kept in the state directory.
- WebChat talk mode (`LOOPCLAW_TALK=on`), with barge-in and an optional wake word (`LOOPCLAW_TALK_WAKE_WORDS`); speech goes through an OpenAI-compatible API, OpenRouter by default.
- Several accounts per platform (`<VARIABLE>__<ACCOUNT>`), each with its own adapter, sessions and webhook route `/webhooks/<platform>/<account>`, and `LOOPCLAW_ROUTES` rules `<platform>@<account>=<agent>` and `<platform>@*=<agent>`. Snoozes, `sessions_create`, trigger and MCP event reply targets and broadcast group members name `<platform>@<account>` and send through it.
- The e-mail channel reads the optional `EMAIL_IMAP_PORT` and `EMAIL_SMTP_PORT`.
- `LOOPCLAW_TOOL_DENY`, `LOOPCLAW_AGENT_TOOL_PROFILES` and `LOOPCLAW_SENDER_TOOL_PROFILES` choose and narrow the tool profile of an owner's direct chat per agent and per owner, and a claw manifest's `tools` list narrows its chats; an unknown tool name refuses the start.
- `LOOPCLAW_AGENT_MODELS` runs a `LOOPCLAW_AGENTS` agent on its own model, and a `<platform>#<channel>=<agent>` rule in `LOOPCLAW_ROUTES` binds one group or channel to an agent.
- A chat agent stops a tool after two failed guesses with different arguments, and every tool once five calls in a row bring back nothing new, including calls made in one parallel step.
- `LOOPCLAW_CLOUD_SSH_*` runs the `/control` agent's delegated `cloud` tasks in a throwaway clone on an ssh host, with the environment recipe run there, and brings the commit back to a local `task/cloud-*` branch.
- The configuration file reads other files through `include "<path>"` lines; `loopclaw doctor` and `loopclaw status` list them, `loopclaw security audit` checks their modes, and an edit to an included file is hot-reloaded.
- The automations of a `LOOPCLAW_AGENTS` agent made from a template run on the scheduler as that agent, with its persona, its MCP servers and its accepted plugins, and answer into the local inbox; one with a missing requirement is logged as disabled.
- `LOOPCLAW_AGENT_WORKERS` runs an agent's chat turns on a paired worker with the worker's own model, and `loopclaw worker serve` keeps the worker connected.
- `loopclaw login [openai] [--force]`, `loopclaw login status` and `loopclaw logout` sign in to a ChatGPT Plus or Pro plan by device code for `LOOPCLAW_MODEL=openai-chatgpt/<model>`.
- `pnpm build:sea` writes a `runtime/` directory beside the `loopclaw` executable, and `loopclaw start`, `acp`, `tui` and `import` run from it with no Node and no checkout on the machine.
- `/share` and `/share revoke` give an owner a read-only public link to a conversation, and `/api/v1/shared-sessions` receives session snapshots, with `LOOPCLAW_SESSION_SHARE=on`.
- `loopclaw visitors grant <email> --for <time> --note <text>` also lets the email through Cloudflare Access when `CLOUDFLARE_API_TOKEN` and the Access settings are present; expired visitors are removed automatically.
- `LOOPCLAW_GEOIP_DB` takes an MMDB city database, and a pairing browser is labelled with the city it connected from.
- `LOOPCLAW_ADVISOR=on` also reviews the tool loops of the `/control` agent and its workers.
- `loopclaw templates validate|create|list` creates an agent workspace for `LOOPCLAW_AGENTS` from an `AGENT.md` template.
- The custodian playbooks of the `/control` agent come from `loopzero-agents/custodian`, with seven new ones: rotate-credential, upgrade-loopclaw, manage-plugin, create-agent, configure-search, restore-backup and incident-response.
- A scheduled job can target the local `inbox` platform, so an instance with no chat platform can schedule: the answer is stored under the workspace (latest 100, secrets masked) and a `/control` agent reads it with the new `read_schedule_inbox` tool. (#1153)
- An HTTP MCP server in `LOOPCLAW_EXTERNAL_TOOLS` may carry `auth` with an `oauth` block: a test against a local MCP server that requires a bearer shows `loopzero-sdk` 5.17.0 sends the stored OAuth token on `tools/list`, so the refusal that named 5.11.0 (B-680) is lifted. An `auth` without `oauth` is still refused, as the SDK refuses it. `auth.CLIENT_SECRET` is refused: 5.17.0 never sends it to the token endpoint. Not run against a real OAuth server. (#1783)
- An MCP server's event can start an automation: with `LOOPCLAW_MCP_EVENTS_REPLY_TO=<platform>:<channel>`, LoopClaw subscribes (`events/subscribe`, Streamable HTTP, per-subscription HMAC callbacks) to the HTTP servers of `LOOPCLAW_EXTERNAL_TOOLS`, posts "event received" to that chat and then the outcome of one tool-less run that treats the event as untrusted input. Optional `LOOPCLAW_MCP_EVENTS_SERVERS`, `_CALLBACK_ORIGIN` (a public HTTPS origin), `_HOST`, `_PORT`, `_TYPES`, `_INSTRUCTIONS`. Needs `loopzero-sdk` 5.17.0 (raised, with the root override). Run against a local fake MCP server only, not a real events-profile server. (OC-115, #1545)
- `loopclaw mcp-relay smoke` runs relay, connector and `list_dir` on the loopback as a one-command check, and an end-to-end test covers a granted client, a refused tool and a revoke. OC-116 stays open: no real-client run. (#1588)
- Documented the MCP relay (`loopclaw mcp-relay serve|grant|list|revoke`, `LOOPCLAW_MCP_RELAY_URL`, `LOOPCLAW_MCP_RELAY_TOKEN`) in the README, with the clear-text and read-only-default notes, and recorded OC-116 in the parity ledger (and the inventory) as open: no hosted Control UI connected-apps view and no real-client run yet. (OC-116, #1638)
- An X (Twitter) platform: mentions of the bot account become group-thread conversations and are answered with public replies, only to authors in `LOOPCLAW_X_ALLOW_FROM` (optional guest mode with `LOOPCLAW_X_GUEST_DAILY_LIMIT`), using `loopzero-gateway-x` 0.1.0; `loopzero-gateway` is raised to 0.16.0. The rotated refresh token is kept in `x-refresh-token` under `LOOPCLAW_STATE_DIR`. Not yet run against a real X account. (OC-114, #1543)
- WeChat, WeCom, Yuanbao, QQ Bot and Zalo platforms: each runs when its `LOOPCLAW_WECHAT_*`, `LOOPCLAW_WECOM_*`, `LOOPCLAW_YUANBAO_*`, `LOOPCLAW_QQ_*` or `LOOPCLAW_ZALO_*` variables are set and receives at `/webhooks/<name>`, using `loopzero-gateway-{wechat,wecom,yuanbao,qq,zalo}` 0.1.0 from `loopzero-gateways`. Not yet run against a real account. (OC-11, #1525)
- A Raft platform: `LOOPCLAW_RAFT_ENABLED=1` wakes the agent from the Raft CLI (`raft wake --json`) and replies through `raft reply`, using `loopzero-gateway-raft` 0.1.0 from `loopzero-gateways`; optional `LOOPCLAW_RAFT_CLI_PATH`. Not yet run against a real Raft account. (OC-126, #1544)
- `loopclaw hooks list` prints each project hook in `.loopzero/settings.json` with its event, its fingerprint and whether `LOOPCLAW_APPROVED_HOOKS` approves it. (OC-87, #1615)
- A test runs `loopclaw skills publish`, `search` and `install` against the reference registry and shows the installed skill is offered on the next turn of an open session. (OC-72, #1586)
- `LOOPCLAW_ACK_REACTION=👀` reacts to each inbound message when its turn starts, through the adapter's `react` method; the gateway packages are raised to the releases that ship typing and reactions on Discord, Slack and Matrix (Teams still has no typing indicator). (#1542)
- WebChat has a language switch in its settings (English or Svenska), using the `loopzero-ui` 1.13.0 i18n layer, so switching to Svenska shows "Inställningar". (#1547)
- `loopclaw mcp-relay serve --port N [--host H]` runs the hosted MCP relay that remote MCP clients connect to: `POST /mcp` with a client grant token, and `/instance/poll` and `/instance/respond` for the instance, guarded by `LOOPCLAW_MCP_RELAY_TOKEN`. (#1635)
- OC-15 (phone calls) is shipped on Twilio: a caller who asks what time it is hears a spoken answer, and `loopclaw call` places calls. Telnyx, Plivo and media streaming are not built. (#1583)
- `loopclaw call <number> --message <text>` places an outbound phone call through Twilio and prints the call SID (OC-15, #1628). It needs `LOOPCLAW_VOICE_CALL_TWILIO_ACCOUNT_SID`, `LOOPCLAW_VOICE_CALL_TWILIO_AUTH_TOKEN` and `LOOPCLAW_VOICE_CALL_FROM_NUMBER`, and refuses any number not in `LOOPCLAW_VOICE_CALL_ALLOWED_NUMBERS`.

### Changed

- WebChat has a language switch in its settings (English or Svenska), using the `loopzero-ui` 1.13.0 i18n layer, so switching to Svenska shows "Inställningar". (#1547)
- `loopclaw skills install <name>[@<version>]` downloads a skill from the registry, checks its sha256 and installs it into `<LOOPCLAW_WORKSPACE>/skills/<name>/`. (#1631)
- A `/control` chat turn no longer writes its transcript under `HOME/.loopzero/projects` (#1434): it goes to a temp directory removed when the agent is disposed, unless `LOOPCLAW_TRANSCRIPTS=on`. The SDK still records the agent in `<cwd>/.loopzero/agents/registry.json`, without message text.
- A chat or channel turn (SMS and the rest) no longer leaves its text in a transcript file by default (#1457). Each session's transcript goes to a temp directory removed when the agent is disposed, and the memory store, which records turns, is off with it. `LOOPCLAW_TRANSCRIPTS=on` restores the transcripts under `<LOOPCLAW_WORKSPACE>/.loopclaw/` (a conversation then survives a restart) and the memory default. Trigger and WebChat agents write theirs under the workspace instead of the home directory.
- `loopclaw attach` launches Claude Code with a temporary MCP config bound to one session that expires in an hour (`--print-config` prints it); `loopclaw resume` prints the last session's messages. (#1575)
- The custodian skills go only to the owner's `/control` agent, not to its `delegate_all` workers. (#1686)
- The `/mcp` endpoint follows the Streamable HTTP transport: it negotiates the protocol version, answers notifications with 202, answers `ping`, rejects batches with a JSON-RPC error and sets `isError: false` on successful tool calls. (#1637)
- `loopclaw mcp-relay grant|list|revoke` keeps per-client grants for remote MCP clients in `mcp-relay-grants.json` (token stored as a SHA-256 hash only; default tools `list_dir` and `read_file`). (#1634)
- Add a parity harness (`pnpm --filter loopclaw parity -- --id <id>`) and a gate (`parity:gate`) that refuses unmeasured `shipped` items.
- The README documents running the published container image `ghcr.io/getloopscale/loopclaw:<version>` and how to tell whether a version has one. (#1555)
- `GET /rpc/pending_devices` lists the pending paired devices over HTTP behind the control bearer token; other `/rpc/` methods answer 400. (#1568)
- `loopclaw orders add|list|remove` keeps standing orders in the workspace's `STANDING-ORDERS.md`; every new chat session's system prompt carries them until removed. (#1614)

### Added

- Inbound Twilio phone calls (#1627, OC-15): `POST /webhooks/voice`, enabled by `LOOPCLAW_VOICE_CALL_TWILIO_AUTH_TOKEN` and `LOOPCLAW_VOICE_CALL_PUBLIC_URL`, answers a call with a spoken agent reply through TwiML `<Gather>`/`<Say>`. The signature is checked, only `LOOPCLAW_VOICE_CALL_ALLOWED_NUMBERS` are answered (caller ID is not strong authentication), and two silences or a goodbye hang up.
- `/steer <text>` (#1526, OC-52): in a chat channel, and as a `steer` frame on `/control` (answered `steer_ok`, or `no_turn` when nothing runs), the text is injected into the turn already running (SDK `queueMode: 'steer'`) instead of waiting behind it.
- `loopclaw worker pair|run|status` (#1590): a paired worker device with `--inference worker` runs model calls locally and records the provider request in its own `worker.log`; with `gateway` the message is proxied to the gateway's `/control` socket.

- `loopclaw meetings join <Meet link>` joins a Google Meet as a guest in headless Chrome and stores the captions as notes (OC-16); `meetings list` and `meetings show <id>` read them back. Speaking in the meeting is not built.
- Named sender lists (#1567): `LOOPCLAW_ACCESS_GROUPS` defines them and `LOOPCLAW_ALLOWLIST` admits `platform:accessGroup:<name>` or single senders.
- `LOOPCLAW_TOOL_PROFILE=minimal|messaging|coding|full` (#1562) gives an owner's direct chat tools (minimal: read files; messaging: plus the web; coding: plus the sandboxed shell and file writers; full: plus the interactive shell). The shell needs `LOOPCLAW_HOST_TOOLS=on` and a state directory, and stays behind exec approval. `/elevated on` now also runs that session's `shell_exec` outside the sandbox, for that session only. Unset, chat agents hold no tool, as before.

- A changed start-only setting (`LOOPCLAW_PORT`, a token, a channel or a policy) in the configuration file of a running instance now restarts LoopClaw onto the new file instead of only being reported (B-716, OC-94). Under systemd or launchd the process exits 75 and the manager restarts it; otherwise it starts its own successor, which waits for the old process to exit. A new file that would be refused at the start (a bad port or token) is refused whole and the instance keeps running. Offline-tested; the live check `tests/live/config-restart.live.test.ts` has not been run.
- Memory across surfaces (OC-56, Hermes row 3): every chat, WebChat, `/control`, TUI and desktop turn is stored in `<workspace>/.loopclaw/memory`, the `/control` agent has a `session_search` tool over all of it, and after each turn a forked reviewer with `save_memory` keeps durable facts (`LOOPCLAW_MEMORY=off` and incognito disable it). Offline-tested; the live check `tests/live/memory.live.test.ts` has not been run yet.

- Chat: `/help` (and `/commands`) lists the commands a chat answers without the model, and a typing indicator shows on the platform while a turn or `/goal` runs (OC-105, OC-106).

- WebChat backs each chat with a session agent keyed on the chat id (B-703): a follow-up message from the same page is answered by an agent that has the earlier ones in its history, and a post without a valid chat id is refused 400 `chat_id_invalid`.

- `loopclaw logs` now works outside a Linux user unit (B-718, OC-96). The process mirrors its output to `LOOPCLAW_LOG_FILE`, which the container image sets to `/data/state/loopclaw.log`; `logs` prints the last lines of that file with credential values masked.

- `loopclaw doctor`, `status` and `logs`, and hot reload of the model settings (B-399, OC-93 to OC-96). `doctor` checks the configuration offline and exits 3 on a malformed credential, naming the variable and never the value. `logs` tails the file, launchd log or user journal with credential values masked. While running, a change to `LOOPCLAW_MODEL`, `LOOPCLAW_MODEL_FALLBACK`, `LOOPCLAW_THINKING` or the model keys in the configuration file applies to the next agent without a restart; any other changed setting is reported as needing one.

- The `triage` and `triage_resume` tools of the `/control` agent (B-679, OC-66): a workflow whose
  JSON-only step (`Agent.generateObject` with `shell` withheld and memory off) returns a
  schema-checked `{ category, summary }`, then suspends for approval. `triage` reports the run id;
  `triage_resume` takes that run id and `{ approved }`, and a run id resumes once. Needs
  `loopzero-sdk` 5.14.0. Offline coverage passes; the real-model run is not recorded, so OC-66
  stays open.
- Telegram voice-note replies (B-401, OC-102), enabled with
  `LOOPCLAW_VOICE_OPENAI_API_KEY`: admitted notes are transcribed into the existing
  chat session and answered with AI-generated speech, with bounded audio requests
  and text fallback. Offline coverage passes; the real-account/model recorded run
  remains outstanding and OC-102 remains open. Talk mode and wake word belong to B-722.

- Agent to agent over A2A (B-394, OC-13). With `LOOPCLAW_A2A_TOKEN`, `POST /a2a` answers A2A
  JSON-RPC `message/send` on a fresh read-only worker, behind the bearer token, a 65536-byte body,
  a 120000 ms bound and at most 4 tasks in flight, with the reply masked;
  `GET /.well-known/agent-card.json` names the endpoint and its bearer scheme. With
  `LOOPCLAW_A2A_PEERS` and one `LOOPCLAW_A2A_PEER_TOKEN_<NAME>` per peer, the `/control` agent holds
  one `peer_<name>` tool per peer, bounded at 150000 ms. A plain-http peer off the loopback, a peer
  URL with credentials and a short or missing token are refused at start. Chat agents and workers
  never hold a peer tool. OC-82 (subagents) is recorded against the `delegate` live check (B-611).
- A `computer` tool for `/control` agents (B-676, OC-62). With `LOOPCLAW_COMPUTER=on`,
  `LOOPCLAW_HOST_TOOLS=on`, `DISPLAY` set, `xdotool` on `PATH` and `LOOPCLAW_COMPUTER_FRAMEBUFFER`
  naming the XWD file an Xvfb started with `-fbdir` keeps (`<dir>/Xvfb_screen0`), the agent can
  `screenshot`, `mouse_move`, `left_click` and `type` on that display. A screenshot is decoded in
  Node and shown to a tool-less agent on a user turn, whose description is the tool result (an
  image tool result ends an OpenRouter run). The start refuses a host that cannot run it and the
  tool is refused under `LOOPCLAW_SANDBOX=read-only`; typed text may hold no control character.
  Chat agents and workers never hold it.
- `loopclaw daemon install|uninstall|status` also runs the instance as a login service on macOS and
  Windows (B-692, OC-32). On macOS it writes a launchd agent to `~/Library/LaunchAgents` and loads it
  into `gui/<uid>`; on Windows it registers a Task Scheduler task started at logon, with no execution
  time limit. A load or registration the platform refuses leaves no definition behind. `loopclaw
update` restarts the macOS agent with `launchctl kickstart -k`. The process entry now accepts
  `--config <path>` and `--profile <name>` (a scheduled task carries no environment), so
  `loopclaw start <other argument>` exits 2 where it used to ignore the argument. The real-model
  daemon test runs on `macos-latest` and `windows-latest` through `loopclaw-daemon.yml`.
- Device pairing for `/control` (B-709, OC-91). With `LOOPCLAW_CONTROL_TOKEN` and `LOOPCLAW_STATE_DIR`
  set, the owner's `/control` socket answers `{"type":"pair_code"}` with a one-time setup code valid for
  ten minutes, `{"type":"pending_devices"}` with the requests waiting, and
  `{"type":"approve_device","id":...}` with `device_approved`. A new device posts
  `{ code, name, token }` to `POST /control/pair` with a token of its own (32 characters or more) and
  gets `202 { id }`; its token still answers `401` on `/control` until the owner approves it, and then
  opens the socket like the owner's token, except that a device socket cannot issue a code or approve
  (`forbidden`). `<LOOPCLAW_STATE_DIR>/devices.json` (mode 0600) keeps only each approved token's
  SHA-256 digest. `{"type":"revoke_device","id":...}` on the owner socket ends an approved device's
  access (`device_revoked`) and closes the sockets it already has open. A device token needs 10 distinct
  characters, at most 20 requests wait at once (`429` beyond that, and a request lapses with its code),
  and a `POST /control/pair` body over 64 KiB answers `413` without being read in full.
  SHA-256 digest. Without a state directory or a control token pairing is off and nothing changes.
- `loopclaw security audit [--fix]` (B-708, OC-89). It reads the configuration the start would see
  and reports risky settings by id without printing a value: a file or its own directory open
  beyond the owner, a public bind, `LOOPCLAW_DM_POLICY=open`, an unconfined sandbox and a short
  token. `--fix` narrows the file to 600 and its own directory to 700 and leaves the other
  findings to a person; the exit code is 3 while findings remain.
- `delegate`, `question`, `task_declare` and `task_complete` on a `/control` agent (B-611).
  `delegate` hands one task to the same read-only worker `delegate_all` uses and returns its
  answer; `question` answers `{ ok: false, error: "no_asker" }` at once, because the `/control`
  socket has no frame to answer a question mid-turn, and tells the model to ask in its reply; the
  two task tools keep each agent's declarations in a registry of its own. Chat agents and workers
  still hold none of them.

- Signed triggers, a hook approval gate and `/goal` (B-397). `LOOPCLAW_TRIGGERS` names triggers,
  each with `LOOPCLAW_TRIGGER_<NAME>_SECRET` (16 characters or more), `_REPLY_TO`
  (`<platform>:<channel id>` on a configured platform) and optional `_INSTRUCTIONS`; a bad one
  refuses the start, naming the variable. `POST /hooks/<name>`, signed like a GitHub webhook
  (`x-hub-signature-256`), answers `202` and starts one run on a fresh tool-less agent whose answer
  is sent once to the reply channel; a wrong or missing signature answers `401` with nothing run or
  written, a repeated `x-loopclaw-delivery` id `200`, an id over 256 characters `400`, and a reply
  platform not yet started `503`. Every agent now carries a hook approval gate on its local options:
  a hook command runs only when its fingerprint is listed in `LOOPCLAW_APPROVED_HOOKS`. `/goal <text>`
  runs the chat agent's goal loop under `LOOPCLAW_GOAL_TOKEN_BUDGET` tokens (default 20000) and
  replies once with the final status and answer. Trigger secrets and approved fingerprints are
  masked in the output, and a trigger's reply and a `/goal` reply are masked like a chat reply
  (B-398); a trigger run frames its tool results as untrusted data like every other send. The parity ledger is unchanged: OC-17, OC-86 and OC-87 stay `open`.

- Each finished turn reports its tokens and USD cost, OpenTelemetry export is available, and a
  stopped instance can be backed up and restored (B-400, OC-97 to OC-99). Every chat, `/control`
  and WebChat turn writes one `loopclaw: usage …` line, the `/control` `done` frame carries
  `usage`, `model` and `costUsd` or `costUnpriced: true`, and the WebChat `done` event carries
  `usage`, `cost` (absent when unpriced) and `model`; an unpriced run is never reported as 0.
  `/usage off|tokens|cost|full` sets a footer per conversation, reset to off on restart.
  `LOOPCLAW_OTEL=on` with `OTEL_EXPORTER_OTLP_ENDPOINT` exports the SDK's spans and histograms over
  OTLP/HTTP, without prompt or reply content; it adds six exact `@opentelemetry/*` dependencies.
  `loopclaw backup <dir>` and `loopclaw restore <dir>` copy the state directory and workspace with
  a sha256 manifest, leaving out credentials and a migration import. Every start now takes
  `<state directory>.instance.lock` and refuses while another process holds it. The parity ledger
  records OC-97 as shipped, checked by `tests/live/usage.live.test.ts`; OC-98 and OC-99 stay open,
  their missing halves carried by B-712 and B-713.
- Fetched content reaches the model as data, and no configured value is sent to a person or a
  client (B-398, OC-88 and OC-90). Every agent send passes the SDK's `toolResultGuard`, so a tool
  result is framed in `<untrusted-tool-output>`, and every system prompt opens with a notice that
  framed text is data. One list of configured values, the one the process output mask already used, now
  also masks chat replies, broadcast answers and threads, and every `/control`, session and WebChat
  event, with a value split across streamed deltas held back until it can be told apart. The parity
  ledger records OC-88 and OC-90 as shipped, checked by `tests/live/security.live.test.ts`; OC-89,
  OC-91 and OC-92 stay open.
- Scheduled jobs and a heartbeat (B-396; OC-84, OC-85 and Hermes row 4 shipped). `/control` agents
  hold `schedule_job`, `list_scheduled_jobs` and `cancel_scheduled_job`, so the owner schedules a
  prompt in a sentence; chat agents never hold them. Jobs are kept in
  `<workspace>/.loopclaw/schedules.json` (mode 0600, a malformed file refuses the start) and run on
  the SDK `Cron` timer as read-only worker agents that hold no schedule tool. Each run's prompt
  carries the last 4000 characters of the previous answer, and the answer is sent to the job's
  platform and channel through the gateway's `DeliveryRouter`, unless it is `[SILENT]` alone, with
  every configured value masked as in a chat reply (OC-90). A run's send frames its tool results as
  data (OC-88). A
  failed run sends one failure line, an overlapping fire is skipped, and the shutdown aborts runs in
  flight before the platforms stop. `LOOPCLAW_HEARTBEAT="<cron> <platform>:<channel>"` runs
  `HEARTBEAT.md` from the workspace as a prompt on each fire, and nothing when the file is absent or
  blank. The mechanism is `loopzero-agents/tools` (`createJobStore`, `createScheduler`,
  `createScheduleTools`), in this repository. The live check is `tests/live/scheduler.live.test.ts`.
- `/control` agents get `run_code` and `delegate_all` (B-386). With `run_code` the agent writes a
  script that calls `read_file`, `list_dir`, `web_fetch` and `web_search` (when configured) as
  `api.<name>(input)` inside a QuickJS-WASM sandbox from `loopzero-agents/code-mode-quickjs`. Only
  the script's result reaches the model, and the file contents it read do not. Each call passes the
  same `.loopzero`/`.loopclaw` veto as a direct call, and the tool's description tells the model the script is JavaScript. A script gets 10 s, 32 MiB and 16 calls, and a
  result over 16384 characters is refused with its length. With `delegate_all` the agent runs 1 to 4
  tasks at once on fresh `worker` agents that hold only the read-only tools, so a worker can neither
  run a script nor delegate. A worker that fails is reported as `delegation_failed` beside the others.
  Cancelling the `/control` turn stops both: the script and the tool call it awaits end, and each
  worker's run is cancelled and disposed, so no worker keeps spending tokens after the turn is gone.
  Chat replies still get no tool. The app pins `quickjs-emscripten-core` and
  `@jitl/quickjs-wasmfile-release-sync` at 0.32.0. The parity ledger records OC-65 and H-5 as
  shipped, checked by `tests/live/code-mode.live.test.ts`.
- A terminal UI and a desktop client of the one running instance (B-376, OC-36 desktop part, H-1).
  `/control` chat frames may name a `session`: one agent is kept per session id
  (`^[A-Za-z0-9_-]{1,64}$`), at most 16, the least recently used idle one disposed first and `busy`
  when all 16 run, all disposed when the control plane closes. `{"type":"interrupt","session"}`
  stops that session's turn (the owner gets `interrupted`, another socket `interrupt_ok`, an idle
  session `no_turn`) by aborting the signal the turn was sent with, and a socket that closes cancels
  the session turns it owns; the next chat frame on the session redirects on the same agent, and one
  sent while the cancelled turn unwinds waits up to 5 s for it. Session turns stream text as it is
  generated. Sessionless frames are unchanged. `pnpm --filter loopclaw run tui` opens an Ink TUI on
  `loopzero-tui` (multiline input, `/interrupt`, `/new`, `/quit`, tool cards, Esc to interrupt), and
  `desktop:sidecar` is the process the desktop template's shell spawns per turn; both read
  `LOOPCLAW_CONTROL_TOKEN`, `LOOPCLAW_PORT`, `LOOPCLAW_CONNECT_HOST` (default `127.0.0.1`) and
  `LOOPCLAW_SESSION` (default `owner`), build no agent, and print neither the token nor the model key.
  Upstream in this repository: `loopzero-tauri`'s `cancelCommand`, the desktop template's
  `cancel_turn`, and the timeline translator exported from `loopzero-agents/bridge`.
- Install, configure, run as a service, containerise and update LoopClaw (B-374, OC-30 to OC-34):
  - `git clone … && loopzero/apps/loopclaw/install.sh` builds the app from a source checkout and
    writes the `loopclaw` launcher into `~/.local/bin` (`LOOPCLAW_BIN_DIR` picks another directory).
    It never writes into Node's global directory.
  - `loopclaw onboard` asks for the model, the key (never echoed), the port, the owners and the
    workspace, or takes them as `--yes` flags with the key read from the variable
    `--api-key-env` names. It checks them the way the start does and writes
    `~/.config/loopclaw/loopclaw.env` at mode 0600. A refused value writes nothing.
  - The entry loads that file (`LOOPCLAW_CONFIG` names another one), and a variable set in the
    environment wins over it.
  - `loopclaw start` runs the instance in the foreground.
  - `loopclaw daemon install|uninstall|status` runs it as a `systemd --user` unit. macOS and
    Windows are refused by name until B-692.
  - `loopclaw update [--channel stable|dev]` (`LOOPCLAW_UPDATE_CHANNEL`) fast-forwards the
    checkout on `main` or `develop`, rebuilds and restarts the unit. It refuses a checkout with
    local changes or local commits.
  - `apps/loopclaw/Dockerfile` builds an image that runs as a non-root user and keeps every write
    under `/data`.
  - Installing from the npm registry (B-691): `npm i -g loopclaw` installs the published package, whose
    `workspace:*` ranges `pnpm publish` resolves to real versions. `loopclaw update` still needs a checkout.
- Importing a Claude Code or Hermes setup (B-375, OC-35): `node dist/import-main.js --from
claude-code|hermes` (`pnpm --filter loopclaw run import`, with `--source`, `--project` and `--home`)
  copies the instructions, MCP servers, skills and memories of the setup into
  `LOOPCLAW_STATE_DIR/import` at 0700/0600, after the framework's `loadMcpJson` reads the staged MCP
  file back; a server it would ignore refuses the whole import and a previous import is left as it
  was. It prints a count per kind and a `dropped <path>: <reason>` line for every entry it did not
  carry, and no MCP `env` or `headers` value. The next start writes `loopclaw: imported <kind> setup:
...` after its instance line and hands the import to the `/control` agent only: instructions and
  read-only memory in its system prompt, the skills inline with a `skill_read` tool, and the MCP
  servers only with `LOOPCLAW_IMPORTED_MCP=on` (any other value stops the start). Channel, session
  and WebChat agents, and the `run_code` and `delegate_all` workers, receive nothing from it. With
  `LOOPCLAW_HOST_TOOLS=on` and `LOOPCLAW_IMPORTED_MCP=on`, the start refuses an imported stdio
  command, cwd or script argument (absolute, with a slash, or a file in the cwd, each resolved as
  the SDK spawns it) inside a root the sandboxed shell can write, as for `LOOPCLAW_EXTERNAL_TOOLS`.
  The import's env and header values of 8 characters or more are masked in the process output. An
  import holds `LOOPCLAW_STATE_DIR/import.lock`: a second import is refused while it runs, and a
  start leaves an import's swap in flight alone.
- An OpenAI-compatible HTTP API and tool invocation over HTTP (B-373, OC-26, OC-27), behind
  `LOOPCLAW_CONTROL_TOKEN`: `GET /v1/models` and a non-streaming `POST /v1/chat/completions` that
  the official `openai` client can call, answered by one turn of an agent that holds no tool, and
  `POST /tools/invoke` running one tool of exactly the `/control` set, with the state-directory veto
  and the tool's own input schema applied before it runs. `stream: true` is refused (400
  `stream_unsupported`), bodies are capped at 1 MiB, and the API keeps no state between requests.
  The two handlers are the new `createOpenAICompatibleRoutes` and `createToolInvokeRoute` of the
  upstream package `loopzero-agents/bridge`, which also now holds the capped body reader the
  webhook router uses.
- The `digest` tool of the `/control` agent (B-387, OC-66): a typed two-step workflow from
  `loopzero-sdk/workflow`, where a draft step on a fresh agent with no tool, no `shell` and memory off
  lists the key points of a text, and a second step checks them as `{ points }` (1 to 10). Each call
  writes one line, `loopclaw-workflow: digest <run id> <status> <completed>/2 steps`, without the
  text; a run that does not complete reaches the model as a tool error. Chat-reply agents hold no
  tool.
- A headless browser for `/control` agents (B-383): with `LOOPCLAW_BROWSER=on` each `/control`
  agent gets the pinned `@playwright/mcp` server (0.0.83) over stdio, headless Chromium on an
  isolated profile, so it reads what a page renders with JavaScript; chat agents never get it. The
  start refuses any other value, a missing `@playwright/mcp`, `PLAYWRIGHT_BROWSERS_PATH=0`, and a
  browsers directory with no Chromium build, naming `pnpm --filter loopclaw run browser:install`,
  the new script that installs the build the server's Playwright expects. The README says how to
  give Chromium its system libraries without root (`LD_LIBRARY_PATH`). The parity ledger records
  OC-60 as shipped, checked by `tests/live/browser.live.test.ts`; OC-62 (computer use) stays open.
  The server runs under a wrapper that leaves out `browser_run_code_unsafe` (host code execution
  outside the sandbox) and starts it in a temporary directory removed on exit, so its files never
  land in the workspace; the path veto also refuses a browser `filename` into `.loopzero` or
  `.loopclaw`.
- The shell's sandbox mode is the operator's choice (B-392): `LOOPCLAW_SANDBOX` takes `read-only`,
  `workspace-write` (the default, as before) or `danger-full-access`, and any other value stops the
  start, with host tools off too. Under `read-only` the shell can write nothing and `write_file`,
  `edit_file` and `apply_patch` are not registered; under `workspace-write` it can write only
  `files/` and `/tmp`; under `danger-full-access` it runs unconfined, the start needs no
  bubblewrap and prints one line saying so, and still refuses a `LOOPCLAW_STATE_DIR` under `files/`,
  which the file-writing tools can rewrite. `read-only` with `LOOPCLAW_BROWSER=on` stops the start:
  the browser server runs unsandboxed and writes files. An unenforced sandbox under the other two
  modes refuses the start naming `LOOPCLAW_SANDBOX` and the fix (install bubblewrap, allow
  unprivileged user namespaces). The parity ledger records OC-76 as shipped, checked by
  `tests/live/sandbox.live.test.ts` against a real model; `non-main` and per-session scope wait on
  B-683. The `loopclaw` CI job installs bubblewrap for the confinement tests.
- MCP servers and ACP coding agents for the `/control` agent (B-388), named in one JSON file by
  `LOOPCLAW_EXTERNAL_TOOLS`. MCP servers reach the SDK's `mcpServers` option; each ACP agent is one
  `createACPTool` from `loopzero/server/agent`, run in `files/`, with every permission request
  refused. The start validates the file before any runner starts and refuses an HTTP server's
  `auth` (the SDK ignores it, B-680), `envPolicy: "all"`, a relative command or stdio `cwd`, a
  timeout that is not whole milliseconds up to 2147483647 (Node fires a longer timer after 1 ms), a server name the SDK
  would rewrite or the `browser` server already uses, an ACP name that collides with another tool
  (`run_code`, `delegate_all` and `digest` included), and, with host tools on, any ACP agent
  (it would run unsandboxed in `files/`, which the shell writes) and a file or stdio command under
  `files/` or `/tmp`. Header and env values are masked and the start prints one line naming the
  servers and agents; chat replies still get no tool. An ACP agent starts through `env -i` with only
  `PATH`, `HOME` and the locale, terminal and XDG variables, so no LoopClaw secret is in the
  environment it receives; it runs as the LoopClaw user and can still read LoopClaw's environment
  from `/proc`, so this is not a secret boundary. A command that cannot be found or run is reported
  under its own name, not `env`'s. A bare ACP command is looked up only
  on the absolute `PATH` entries and started by its absolute path, and the agent receives only those entries as its
  `PATH` (or none), so an empty, `.` or relative entry never runs a file from `files/` (B-706). Its stderr is not masked and it has no `env` option (B-681). The parity ledger records OC-67 and OC-68 as shipped,
  checked by `tests/live/external-tools.live.test.ts`, with their missing parts filed as B-680,
  B-681, B-682, B-684 and B-685.
- The `/control` agent's tools (B-382): `read_file`, `list_dir`, `view_image`, `web_fetch` and
  `todolist` always, all from `loopzero-agents/tools` and bound to `files/` under the working
  directory; `web_search` with `BRAVE_API_KEY` (or `LOOPZERO_SEARCH_API_URL` with
  `LOOPZERO_SEARCH_API_KEY`); `git_diff` when `files/` is a repository and the sandbox is enforced;
  and `write_file`, `edit_file`, `apply_patch` and a bubblewrap-sandboxed `shell_exec` with
  `LOOPCLAW_HOST_TOOLS=on`. The start refuses any other `LOOPCLAW_HOST_TOOLS` value, host tools
  without bubblewrap, in a working directory under `/tmp` or with `LOOPCLAW_STATE_DIR` under
  `files/` or `/tmp` (where the shell could rewrite `pairing.json`), a symlinked tool root, and half
  a search configuration, before any runner starts; with host tools on it prints that the shell can
  read every file the process user can read. A path into `.loopzero` or `.loopclaw` and an unscoped
  `git_diff` are refused before the tool runs, the SDK's own `shell` is never offered, and chat
  replies still get no tool. The parity ledger records OC-58, OC-59 and OC-69 as shipped, checked
  by `tests/live/tools.live.test.ts`, with their missing parts filed as items; OC-63 waits on a
  search key.
- The owner reaches the control plane from another machine over an SSH local forward (B-512,
  OC-24). The README's "Remote access over SSH" section gives the command,
  `ssh -N -L 18789:127.0.0.1:<LOOPCLAW_PORT> <user>@<host>`, and needs no public bind: the forward
  delivers every request from `127.0.0.1`, so `LOOPCLAW_CONTROL_TOKEN` stays the whole gate, and
  `tests/remote-access-source.test.ts` fails in CI if LoopClaw's source starts reading a peer address
  or the manifest gains an SSH library. SSH is the one remote path shipped: OC-24 also names
  Tailscale serve/funnel and trusted-proxy identity, and neither is built, so the ledger's `shipped`
  row covers SSH alone. The live check (`LOOPCLAW_LIVE=1`) runs a real `sshd` of its own from a temp
  directory and proves 401 without or with a wrong token, 404 with the token unset, a real-model
  turn, a reconnect with no restart, that the turn crossed that `sshd`, that no process printed the
  token, and that `~/.ssh` is untouched.
- Several instances on one host (B-514). `LOOPCLAW_PROFILE=<name>` (`^[a-z0-9][a-z0-9-]{0,15}$`)
  keeps an instance's SDK state, `auth.json`, pairing store and agent working directory, with the tools' `files/` root,
  under `~/.loopzero/profiles/<name>` (mode 0700), and names it `loopclaw-<name>` in its first stderr line,
  `loopclaw-<name>: instance started, profile directory <dir>`, and in its process title. A bad
  name, or a profile beside `LOOPZERO_HOME`, `LOOPZERO_AUTH_HOME` or `LOOPCLAW_STATE_DIR`, stops the
  start with exit 1 and creates nothing. Without a profile the start is unchanged apart from its new
  first line, `loopclaw: instance started, no profile`.
- Exact dependency versions and an audit of what LoopClaw installs (B-406). Every entry of
  `apps/loopclaw/package.json` is now an exact version or `workspace:*`, and `pnpm --filter loopclaw
run check:versions` refuses any other form (`^`, `~`, `>=`, `*`, a tag, `workspace:^`, `file:`,
  `link:`, `npm:`, git), printing one `<section> <name> <specifier>` line per non-exact entry and
  exiting 1. `pnpm --filter loopclaw run audit` runs one workspace `pnpm audit --json` and exits 1
  on any advisory whose path starts at LoopClaw, dev tree included, or at a production dependency
  of a `workspace:*` package LoopClaw links (pnpm reports those under the linked package, never
  through the app), ignoring the other importers; it exits 2 when pnpm's report or the lockfile
  cannot be read, when the lockfile has no `apps/loopclaw` importer, is not `lockfileVersion`
  9.0 or lists an importer dependency with no `version:` line (a layout the reader does not know
  fails closed instead of dropping the linked packages), or when an advisory is malformed.
  `check:versions` reads only the app's manifest: the root `pnpm.overrides` still decide what
  `zod` (`^4.6.6`) and `loopzero-sdk` resolve to, and `--frozen-lockfile` keeps that resolution
  to what the lockfile records. `vitest` and
  `@vitest/coverage-v8` move to 4.1.12, past two `@vitest/mocker` advisories, and `vite` 7.3.7 is a
  direct devDependency. The `loopclaw` CI job runs both commands.
- Only the owner talks to the instance (B-371). `LOOPCLAW_OWNERS` (required) names who the
  instance serves; anyone else is refused before the agent runs, as `LOOPCLAW_DM_POLICY` says:
  `pairing` (default) answers a stranger's DM with a 6-digit code the owner approves by sending
  `/approve <code>` in a DM, kept in `LOOPCLAW_STATE_DIR/pairing.json`; `allowlist` answers
  `LOOPCLAW_REFUSAL_TEXT`; `disabled` answers nothing; `open` lets every direct message through. A
  refused sender is answered at most once an hour and never in a group, where only owners and paired
  senders are answered under every policy, so two instances in one channel stop answering each other
  (under `open`, their direct messages still can). `LOOPCLAW_GROUP_ACTIVATION` (`mention` by default) makes Slack, Mattermost,
  WhatsApp and Telegram groups answer only a mention, and an owner's `/activation` changes a Telegram
  group's mode. `LOOPCLAW_BROADCAST_GROUPS` shares one bounded agent thread across channels on
  several platforms. The parity ledger records OC-18, OC-19 and OC-21 as shipped, checked against a
  real model by `tests/live/authorization.live.test.ts` (`LOOPCLAW_LIVE=1`). An existing setup must
  now set `LOOPCLAW_OWNERS`, and `LOOPCLAW_STATE_DIR` under the default policy, or the start stops
  naming the variable. `LOOPCLAW_OWNERS` and `LOOPCLAW_BROADCAST_GROUPS` refuse an `email:` or
  `sms:` entry, and an e-mail or SMS sender is never an owner or paired: nothing authenticates an
  e-mail's From header or a text's caller id, so a forged one could act as the owner and `/approve`
  anyone (CWE-290). Under every policy but `open` such a sender gets no reply at all, since the
  reply would go to the address the forger wrote, and the start says so for each configured e-mail
  or SMS channel. A platform the policy does not know is never trusted.
- Chat sessions (B-378): each chat is now one continuing conversation instead of a fresh agent per
  message. A group or forum topic is one conversation for all its members; direct messages follow
  `LOOPCLAW_DM_SCOPE` (`main`, `per-peer` with `LOOPCLAW_PEER_LINKS`, `per-channel-peer`, the
  default, or `per-account-channel-peer` with `LOOPCLAW_ACCOUNT_LABEL`). A message sent while the
  chat's turn runs is answered after it, with that turn in its history, and a conversation survives
  a restart. Sending exactly `/new` or `/reset` starts the chat afresh without a model turn.
  **`LOOPCLAW_WORKSPACE` is now required**: an absolute, existing directory, under whose `.loopclaw/`
  (mode 0700) every chat's transcript and `sessions.json` are kept; under `LOOPCLAW_PROFILE` the
  profile sets it to its own `workspace` and refuses an explicit one, so two profiles never share a
  conversation. Two sender ids that differ only in `-` or `_` get two conversations. Every sender who reaches the agent
  (an owner, a paired sender, and anyone under `LOOPCLAW_DM_POLICY=open`, B-371) has their messages
  stored there; delete the directory while
  LoopClaw is stopped to forget every conversation. `LOOPCLAW_SESSION_IDLE_MINUTES` (default 30)
  and `LOOPCLAW_MAX_OPEN_SESSIONS` (default 200) bound the agents kept open. `/control` turns are
  unchanged: one agent per turn. The parity ledger records OC-50 to OC-52 as shipped, checked
  against a real model by `tests/live/sessions.live.test.ts`; OC-51 names B-596 (a SQLite session
  store) and OC-52 names B-599 (idle reset) and B-601 (steer and collect) as their gaps.
- WebChat: with `LOOPCLAW_WEBCHAT_TOKEN` set (32 characters or more), the control-plane port serves
  a browser chat at `/webchat` (B-368). Build the page with `pnpm --filter loopclaw run build:web`;
  without the bundle `GET /webchat` answers 503 and names the script. The page asks for the token,
  keeps it in the tab's `sessionStorage` and sends it only as `Authorization: Bearer`; a missing or
  wrong token answers 401 before any agent is built, a post over 64 KiB answers 413, and a client
  that leaves while its post is still being read gets a 400 rather than an error in the log. Each
  message runs one agent turn streamed through `POST /webchat/chat` by the framework's route
  generator, and closing the tab mid-answer cancels the turn. Each chat id is one conversation (B-703): its messages reach one session
  agent, so a follow-up sees the earlier ones, and two chat ids never share history; a post with no
  valid chat id answers 400 `chat_id_invalid`. Without the token every `/webchat` path answers 404 and the start says
  `loopclaw: webchat off (LOOPCLAW_WEBCHAT_TOKEN unset)`. The token is masked in the output like
  the control token.
- A control plane: `pnpm --filter loopclaw run build && pnpm --filter loopclaw start` starts one
  process that serves HTTP and an owner WebSocket on one port (B-372). It binds `127.0.0.1` unless
  `LOOPCLAW_HOST` names another address; a non-loopback address also needs
  `LOOPCLAW_PUBLIC_BIND=yes`, and the generic `HOST` is never read. A busy port or an address the
  host does not have is refused by name, and the listening line is read from the socket. `GET
/health` answers `{"status":"ok"}`. With `LOOPCLAW_CONTROL_TOKEN` set (32 characters or more),
  `/control` accepts a WebSocket carrying `Authorization: Bearer <token>` and runs one agent turn
  per `{"type":"chat","message":"..."}` frame, streaming each event as `{"type":"event"}` and
  ending with exactly one `{"type":"done"}` or `{"type":"error","code":"turn_failed"}`. The start
  refuses a missing `LOOPCLAW_MODEL`, model key or `LOOPCLAW_PORT` before anything opens, passes
  `LOOPZERO_API_KEY` or else `OPENROUTER_API_KEY` to the SDK, and exits 0 on SIGINT or SIGTERM. No
  secret is ever written to its output. Each turn's agent runs without the SDK's `shell` tool and with
  memory off, so a chat frame runs no host command and writes no transcript. The parity ledger records OC-22 and OC-23 as shipped,
  checked against a real model by `tests/live/control-plane.live.test.ts` (`LOOPCLAW_LIVE=1`).
  The channel loop's webhook routes (B-369) are served by this same listener.
- LAN discovery (B-513): a LoopClaw bound to a LAN address announces itself over mDNS as one
  `_loopclaw._tcp` service whose SRV record carries the port the listener holds and whose TXT record
  holds only `path=/control`, so `avahi-browse -rt _loopclaw._tcp` or `dns-sd -B _loopclaw._tcp`
  finds it without knowing its address. A loopback bind announces nothing, `LOOPCLAW_MDNS=off` turns
  it off, and any other value stops the start. The service is withdrawn before the listener closes,
  on a signal and when a caller closes the running instance itself.
  A discovery failure writes one `LoopClawDiscoveryError` line and LoopClaw keeps serving. Finding an
  instance does not give access to it: `/control` still needs the owner's token. The parity ledger
  records OC-25 as shipped, checked against a real model by `tests/live/lan-discovery.live.test.ts`
  (`LOOPCLAW_LIVE=1`), whose passing run on 2026-10-26 is recorded.

- LoopClaw now replies on the ten gateway platforms (B-369).
  - `node dist/main.js` (`pnpm start`) serves the webhook routes on the control plane's listener
    (`LOOPCLAW_PORT`, `127.0.0.1` unless `LOOPCLAW_HOST` says otherwise) and runs one gateway runner per
    configured platform: Telegram, Discord, Slack, Matrix, Mattermost, e-mail, LINE, WhatsApp
    Cloud, Teams and SMS (Twilio). A platform runs when every one of its `LOOPCLAW_*` variables is
    set; a platform missing any is skipped with one line naming the missing variables. A platform
    that cannot connect, or takes longer than 30 seconds, stops only itself.
  - Each message with text gets one agent turn and exactly one reply, in the platform's own
    rendering (`channelRendering`, from `loopzero-gateway` 0.11.0 in `loopzero-gateways`). A turn
    with no visible answer replies "I could not come up with an answer to that.", and a failed
    turn replies with the presenter's error sentence. The agent runs `LOOPCLAW_MODEL` with the
    control plane's model key, has no tool and keeps no memory: the SDK's `shell` tool is withheld and memory is off, because whoever
    reaches the agent writes the prompt (everyone under `LOOPCLAW_DM_POLICY=open`, B-371). Every configured credential, both model keys when they are set, and
    the control token are masked as `[redacted]` in everything the process writes to stdout and stderr, including what
    the adapters write themselves.
  - Webhook platforms post to `/webhooks/line`, `/webhooks/sms`, `/webhooks/whatsapp` (GET answers
    Meta's subscription check) and `/webhooks/teams`, which answer without waiting for the agent
    turn: 200 once delivered, 400 for a malformed body, 401 for a bad signature or a refused Teams
    token, 503 while the platform has not connected or when nothing took the message (so the
    provider can retry), 500 when the delivery itself failed, 404 for a platform that is not
    configured, 405 for a wrong method, and 413 for a body over 1 MiB.
    LINE replies use the push API; no reply token is kept.
  - SIGINT or SIGTERM stops every runner, letting in-flight turns drain for up to 10 seconds each,
    then closes the server.
  - The Teams route checks each activity's token against `LOOPCLAW_TEAMS_CLIENT_ID` and does not
    pin the tenant: `loopzero-gateway-teams` 0.3.0 documents that a verifier built with a tenant
    refuses every Bot Framework activity, because connector tokens carry no tenant claim.
    `LOOPCLAW_TEAMS_TENANT_ID` is still required, by the Teams adapter that sends the replies.
  - No platform was verified with a live reply in this change: acceptance rests on unit and
    integration tests over fakes and local servers. Three live limitations are known: WhatsApp
    Cloud send (Meta error 130497, the business account is restricted in Brazil), SMS free text
    (Twilio trial error 572006) and Teams (no Teams tenant to test with).

- A CI job that runs this package's three gates — `test`, `typecheck`, `boundaries` — on every
  push to the trunk. `grep -rn loopclaw .github/workflows/` returned zero lines across 12 workflow
  files until now, so from B-004 onward the gates held exactly as long as somebody remembered to
  run them. Each gate is its own step, so a red run names which one failed instead of reporting
  that the job failed. It waits on `typecheck-build` and downloads the built packages, because the
  app links `loopzero-http` and `loopzero-agents` from this workspace (B-372).

- A parity ledger and the command that checks it. OBJ-6 counts 113 rows, the 106 capabilities of
  the OpenClaw inventory and the 7 Hermes rows, and until now they were counted by eye.
  `parity/ledger.json` answers each row as `open`, `out` (a reason of 8 words or more, a
  `human/<name>` declarer and a date) or `shipped` (one of this app's own test files, under
  `tests/` or `tools/` as `vitest.config.ts` collects them, declaring an `it` or `test` call whose
  title is exactly the named one, outside a comment and outside any `.skip` or `.todo`, and a
  `verified_on` date no later than today).
  `pnpm --filter loopclaw run parity` reads both source tables where they live, prints
  `shipped N · out M · open K` and one line per violation, and exits 1 while any violation
  remains. On day one it printed `shipped 0 · out 9 · open 104`. Paulo then answered the plan's
  two open questions, recorded in `parity/decisions-2026-10-06.md`: OC-37, OC-40 and H-7 are out,
  and OC-41 stays open until the terminal UI ships. The command now prints
  `shipped 0 · out 12 · open 101` and exits 1: that red run is the count. The command is not a CI
  step yet; the checker's tests run in the existing `test` step, and a new `lint` script and CI
  step run ESLint over `tools/`, which the root config's `apps/**` ignore left unread.
- An activity ledger records each exec decision (command, run id, who approved, when) in `activity.jsonl` in the state directory; `loopclaw audit [--run <id>]` prints it. (#1573)
- `LOOPCLAW_DATABASE=postgres://...` keeps the scheduled jobs in PostgreSQL, through the LoopZero storage manager, instead of `schedules.json`. (#1565)
- `loopclaw state port --to postgres://...` copies the scheduled jobs from the files to PostgreSQL, refuses a target that already holds rows unless `--force`, prints the rows copied per store and never deletes the source. (#1640)
- With `LOOPCLAW_MCP_RELAY_URL` and `LOOPCLAW_MCP_RELAY_TOKEN` set, the instance dials out to an MCP relay, pulls JSON-RPC jobs and answers them with the `/control` tools limited to each job's granted tools. (#1636)
- `loopclaw proxy validate` checks that the operator's HTTPS proxy is reachable, and `loopclaw proxy start` runs a local capture proxy; a process started with `LOOPCLAW_DEBUG_PROXY_URL` (or `LOOPCLAW_PROXY_URL`) routes its requests through it, and `loopclaw proxy sessions` lists them. (#1571)
- Add a reference skill registry server (publish, search, versions, download).
- `loopclaw skills search <term>` lists the skills in the registry named by `LOOPCLAW_SKILLS_REGISTRY` that match the term, one `name  latest  description` line each. (#1630)
- `loopclaw visitors grant <email> --for 7d | revoke | list` manages expiring WebChat visitor grants; with `LOOPCLAW_VISITOR_ACCESS=on`, a trusted-proxy identity (for example the e-mail Cloudflare Access forwards) opens WebChat before its grant expires and is refused after. (#1582)
- WebChat answers `/status`, `/model`, `/think`, `/compact`, `/stop` and `/steer` without a model turn (no usage line), routed with the `loopzero-agents` command router. `/status` and `/model` are answered on channels too. (#1563)

### Fixed

- The process entry refuses the names every object inherits (`constructor`, `toString`, `hasOwnProperty`, `__proto__`) instead of taking them as flags, and treats such a name given as the value of `--config` or `--profile` as data. `parseEntryArguments` looked flags up with `FLAGS[flag]` and `value in FLAGS`, which read the prototype chain: `['constructor', 'value']` returned `ok: true` and wrote a property named after a function into `env`, so `main.ts` never exited 2, and `['--config', 'toString']` was refused as a missing value. It now reads own properties only (getloopscale/loopzero#1143).

- `pnpm --filter loopclaw exec eslint src tests` lints the app's TypeScript sources and tests (B-664).
  `eslint.config.mjs` ignored `src/**` and `tests/**` and the root config ignores `apps/**`, so no
  linter read a LoopClaw `.ts` file and the command exited 2 with every file ignored. The config now
  reads both with `typescript-eslint`'s recommended set; the 16 errors it found are fixed.

- A `delegate_all` worker whose parent turn was cancelled could end the whole process: when its
  run's cancellation rejected and its stream or `wait()` rejected too, the cancellation's rejection
  was never observed, and Node's default for an unhandled rejection is to exit. The cancellation's
  failure is now caught where it starts and reported beside the run's (B-398 review, LCR #76).
- A configured value holding a marker pair (`**`, `~~`, `-_x_-`) reached a chat reply with only its
  markers removed: the reply was masked after the platform's dialect had rewritten them, so the
  rendered value no longer matched. The turn's text is now masked as it streams, before the
  presenter renders it, with the same hold-back for a value split across frames, and masked again
  after rendering (B-398 review, LCR #78).
- An owner's `/approve` whose `pairing.json` write failed lost the code: the store dropped it
  before the save, and the stranger, refused for the hour, could not ask for another. A failed save
  now keeps the code until it expires, so the owner can send the same `/approve` again (B-371).
- An unreadable `pairing.json` or state directory stopped the start only after the start line was
  written and the output mask and signal handlers were installed, and nothing removed them. The
  pairing store is now loaded before any of that, so such a start fails leaving nothing behind
  (B-371).
- This app's vitest config was the only one of ten in the monorepo without a `maxWorkers` cap —
  verified independently by a reviewer, who counted the ten files and confirmed the nine. It now
  carries the same expression the other nine compute, which makes a config mismatch unreachable by
  construction.

  **What this entry claimed and could not support.** It first said the missing cap CAUSED a +55%
  regression in `vitest run tests/unit/`, citing 265.61/307.19s before registering this app in the
  root `projects` list and 417.68/469.02s after. A reviewer refuted the mechanism twice, and
  structurally rather than by re-measuring: `vitest list tests/unit/` selects zero specs from this
  project, because the filter is a path substring this app's test path does not contain — so a
  project with no specs never reaches the code a worker cap governs; and vitest 4's
  `resolveMaxWorkers` falls back to the ROOT config's value before the per-core default, and the
  root has carried 8 throughout. The interval was observed. The cause was not established, the
  post-cap runs (337.79/241.31s) spread 97s against a declared noise floor of 41.6s, and two
  samples per condition cannot tell them apart.

### Security

- `LOOPCLAW_OWNERS` refuses an `imessage:` or `raft:` owner, and senders on those platforms can no longer be owners. A Raft wake names the agent itself as its sender, so any wake read as the owner; the Messages database also holds SMS relayed from an iPhone, whose caller id anyone can set.
- A CRITICAL and a HIGH CVE shipped in this package's own declared toolchain. `vitest` was
  declared `^2.1.0` and installed 2.1.9, inside the range of `vitest <3.2.6` — "Vitest UI server
  listening, arbitrary file read and execute" — and dragged `vite <=6.4.2`'s `server.fs.deny`
  bypass with it. Measured by `pnpm audit --json`, which reported them attributable to
  `apps__loopclaw>vitest`.

  The fix is one line, and the reason it was needed is worth more than the fix: every other
  package in this monorepo declares `vitest: ^4.1.9` or `^4.1.11`. This app was the only one on
  the 2.x line, because the declaration was written without checking what the workspace uses.
  Bumped to `^4.1.9`, resolving 4.1.11; the suite passes 6/6 with no migration, since six sibling
  packages had already been running that major. Workspace criticals went 1 → 0, highs 1 → 0,
  moderates 12 → 7.

  It was found one item late. The dependency audit written for the change that introduced the
  declaration returned PASS_WITH_CAVEATS and does not contain the word `vitest`: it read
  `dependencies` and skipped `devDependencies`. That earlier verdict is left standing in its own
  file with a note pointing here, because a verdict silently corrected is a verdict nobody can
  audit.

### Fixed

- The declared build produced nothing. `package.json` declares `build: tsc -p tsconfig.json` and
  `tsconfig.json` sets `outDir: ./dist` and `declaration: true`, but `noEmit: true` is inherited
  from the root config and was never overridden — so the command exited 0 and created no `dist/`.
  Found by the phase-2 quality evaluator, which failed the phase at 0.55 rather than accept it.

- The composition root could not build the one thing it exists to build. `withAgent` resolved
  through the SYNCHRONOUS `container.resolve` while the declared factory type accepts a Promise —
  and `Agent.create`, the canonical agent factory, is async. Every real consumer would have got
  `AsyncProviderInSyncResolveError` instead of an agent. Three reviewers reached it independently by
  execution; both shipped tests used a synchronous factory, so neither tsc nor the suite could see
  it. One word: `resolveAsync`.
- Two dependency declarations that nothing on disk satisfied. `loopzero-sdk` was declared `^5.9.1`
  against a lockfile pinned to 5.9.0, and `dependency-cruiser` was declared `^16.0.0` and never
  installed — the binary that actually ran the boundary gate was the root's 17.4.3. A reviewer
  measured `pnpm install --frozen-lockfile` failing with `ERR_PNPM_OUTDATED_LOCKFILE`, which is
  CI's default here. The lockfile now resolves 5.9.1, and the redundant declaration is gone rather
  than corrected: the root already declares and installs the tool, so adding a second one was the
  parsimony violation. Under the declared major it was also worse than redundant — `16.10.4` cruises
  `0 modules, 0 dependencies` on this tree and exits 0, which is the vacuous gate the config's own
  docblock exists to prevent.

### Added

- Three tests for what the first round could not see: an async factory (RED before the fix above),
  the typed `ScopeViolationError` refusal this module's docblock rests on, and one boundary sharing
  one agent across two resolves — the behaviour that separates REQUEST from TRANSIENT, which a
  reviewer showed the original suite could not distinguish.

- A typecheck that actually reads the tests (`tsconfig.test.json`). The existing `tsconfig.json`
  excludes `tests/`, so `tsc --noEmit` resolved zero test files and a fabricated method call passed
  it silently — a reviewer found it. The new config was proven to arm before being committed.
- Architecture boundaries for this application (`.dependency-cruiser.cjs`): production must not
  import tests, and nothing may import the composition root but an entry point. The first was
  proven to fire by a deliberate violation. The second could not be: `src/` holds one file and the
  rule's own lookahead excludes it, so its source set is empty today. A reviewer measured that and
  a second confirmed it — the sentence that stood here claimed both, and only the commit message
  was accurate.
- A third test pinning the composition root's surface to exactly one key, which is what makes
  "no caller can resolve outside a request" true by construction rather than by a guard.

- The composition root (`src/composition.ts`) — the first code in this application. It exposes a
  request BOUNDARY rather than a resolve, because the container refuses a REQUEST-scoped resolve
  outside one with a typed error, and a boundary opened per resolve would make "one agent per
  request" mean "one agent per call" (B-004).
- The application's TypeScript and test configuration, and its four runtime dependencies. They are
  installed from the registry rather than linked: `loopzero-di` is a sibling repository outside this
  workspace, and `pnpm-workspace.yaml` states the rule for exactly that case.

- The maintenance registry: `BACKLOG.md`, created after `cycle-brainstorm` returned
  `PRODUCT_ALIGNED`. Honestly empty — the ten technical pieces are what the product is made of,
  not work somebody filed, and seeding them would manufacture items with no `why_now` and no
  owner. Routing resolves for two domains (`loopclaw`, `loopzero`) with the specialist on disk.

- Ten registered items, B-001 to B-010 — seven for the pieces the signed cascade committed and
  has not started, three for rows OBJ-6 declares unmeasured. Each carries a `why_now` naming what
  changed here (the signature, the all-ten platform decision, a delivered sibling piece), a
  verifiable DoD, and `blocked_by` where a decision or another repository is genuinely in the way.
  No item was derived from a piece alone.

- The product scope exists: `apps/loopclaw`, a workspace member under the monorepo's root
  toolchain. Nothing is implemented yet — this entry records the scope root that
  `cycle-brainstorm` requires before a product vision can be written (Unbreakable Rule 6).
- The four product documents, written from an interview rather than derived: what LoopClaw is
  and is explicitly not, five objectives each carrying a metric and a horizon, seven
  requirements each serving an objective, and eight technical pieces each realising a
  requirement. `.squad/wiki/product/`. Unsigned — the alignment gate scores 100% of what a
  script can check and refuses to sign the part it cannot.
