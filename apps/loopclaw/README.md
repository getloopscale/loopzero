# LoopClaw

A personal AI assistant that lives where its user already writes: one agent answering on Telegram,
Discord, Slack, Matrix, Mattermost, e-mail, LINE, WhatsApp, Microsoft Teams, Google Chat, Signal, iMessage, Raft, X (Twitter), WeChat, WeCom, Yuanbao, QQ Bot, Zalo, SMS, IRC, Nextcloud Talk, Nostr, Feishu/Lark, Synology Chat, Twitch, Zalo Personal, ClickClack and Buzz.

## Install

From the npm registry (Node 22.18.0+ or 24.11.0+):

```bash
npm i -g loopclaw
```

The package is built JavaScript, so this is the install for small machines too: it passed on a
2 GB arm64 machine with no swap (`tests/container/registry-install.container.test.ts`).

From a checkout, to work on LoopClaw or to run an unreleased commit:

```bash
git clone https://github.com/getloopscale/loopzero.git loopzero && loopzero/apps/loopclaw/install.sh
```

This compiles the framework's packages on the machine, one at a time, and needs at least 5 GiB of
memory, against 2 GB for the npm install: with less, the build stops before it starts and points to
`npm i -g loopclaw` (getloopscale/loopzero#35). It needs `git` and network access to the npm registry. With no `node`, or one
older than 22.18.0 (on Node 22) or 24.11.0, on Linux x86_64 or arm64 it downloads the Node release
pinned in `node-release.sha256` from nodejs.org, refuses it unless its SHA-256 matches the pin, and
installs it in `~/.local/share/loopclaw/node`; `LOOPCLAW_INSTALL_NODE=no` makes it stop instead. The script installs
and builds LoopClaw and its workspace packages in the clone, then writes the launcher
`~/.local/bin/loopclaw` (`LOOPCLAW_BIN_DIR` picks another directory). It says so when that
directory is not on your `PATH`. With no `pnpm` installed, it puts corepack's `pnpm` in
`~/.local/share/loopclaw/bin` for the build. It never writes into Node's global directory. Running
it again rebuilds and rewrites the same launcher.

Guides for particular hosts: [NVIDIA Jetson](docs/install/jetson.md) and
[a Boat VM](docs/install/boat.md), as the host or as a worker.

Then write the configuration and start:

```bash
loopclaw onboard     # asks for the model, the key (not shown), the port, the owners and the workspace
loopclaw start
```

`loopclaw acp` serves the `/control` agent over the Agent Client Protocol on stdio, so an editor such as Zed can use it as an agent server (command `loopclaw`, args `acp`). Tool calls ask the editor for permission.

`loopclaw onboard --yes --model <id> --api-key-env <NAME> --port <n> --owners <platform:id,...>`
does the same without prompts, and reads the key from the variable `--api-key-env` names. The key
never goes on the command line. The file is `~/.config/loopclaw/loopclaw.env` (mode 0600, in a
0700 directory), or `loopclaw-<profile>.env` with `LOOPCLAW_PROFILE`, or the path in
`LOOPCLAW_CONFIG`. A variable set in the environment wins over the file. Onboarding checks every
value the way the start does and writes nothing when one is refused. It keeps an existing file
unless you pass `--force`. `--install-daemon` then runs `loopclaw daemon install` (below), so a
headless machine is set up in one command.

Onboarding also asks whether the owners' chats get a shell and file tools (`LOOPCLAW_HOST_TOOLS`,
`--host-tools` with `--yes`, below). The answer offered is `on` where bubblewrap can confine the
shell and `off` where it cannot, and `on` without bubblewrap is refused before anything is written,
since the start would refuse it.

The configuration file can read other files with `include "<path>"` lines, for example to keep the
model key in a file of its own. A relative path resolves against the directory of the file holding
the line. Includes nest up to 10 levels, and a later line replaces an earlier definition of the
same setting, so put `include` lines first when the main file should override them.
`loopclaw doctor` and `loopclaw status` list every included file, and an edit to an included file
is hot-reloaded like an edit to the main file. `onboard --force` rewrites the main file and drops
its `include` lines.

## Run as a service

```bash
loopclaw daemon install     # writes the platform's service definition, loads it and starts it
loopclaw daemon status      # exit 0 when the service is running, 3 otherwise
loopclaw daemon uninstall   # stops the service and removes its definition
```

The service runs `node <checkout>/apps/loopclaw/dist/main.js` with the configuration file's
absolute path, in the configured `LOOPCLAW_WORKSPACE`, and restarts on failure. With
`LOOPCLAW_PROFILE` set, the service is named `loopclaw-<profile>`, and several profiles run side by
side. `install` refuses when the configuration file or the build is missing. Each platform has its
own backend:

| Platform | Service                                      | Definition                                                           | Output                               |
| -------- | -------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------ |
| Linux    | a `systemd --user` unit                      | `~/.config/systemd/user/<name>.service`                              | `journalctl --user -u <name>`        |
| macOS    | a launchd agent, loaded into `gui/<uid>`     | `~/Library/LaunchAgents/<name>.plist`                                | `~/Library/Logs/loopclaw/<name>.log` |
| Windows  | a Task Scheduler task, started at your logon | the task `<name>`, registered from an XML file that is removed again | not captured                         |

A systemd user unit stops when you log out unless lingering is on. `install` prints the command
when it is off: `loginctl enable-linger "$USER"`. The macOS agent and the Windows task start when
you log in. On Windows the task passes its configuration as `--config` and `--profile` arguments,
because a scheduled task carries no environment; the entry accepts those two arguments on every
platform and exits 2 on any other.

`loopclaw update` restarts the Linux unit and the macOS agent onto the new build. On Windows it
cannot run `install.sh`, so rebuild by hand and run `loopclaw daemon install` again.

### Checking on a running instance

```bash
loopclaw status           # the instance, its configuration file, model and channels, then the service state
loopclaw health           # asks the instance's own /health; exit 0 when it answers, 1 with the reason when not
loopclaw doctor           # the configuration, the model key at the provider and the running instance; --offline skips the last two, --fix repairs what it safely can
loopclaw logs --follow    # the last lines of the log, then each new line as it is written
```

`logs` reads `--file` or `LOOPCLAW_LOG_FILE` when either is given, and the service's own log
otherwise. Every line goes through the secret mask before it is printed: the values of the
configured credentials first, then patterns that look like tokens. `--follow` prints whole lines
only, so a value split across two writes is still masked, and it ends on Ctrl+C. `--lines <n>`
sets how many trailing lines come first (100 by default).

## Container

A release that publishes a new `loopclaw` version to npm also publishes the image
`ghcr.io/getloopscale/loopclaw:<version>` (and `:latest`). It is available from the first release
after this change; a release that does not bump loopclaw publishes no image. To tell whether a
version has an image, run `docker manifest inspect ghcr.io/getloopscale/loopclaw:<version>`: it
exits 0 when the image exists and non-zero when it does not.

```bash
docker run -d --name loopclaw --user "$(id -u):$(id -g)" \
  -v ~/.config/loopclaw:/data -p 127.0.0.1:8787:8787 ghcr.io/getloopscale/loopclaw:<version>
```

Until a release has published an image, or to run unreleased code, build it from a checkout:

```bash
docker build -f apps/loopclaw/Dockerfile -t loopclaw .     # from the repository root
```

The image runs `/app/apps/loopclaw/dist/main.js` as a non-root user, reads the configuration file
`/data/loopclaw.env`, and keeps every write under `/data`: `LOOPCLAW_STATE_DIR=/data/state`,
`LOOPCLAW_WORKSPACE=/data/work` and `LOOPZERO_HOME=/data/loopzero`. These are set in the image and
win over the file, so a file onboarded on the host works unchanged. Mount the directory that holds
`loopclaw.env` at `/data`, and run with `--user` set to the uid that owns it, because the file is
mode 0600. Inside a container the listener binds `0.0.0.0` (`LOOPCLAW_PUBLIC_BIND=yes`), so the
control token is the whole gate on `/control`. Publish the port on `127.0.0.1` unless you mean to
expose it.

## Update

```bash
loopclaw security audit        # report risky configuration; --fix narrows the file and directory modes (exit 3 while findings remain)
loopclaw update                  # the stable channel: follows main, which only releases reach
loopclaw update --channel dev    # follows develop, where work is integrated before a release
```

`LOOPCLAW_UPDATE_CHANNEL` sets the default channel; `stable` is used when neither is given. The
command fetches the channel's branch, switches the checkout to it, and fast-forwards it. Then it
runs `install.sh` again and restarts the instance's unit when one is installed. A checkout with
local changes, or with commits the channel does not have, is refused before anything moves, and
the message names the branch. A run whose install or restart failed is finished by the next
`loopclaw update`, which says `already up to date` only when the build and the unit both run the
checked-out commit. The first update after `loopclaw daemon install` always rebuilds and restarts.

## Configuration

LoopClaw reads its configuration from environment variables, all prefixed `LOOPCLAW_`. The full
list, with a comment per variable, is in [`.env.example`](./.env.example).

```bash
cp apps/loopclaw/.env.example apps/loopclaw/.env   # git ignores .env
chmod 600 apps/loopclaw/.env
```

Load it into the process with `node --env-file=apps/loopclaw/.env ...`, or into the shell with
`set -a; . apps/loopclaw/.env; set +a`. Variables already set in the environment work the same way,
so a file kept outside the repository and sourced from your shell profile is also fine.

### Required

| Variable                                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_MODEL`                           | Model id the agent runs, e.g. `openrouter/google/gemini-2.5-flash-lite`. There is no default: startup fails and names the variable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `LOOPZERO_API_KEY` or `OPENROUTER_API_KEY` | The model key, passed to the SDK; `LOOPZERO_API_KEY` wins when both are set. With neither set, a model on a provider's own route reads that provider's key (`anthropic/...` reads `ANTHROPIC_API_KEY`, `huggingface/...` reads `HF_TOKEN`), and the refusal names the variable it expects. Local routes (`ollama/`, `lmstudio/`, `llamacpp/`, `meta/` for Muse) need no key. `loopclaw login` signs in to a ChatGPT Plus or Pro plan for `openai-chatgpt/<model>`; `loopclaw login status` and `loopclaw logout` check and remove it.                                                                                                                                                                                                                                  |
| `LOOPCLAW_PORT`                            | Port of the one listener that serves the webhook routes, `/health` and `/control`. Digits only, 0 to 65535.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `LOOPCLAW_STATE_DIR`                       | Where pairings are kept. Required under the default `LOOPCLAW_DM_POLICY=pairing`; see below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `LOOPCLAW_OWNERS`                          | Who the instance serves: comma-separated `platform:senderId`, e.g. `telegram:42,matrix:@me:matrix.org`. Required even with no platform configured; see [Who may talk to the instance](#who-may-talk-to-the-instance).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `LOOPCLAW_TRANSCRIPTS`                     | `on` or `off` (default `off`). Off, a chat turn's transcript is kept in a temp directory removed when the session's agent is disposed and the memory store is off, so a message is stored in no file; the cost is that a conversation does not survive a restart, `session_search` finds nothing, and memory is off (`LOOPCLAW_MEMORY=on` with transcripts off refuses to start). On, each chat's transcript is kept under `<LOOPCLAW_WORKSPACE>/.loopclaw/`, a conversation survives a restart, and memory follows `LOOPCLAW_MEMORY`.                                                                                                                                                                                                                                 |
| `LOOPCLAW_INCOGNITO`                       | `on` or `off` (default `off`). On, a chat session keeps its transcript in a private temp directory that is removed when the session's agent is disposed, sends nothing to telemetry, and its progress lines on a channel carry a tool's name and a status word with no tool input, status detail or reasoning. The process's own start and error lines are unchanged; they carry no turn content.                                                                                                                                                                                                                                                                                                                                                                      |
| `LOOPCLAW_FAST_MODEL`                      | A model `/fast` also switches a chat to. Same provider as `LOOPCLAW_MODEL`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `LOOPCLAW_LOOP_PACING_MIN`                 | The shortest delay a self-paced `/loop` may pick, from `1s` to `1h`; `1m` when unset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `LOOPCLAW_DEEP_RESEARCH`                   | `on` gives `/control` agents `deep_research`, a report where each sentence cites a passage of a page it read, and gives them and an owner's direct chat `deep_research_start`, `deep_research_status`, `deep_research_result` and `deep_research_cancel`. A job runs in the background, reads web pages and PDFs, is kept under `<workspace>/.loopclaw/research/`, resumes after a restart and sends its report to the chat that asked. `loopclaw research list \| show <id>` reads the jobs. Needs web search configured.                                                                                                                                                                                                                                             |
| `LOOPCLAW_KNOWLEDGE` | `on` gives `/control` agents the `knowledge_*` tools over `<workspace>/.loopclaw/knowledge/knowledge.json`: facts, beliefs, commitments and typed relations about people and other entities, each with its source; withdraw, merge and unmerge; history and the ontology (`vault/ontology.yaml`, or the default one). It also learns the facts and commitments an owner states in a direct chat, and commits every change to a Git repository in that directory (needs `git` on `PATH`; a failed commit keeps the change). `loopclaw knowledge timeline <entity> \| checkpoints \| restore <commit>` reads and restores it. Each entity is also a Markdown page under `vault/`; a hand edit of a page is read back into the store before the next change, and a page that conflicts with the store is left alone and copied to `vault/.conflicts/`. `/control/knowledge` (control token) and `/webchat/knowledge` (a paired browser) show a read-only explorer and timeline; the explorer also lists vault pages that conflict with the store and, with recall on, searches every record. |
| `LOOPCLAW_KNOWLEDGE_RECALL` | `on` (with `LOOPCLAW_KNOWLEDGE=on`) opens a full-text index beside the store (`knowledge.index.sqlite`, rebuilt from it; needs the optional dependency `better-sqlite3`, or the start is refused), adds `knowledge_search`, and recalls matching records into the owner's direct chats: only what the owner stated or a conversation sourced, never the agent's own inferences, framed as reference and never kept in the session's history. Nothing is recalled in group chats. `LOOPCLAW_KNOWLEDGE_RECALL_ITEMS` (6), `LOOPCLAW_KNOWLEDGE_RECALL_CHARS` (1500) and `LOOPCLAW_KNOWLEDGE_RECALL_TIMEOUT_MS` (200) bound one turn's recall; past the timeout the turn goes on without it. |
| `LOOPCLAW_KNOWLEDGE_SCRIBE` | `off` stops the background scribe that learns from chats; `on` by default when `LOOPCLAW_KNOWLEDGE` is on. `LOOPCLAW_KNOWLEDGE_SCRIBE_RUNS_PER_DAY` (default 200) and `LOOPCLAW_KNOWLEDGE_SCRIBE_CHARS_PER_DAY` (default 2000000) bound what it spends. |
| `LOOPCLAW_KNOWLEDGE_MAIL` | `on` (with `LOOPCLAW_KNOWLEDGE=on` and the e-mail channel) hands every mail the e-mail channel receives to the knowledge scribe, before the e-mail trigger, which still gets it. Records are sourced as that mail and never recalled as trusted; a mail that addresses the assistant leaves no record. |
| `LOOPCLAW_KNOWLEDGE_SLACK` | `on` (with the Slack channel) reads the messages of the Slack channels the bot is in, per channel in windows of `LOOPCLAW_KNOWLEDGE_SLACK_WINDOW_MESSAGES` (20) or after `LOOPCLAW_KNOWLEDGE_SLACK_IDLE_MS` (600000) of quiet; `LOOPCLAW_KNOWLEDGE_SLACK_CHANNELS` limits it to a comma-separated list of channel ids. Direct messages are left to the chat scribe. Once the Slack account has started, the history of those channels is read too: at most `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY` (200, `0` for none) messages per channel, no older than `LOOPCLAW_KNOWLEDGE_SLACK_HISTORY_DAYS` (30) days, with a cursor per channel in `<workspace>/.loopclaw/knowledge/slack-history-cursors.json` so a restart reads only what came after. The history needs the `channels:read`, `groups:read`, `channels:history` and `groups:history` bot scopes. |
| `LOOPCLAW_KNOWLEDGE_MEETING_NOTES` | A folder (relative to the workspace) of `.md`/`.txt` meeting transcripts, looked at every `LOOPCLAW_KNOWLEDGE_MEETING_NOTES_INTERVAL_MS` (60000); each new or changed file is read once, and which ones were read is kept in `.loopclaw/knowledge/meeting-notes-seen.json`. |
| `LOOPCLAW_DATABASE`                        | `sqlite` (default, same as `files`) or a `postgres://user:password@host:port/db` URL (a secret ref works). With a URL the scheduled jobs are rows in the `loopclaw_schedules` table instead of `.loopclaw/schedules.json`, and the exec approval receipts are rows in `loopclaw_approval_receipts`, which `loopclaw audit` reads; both survive a restart. The chat sessions' transcripts, their usage records and the memory search index go to the `loopclaw_chat` schema too (through `loopzero-storage-postgres`), so an instance started on another host with an empty disk resumes them; the memory facts stay Markdown files under the state directory, and a session that keeps no transcript (`LOOPCLAW_TRANSCRIPTS=off`, incognito) writes nothing to the database. The memory index needs the pgvector extension (`CREATE EXTENSION vector;` once, as a role that may). The start fails if the database cannot be reached, with no fallback to the files. Needs the `pg` package installed beside loopclaw. `loopclaw state port --to <postgres url> [--force]` copies the existing jobs across, not the receipts (it refuses a target that already holds rows unless `--force`, prints the rows copied per store, and never deletes the source). Stop the instance first: a job written while the port runs can be missed). |
| `LOOPCLAW_MEMORY_BACKEND`                  | `builtin` (default), `loopmem`, `mem0`, `honcho`, `supermemory` or `sdk-memory`. `loopmem` keeps memory on a [LoopMem](https://github.com/getloopscale/loop-mem) server you run: `LOOPMEM_URL` is its address and `LOOPMEM_API_KEY` its key, when it has one. Each saved fact is mirrored to the server and recalled from it when a session opens, so an instance on empty directories still remembers. The hosted three do the same against their service (key in `MEM0_API_KEY`, `HONCHO_API_KEY` or `SUPERMEMORY_API_KEY`; install `loopzero-memory-<name>` and its peer SDK). `sdk-memory` gives agents `loopzero-sdk-memory`'s provider. The built-in store stays the fallback.                                                                                   |
| `LOOPCLAW_WORKSPACE`                       | Absolute path of an existing directory. Each chat's transcript and the session generations are kept under `<LOOPCLAW_WORKSPACE>/.loopclaw/` (created with mode 0700). Startup fails and names the variable when it is unset, relative or not a directory. Under `LOOPCLAW_PROFILE` the profile sets it to its own `workspace` and an explicit value is refused (see [Several instances on one host](#several-instances-on-one-host)).                                                                                                                                                                                                                                                                                                                                  |

Remembered facts are scoped to who said them: all owners (`LOOPCLAW_OWNERS`) and `/control` share one scope, every other DM sender has their own, and a group or thread has one per channel. A fact is recalled only into sessions of its scope. Facts saved before scopes existed count as the owner's.

### Thinking

`LOOPCLAW_THINKING` sets how much the model reasons before it answers: `off`, `minimal`, `low`,
`medium`, `high`, `xhigh` or `max`. Unset or `off` sends no reasoning request and the model uses
its own default. `/think <level>` changes it for one conversation. The level is passed to the
provider as it is written, and a provider or model that does not know a level refuses the turn.

The reasoning itself is hidden. `/reasoning on` shows it in that chat ahead of each answer, and
`LOOPCLAW_DISPLAY_<PLATFORM>_SHOW_REASONING=on` sets it for one platform.

### Model fallback

`LOOPCLAW_MODEL_FALLBACK` names the models a turn is rerun on when `LOOPCLAW_MODEL` fails before
it produced any output: one id, or several separated by commas, tried in that order.

```bash
LOOPCLAW_MODEL=openrouter/google/gemini-2.5-flash
LOOPCLAW_MODEL_FALLBACK=openrouter/google/gemini-2.5-flash-lite,openrouter/openai/gpt-4o-mini
```

Every model in the list runs on the same key as the primary, so they belong to the same provider.
A rate limit, a provider outage and a model the provider retired (HTTP 404) move the turn to the
next name. A request the provider calls invalid, such as a model id that never existed, does not:
it is reported as the configuration mistake it is. A turn that already produced text or called a
tool stays on its model.

`LOOPCLAW_MODEL_KEYS` holds more keys of the same provider, separated by commas. The model key
(`OPENROUTER_API_KEY` or `LOOPZERO_API_KEY`) is used first; when the provider throttles it (HTTP
429), reports it out of credit (402) or refuses it (401), the turn goes on with the next key. A key
is tried before a fallback model is. It needs a `LOOPCLAW_MODEL` that names its provider, as in
`<provider>/<model>`, and the extra keys are masked in everything the instance prints and replies.

A model served on this machine needs no key. `LOOPCLAW_MODEL=ollama/<model>` runs on the Ollama
server at `OLLAMA_HOST` (`http://127.0.0.1:11434` when unset), and `lmstudio/<model>` on LM Studio
at `LMSTUDIO_HOST`. The start asks for neither `LOOPZERO_API_KEY` nor `OPENROUTER_API_KEY` on these
two, and a cloud key that is set is not sent to the local server. The model has to be one the
server already holds, and one that calls tools, since the agent's tools go with every request.

### Who may talk to the instance

Only the owners in `LOOPCLAW_OWNERS`, and the senders an owner pairs, reach the agent. Everyone else
is refused before the agent runs. In a group a refused sender never gets a reply, under every
policy below; owners and paired senders are answered there as in a direct message.

| Variable                    | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_OWNERS`           | Required. `platform:senderId` entries, comma-separated; the platform is one of the ten below, and an id may contain colons (Matrix). An entry on a platform that does not authenticate its sender is refused, so nobody can write as the owner: `email` (the From header), `sms` (the caller id), `imessage` (the Messages database also holds SMS relayed from an iPhone), `raft` (a wake names the agent itself as the sender), `irc` (a nick), `nextcloud_talk` and `nostr`. For the same reason an e-mail or SMS sender is never an owner or paired, and under every policy but `open` gets no reply at all, since the reply would go to whatever address the sender wrote; the start says so for each such channel configured. |
| `LOOPCLAW_DM_POLICY`        | What a direct message from anyone else gets: `pairing` (default) a pairing code, `allowlist` the refusal text, `disabled` nothing, `open` the agent. A refused sender is answered at most once an hour; after that, silence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `LOOPCLAW_STATE_DIR`        | Directory holding `pairing.json` (mode 0600, the directory created 0700). Required under `pairing`, optional otherwise; pairings made earlier still apply when it is set. A `pairing.json` that does not parse stops the start. With `LOOPCLAW_HOST_TOOLS=on` it may not lie under `files/` or `/tmp`, which the sandboxed shell can write.                                                                                                                                                                                                                                                                                                                                                                                         |
| `LOOPCLAW_REFUSAL_TEXT`     | The refusal under `allowlist`. Default `This assistant answers its owner only.`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `LOOPCLAW_GROUP_ACTIVATION` | `mention` (default) answers a group message only when it mentions the bot; `always` answers every message from an owner or a paired sender. It is the mode of every group on Telegram, Slack, Mattermost, WhatsApp, Discord, Matrix and Teams until an owner sends `/activation mention` or `/activation always` in a group, which changes that group for as long as the instance runs. On any other platform the adapter cannot tell a mention, and a group message from an owner or a paired sender is answered either way.                                                                                                                                                                                                       |
| `LOOPCLAW_BROADCAST_GROUPS` | Channels that share one agent thread: `"name=platform:channelId,platform:channelId;name2=..."`. Double-quote the value in the env file: the shell loader (`set -a; . ./.env`) cuts an unquoted value at the first `;`. Each group needs two channels or more, a channel belongs to one group, and an `email:` or `sms:` channel is refused for the reason above. The thread keeps the last 20 turns, at most 16384 characters, and every answer reaches every member channel.                                                                                                                                                                                                                                                       |
| `LOOPCLAW_ACCESS_GROUPS`    | Named sender lists: `"family=matrix:@a:hs,matrix:@b:hs;..."`. Double-quote the value. An `email:` or `sms:` sender is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `LOOPCLAW_ALLOWLIST`        | Senders answered besides the owners and paired senders: `platform:senderId` or `platform:accessGroup:<name>` (members on that platform only), comma-separated. A group not defined in `LOOPCLAW_ACCESS_GROUPS` stops the start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**Pairing.** Under `pairing` a stranger's first direct message is answered with a 6-digit code,
valid for one hour. The owner approves it by sending `/approve <code>` to the bot in a direct
message; the sender is then paired, across restarts.

**Group activation.** Slack, Mattermost and WhatsApp read the mode at start. On Telegram an owner
can send `/activation mention` or `/activation always` in a group to change that group's mode until
the instance restarts.

**`open` lets two instances talk to each other.** Under `pairing`, `allowlist` and `disabled`, two
LoopClaw instances in one channel stop after at most two direct messages and never reply in a
group, because neither is the other's owner. Under `open` both answer every direct message, so two
instances can keep answering each other's DMs on the seven platforms whose adapters do not drop a
message written by another bot. Choose `open` only for an instance no other bot writes to.

### Chat sessions

Every chat is one continuing conversation, kept across messages and across restarts: a group or a
forum topic is one conversation for all its members, and a direct message follows
`LOOPCLAW_DM_SCOPE`. A message sent while the chat's previous turn still runs is answered after it,
with that turn in its history. Sending exactly `/new` or `/reset` starts the chat afresh: LoopClaw
answers `Started a new conversation.` and runs no model turn; the earlier transcript stays on disk.

| Variable                             | Meaning                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_DM_SCOPE`                  | How direct messages are grouped: `main` (one conversation for every direct message), `per-peer` (one per person, across platforms, through `LOOPCLAW_PEER_LINKS`), `per-channel-peer` (the default: one per platform and sender) or `per-account-channel-peer` (the same, keyed with `LOOPCLAW_ACCOUNT_LABEL` as well).       |
| `LOOPCLAW_PEER_LINKS`                | `<platform>:<senderId>=<name>` pairs separated by commas; senders linked to one name share a session under `per-peer`. A name holds letters, digits and underscores.                                                                                                                                                          |
| `LOOPCLAW_ACCOUNT_LABEL`             | Required by `per-account-channel-peer`.                                                                                                                                                                                                                                                                                       |
| `LOOPCLAW_SESSION_IDLE_MINUTES`      | Minutes a chat's agent stays open with no turn, 1 to 1440, default 30. Its conversation is kept: the next message resumes it from disk.                                                                                                                                                                                       |
| `LOOPCLAW_MAX_OPEN_SESSIONS`         | Chat agents kept open at once, 1 to 10000, default 200; above it the least recently used idle one is closed.                                                                                                                                                                                                                  |
| `LOOPCLAW_TRANSCRIPT_RETENTION_DAYS` | Days a chat transcript is kept, 1 to 3650, default 30. The daemon removes older transcripts at start and daily; the chat's current transcript, one a running turn holds, and the newest transcript are never removed. `loopclaw sessions gc [--dry-run] [--days <n>]` runs it by hand; `--dry-run` lists and removes nothing. |
| `LOOPCLAW_SESSION_TOOLS`             | `on` gives an owner's direct chat `sessions_create`, `session_snooze`, `session_project` and `progress_card`, `/control` the first three, and the owner commands `/snooze` and `/project`.                                                                                                                                    |
| `LOOPCLAW_SESSION_CHATS`             | `<platform>:<dm\|group\|thread>:<channelId>` entries, comma separated: chats besides the requester's own where `sessions_create` may open a session. Each platform needs an owner in `LOOPCLAW_OWNERS`.                                                                                                                       |
| `LOOPCLAW_PROJECTS`                  | `<id>=<absolute directory>` entries. A session moved into one works there; a Git project gets its own worktree under `<workspace>/project-worktrees` on a `session/...` branch. Refused with `LOOPCLAW_SANDBOX_BACKEND=ssh`, `crabbox`, or `openshell` in `remote` mode or with `LOOPCLAW_SANDBOX_OPENSHELL_NAME` set; mirrored `openshell` gives each project its own sandbox.                                                                        |
| `LOOPCLAW_PROGRESS_CARD`             | `on`: on a platform that can edit messages, a long turn shows one progress message, edited as tools and plan steps move and ending as a summary.                                                                                                                                                                              |

**What is stored, and who can write it.** Every sender who reaches the agent starts a conversation:
an owner, a paired sender, and under `LOOPCLAW_DM_POLICY=open` anyone who can message the bot. Every
message and reply is kept in
`<LOOPCLAW_WORKSPACE>/.loopclaw/`. Chat agents still run without the `shell` tool and with memory
off. To forget every conversation, stop LoopClaw and delete that directory.

### Several agents

`LOOPCLAW_AGENTS=work=/abs/workspace,family=/abs/other` adds agents beside the instance's own one,
`main`. Each has its own workspace, so its own persona and skill files. `LOOPCLAW_ROUTES` says
which messages reach which agent, as comma-separated rules: `slack=family` binds a platform,
`matrix:@ana:example.org=work` one sender on it, and `discord#<channel id>=work` one group or
channel, which wins over a sender rule for the messages posted there. A message no rule matches
goes to `main`.

`LOOPCLAW_AGENT_MODELS=work=openrouter/anthropic/claude-sonnet-4.5` runs that agent's chat sessions
on its own model; the start checks its key as it checks `LOOPCLAW_MODEL`'s. A malformed entry, an
unknown agent or a model without a key refuses the start, naming the variable.

### Several accounts of one platform

A platform's variables with a `__<ACCOUNT>` suffix add another account of it, run beside the
default one: `TELEGRAM_TOKEN__ALERTS` adds the Telegram bot `alerts`. The label is upper-case
letters and digits with single `_`, `__DEFAULT` is refused, and a labelled set missing a variable
refuses the start, naming it. Each account has its own adapter and its own sessions, and a reply
leaves through the account that received the message. A webhook platform serves each labelled
account at `/webhooks/<platform>/<account>`, verified with that account's own secret. A labelled
WhatsApp Web account keeps its pairing in `<state>/whatsapp-session-<account>`. E-mail takes no
labelled account.

In `LOOPCLAW_ROUTES`, `telegram@alerts=ops` binds one account, `telegram@*=x` every account, and
`slack@work:U1=vip` or `discord@bot2#123=team` a sender or a channel of one account. A rule with no
`@<account>` binds the default account only. The most specific rule wins: a channel, then a
sender, then an account, then every account, then `main`. Chats that outlive a turn name their
account the same way (`LOOPCLAW_SESSION_CHATS`, trigger and MCP event `REPLY_TO`, broadcast group
members): `telegram@alerts:<chat id>`. Heartbeat messages, team reports and research results still
go through the default account.

### Tool profiles

The tools an owner's direct chat holds come from a profile: `minimal`, `messaging`, `coding` or
`full`. `LOOPCLAW_TOOL_PROFILE` sets the instance's, `LOOPCLAW_AGENT_TOOL_PROFILES=work=messaging`
one agent's, and `LOOPCLAW_SENDER_TOOL_PROFILES=telegram:12345=coding` one owner's, in that order of
precedence from last to first. With `LOOPCLAW_HOST_TOOLS=on` and no profile set anywhere, the
instance's is `coding`; with host tools off and no profile, an owner's chat holds no tool.
`LOOPCLAW_TOOL_DENY=shell_exec,web_fetch` then takes tools out of
every profile, and a claw manifest's `tools` list narrows its own chats further; neither can add a
tool. A tool name LoopClaw does not build, or a sender profile for someone who is not an owner,
refuses the start. Other senders' chats hold no tools, whatever the profile.

Two guards stop a chat agent that loops. The SDK blocks the fourth identical call to a tool. LoopClaw
adds one that blocks a tool after two failed calls with different arguments, and every tool once
five calls in a row bring back only results the turn already had; the blocked call tells the model
why, and the turn still answers. Calls made in one parallel step count the same as calls made one
step at a time.

### Platforms

Every platform is optional. A platform runs when all of its variables are set and non-blank;
otherwise startup skips it and prints `<platform>: not configured (missing ...)` with the names.

| Platform                           | Variables                                                                                                                                                                                                                                                                                                                                              | Transport                                                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Telegram                           | `TELEGRAM_TOKEN`                                                                                                                                                                                                                                                                                                                                       | long polling                                                                                     |
| Discord                            | `DISCORD_TOKEN`                                                                                                                                                                                                                                                                                                                                        | gateway; the bot needs the Message Content intent                                                |
| Slack                              | `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`                                                                                                                                                                                                                                                                                                                   | Socket Mode; the app token needs `connections:write`                                             |
| Matrix                             | `MATRIX_HOMESERVER_URL`, `MATRIX_ACCESS_TOKEN`, `MATRIX_USER_ID`                                                                                                                                                                                                                                                                                       | client-server API                                                                                |
| Mattermost                         | `MATTERMOST_BASE_URL`, `MATTERMOST_ACCESS_TOKEN`                                                                                                                                                                                                                                                                                                       | REST and WebSocket, bot account                                                                  |
| E-mail                             | `EMAIL_ADDRESS`, `EMAIL_PASSWORD`, `EMAIL_IMAP_HOST`, `EMAIL_SMTP_HOST`                                                                                                                                                                                                                                                                                | IMAP in, SMTP out; optional `EMAIL_IMAP_PORT` and `EMAIL_SMTP_PORT`                              |
| LINE                               | `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`                                                                                                                                                                                                                                                                                                     | webhook `/webhooks/line`; replies use the push API                                               |
| WhatsApp Cloud                     | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`                                                                                                                                                                                                                                                    | webhook `/webhooks/whatsapp`                                                                     |
| WhatsApp Web (Baileys, unofficial) | `LOOPCLAW_WHATSAPP_BACKEND=baileys`, optional `LOOPCLAW_WHATSAPP_SESSION_DIR` (default: `whatsapp-session` under `LOOPCLAW_STATE_DIR`); install the `baileys` package. Run `loopclaw whatsapp login` and scan the QR (Linked devices); `loopclaw start` prints the QR too while unlinked. Use a number made for this: Meta's terms do not sanction it. | none (a socket, no public URL)                                                                   |
| Microsoft Teams                    | `TEAMS_CLIENT_ID`, `TEAMS_CLIENT_SECRET`, `TEAMS_TENANT_ID`                                                                                                                                                                                                                                                                                            | Bot Framework webhook; needs a work tenant                                                       |
| Google Chat                        | `GOOGLE_CHAT_SERVICE_ACCOUNT_FILE` (path of the service account's JSON key), `GOOGLE_CHAT_AUDIENCE` (the exact HTTP endpoint URL set in the Chat app)                                                                                                                                                                                                  | webhook `/webhooks/google_chat`; spaces and DMs                                                  |
| Signal                             | `SIGNAL_ACCOUNT` (the linked number, E.164); optional `SIGNAL_CLI_PATH` (default: `signal-cli` on `PATH`). Owners are written `signal:+<number>`                                                                                                                                                                                                       | none (a `signal-cli jsonRpc` child)                                                              |
| iMessage                           | `IMESSAGE_ENABLED=1`; optional `IMESSAGE_CLI_PATH` (default: `imsg` on `PATH`, or a script running `imsg rpc` over ssh), `IMESSAGE_DB_PATH`. macOS only with Messages signed in; refused on other systems. Owners are written `imessage:<handle>`                                                                                                      | none (an `imsg rpc` child)                                                                       |
| Raft                               | `RAFT_ENABLED=1`; optional `RAFT_CLI_PATH` (default: `raft` on `PATH`) and `RAFT_PROFILE`. Sign the CLI in as an external agent first (`raft agent login`); it holds its own login                                                                                                                                                                                                                                               | none (a `raft agent bridge` child that posts wake hints to a loopback endpoint; replies go out through `raft message send`)                                                                |
| WeChat Official Account            | `WECHAT_APP_ID`, `WECHAT_APP_SECRET`, `WECHAT_TOKEN`                                                                                                                                                                                                                                                                                                   | webhook `/webhooks/wechat`                                                                       |
| WeCom                              | `WECOM_CORP_ID`, `WECOM_CORP_SECRET`, `WECOM_AGENT_ID`, `WECOM_TOKEN`, `WECOM_ENCODING_AES_KEY`                                                                                                                                                                                                                                                        | webhook `/webhooks/wecom`                                                                        |
| Yuanbao                            | `YUANBAO_APP_ID`, `YUANBAO_APP_SECRET`, `YUANBAO_CALLBACK_SECRET`                                                                                                                                                                                                                                                                                      | webhook `/webhooks/yuanbao`                                                                      |
| QQ Bot                             | `QQ_APP_ID`, `QQ_APP_SECRET`                                                                                                                                                                                                                                                                                                                           | webhook `/webhooks/qq`                                                                           |
| Zalo Official Account              | `ZALO_APP_ID`, `ZALO_OA_SECRET_KEY`, `ZALO_ACCESS_TOKEN` (expires; supply a fresh one)                                                                                                                                                                                                                                                                 | webhook `/webhooks/zalo`                                                                         |
| X (Twitter)                        | `X_USER_ID`, `X_USERNAME`, `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REFRESH_TOKEN`, `X_ALLOW_FROM` (comma list of handles or user ids); optional `X_BEARER_TOKEN`, `X_GUEST_DAILY_LIMIT`. Public replies only; no DMs, likes or media                                                                                                                      | none (polls the X API; the rotated refresh token is kept in `x-refresh-token` under `STATE_DIR`) |
| SMS (Twilio)                       | `SMS_TWILIO_ACCOUNT_SID`, `SMS_TWILIO_AUTH_TOKEN`, `SMS_TWILIO_FROM_NUMBER`, `SMS_PUBLIC_URL`                                                                                                                                                                                                                                                          | webhook `/webhooks/sms`                                                                          |
| IRC                                | `IRC_HOST`, `IRC_NICK`, `IRC_CHANNELS`; optional `IRC_PORT`, `IRC_TLS`, `IRC_PASSWORD`, `IRC_SASL_ACCOUNT`, `IRC_SASL_PASSWORD`. A nick is not an authenticated sender, so an IRC sender is never an owner                                                                                                                                             |
| Nextcloud Talk                     | `NEXTCLOUD_TALK_BASE_URL`, `NEXTCLOUD_TALK_SECRET` (40 to 128 characters); optional `NEXTCLOUD_TALK_PORT`, `NEXTCLOUD_TALK_PATH`. The adapter serves its own listener. A sender is never an owner                                                                                                                                                      |
| Nostr                              | `NOSTR_SECRET_KEY`, `NOSTR_RELAYS`; optional `NOSTR_IGNORE_BEFORE`. A sender is never an owner                                                                                                                                                                                                                                                         |
| Feishu / Lark                      | `FEISHU_LARK_APP_ID`, `FEISHU_LARK_APP_SECRET`; optional `FEISHU_LARK_DOMAIN`                                                                                                                                                                                                                                                                          |
| Synology Chat                      | `SYNOLOGY_CHAT_BOT_TOKEN`, `SYNOLOGY_CHAT_INCOMING_URL`; optional `SYNOLOGY_CHAT_PORT`, `SYNOLOGY_CHAT_PATH`                                                                                                                                                                                                                                           |
| Twitch                             | `TWITCH_ACCESS_TOKEN`, `TWITCH_BOT_USER_ID`, `TWITCH_BROADCASTER_USER_IDS`; optional `TWITCH_EVENT_SUB_URL`                                                                                                                                                                                                                                            |
| Zalo Personal                      | `ZALO_PERSONAL_CREDENTIALS` (the credentials JSON of a logged-in session)                                                                                                                                                                                                                                                                              |
| ClickClack                         | `CLICKCLACK_BASE_URL`, `CLICKCLACK_TOKEN`, `CLICKCLACK_WORKSPACE_ID`, `CLICKCLACK_BOT_USER_ID`                                                                                                                                                                                                                                                         |
| Buzz                               | `BUZZ_BASE_URL`, `BUZZ_TOKEN`, `BUZZ_WORKSPACE_ID`, `BUZZ_BOT_USER_ID`                                                                                                                                                                                                                                                                                 |

Names in the table omit the `LOOPCLAW_` prefix. The last nine rows have unit coverage only: none has been run against its platform.

### Typing and reactions

While a turn runs, a platform whose adapter can show a typing indicator shows it. A reaction to
the inbound message is off until an emoji is set.

| Variable                           | Meaning                                                                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_TYPING`                  | `on` (default) or `off`, for every platform.                                                              |
| `LOOPCLAW_TYPING_<PLATFORM>`       | `on` or `off` for one platform. It wins over `LOOPCLAW_TYPING`.                                           |
| `LOOPCLAW_ACK_REACTION`            | The emoji that reacts to a message when its turn starts, for every platform. Unset or `off`: no reaction. |
| `LOOPCLAW_ACK_REACTION_<PLATFORM>` | The emoji for one platform, or `off`. It wins over `LOOPCLAW_ACK_REACTION`.                               |

`<PLATFORM>` is the platform name in capitals with `_` for any other character:
`LOOPCLAW_TYPING_TELEGRAM`, `LOOPCLAW_ACK_REACTION_NEXTCLOUD_TALK`. The start refuses a typing
value other than `on` or `off` and names the variable.

### Webhooks need a public URL

LINE, WhatsApp, Teams, Google Chat and SMS deliver messages by calling an HTTPS URL, so `LOOPCLAW_PORT` has to
be reachable from the internet. The listener binds `127.0.0.1` by default, so a tunnel is the
simplest way, for example a Cloudflare named tunnel pointing a stable hostname at
`http://localhost:$LOOPCLAW_PORT`. Binding a public address instead takes `LOOPCLAW_HOST` and
`LOOPCLAW_PUBLIC_BIND=yes` (see below), and exposes `/health` and `/control` on it too. Register
`https://<host>/webhooks/<platform>` in each platform's console. For SMS, `LOOPCLAW_SMS_PUBLIC_URL`
must be that exact URL, because Twilio signs the URL it called.

### Platform limits seen with test accounts

- A Twilio trial account sends only Twilio's predefined templates (error 572006 for free text), and
  only to verified numbers.
- WhatsApp Cloud test numbers can be refused per country: Meta answers with error 130497 ("Business
  account is restricted from messaging users in this country") even for replies inside an open
  conversation. Incoming messages still arrive.
- Matrix and Mattermost can run locally in Docker (Synapse and the Mattermost preview image), so
  they need no external account.
- `LOOPCLAW_MATRIX_ENCRYPTION=on` lets the Matrix bot talk in end-to-end encrypted rooms, which is
  how Matrix opens a direct message by default. The bot's device keys and sessions are kept in
  `matrix-crypto` under `LOOPCLAW_STATE_DIR` (`matrix-crypto-<account>` for a labelled account), so
  keep that directory across restarts; Matrix is skipped when no state directory is set.
  `LOOPCLAW_MATRIX_ENCRYPTION_PASSWORD` encrypts that store and is masked like a token. It needs
  the optional dependency `indexeddbshim`, installed with LoopClaw; when
  that install failed, the Matrix adapter says so at start.

### Triggers

A trigger lets another system start a run with a signed HTTP POST, the way a CI job or a monitor
calls a webhook. `LOOPCLAW_TRIGGERS` names the triggers, comma-separated; each name is a lower-case
letter followed by up to 31 of `a-z`, `0-9` or `-`. Every trigger then has its own variables, with
the name upper-cased and `-` written as `_`:

| Variable                               | Meaning                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| `LOOPCLAW_TRIGGER_<NAME>_SECRET`       | The signing secret, at least 16 characters.                                                |
| `LOOPCLAW_TRIGGER_<NAME>_REPLY_TO`     | `<platform>:<channel id>`, for example `telegram:123456`; the platform must be configured. |
| `LOOPCLAW_TRIGGER_<NAME>_INSTRUCTIONS` | Optional text put before the delivered body.                                               |
| `LOOPCLAW_TRIGGER_<NAME>_TEMPLATE`     | Optional. The run is given this text in place of the raw body; see below.                  |

A bad trigger refuses the start and names the variable, never its value. A trigger is called with
`POST /hooks/<name>`, signed the way GitHub signs a webhook: an `x-hub-signature-256` header holding
`sha256=` and the hex HMAC-SHA256 of the raw body, keyed by the secret. A GitHub webhook pointed at
`https://<host>/hooks/<name>` with the same secret works as it is.

With a `TEMPLATE`, the run reads the fields you name and nothing else of the payload, which keeps a
40 KB webhook body out of the prompt. Each `{{path.to.field}}` is filled from the JSON body: `.`
steps into an object key or an array index, an object or array is written as JSON, and a missing
field as nothing.

```sh
LOOPCLAW_TRIGGER_CI_TEMPLATE='Build of {{repository.full_name}} on {{ref}}: {{workflow_run.conclusion}}'
```

A template with no placeholder, or with one that is not a dotted path, refuses the start. The
rendered text is still the sender's data and reaches the model framed as untrusted.

| Answer              | When                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `202`               | Accepted: one run starts on a fresh agent with no tool, and its answer is sent once to `REPLY_TO`.                             |
| `401`               | The signature is missing or wrong. Nothing runs and nothing about the body is written.                                         |
| `400`               | `x-loopclaw-delivery` is longer than 256 characters, or the trigger has a template and the body is not a JSON object or array. |
| `200`               | A delivery whose `x-loopclaw-delivery` id was already accepted: nothing runs again.                                            |
| `503`               | The reply platform has not started yet. The id is not kept, so a retry runs.                                                   |
| `404`, `405`, `413` | An unknown trigger name, a method other than POST, a body over 1 MiB.                                                          |

Each trigger remembers its last 1000 delivery ids in memory, so a retry after a restart runs again,
and a run in flight when the process stops sends no reply. A failed run writes
`trigger <name>: run failed (<code>)`, and a reply the platform refused writes
`trigger <name>: the reply was not delivered (<code>)`. Trigger secrets are hidden from the output.

### E-mail trigger

`LOOPCLAW_EMAIL_TRIGGER_REPLY_TO=<platform>:<channel id>` turns every inbound e-mail into one run on a
fresh agent whose only tool reads skills: no shell, no memory and no way to send anything. It is
given the sender's address and display name, the subject and the body, all framed as untrusted
data, and its summary goes to that channel. The e-mail channel must be configured and the reply
must go to another platform, so a summary is never mailed back to whoever wrote.
`LOOPCLAW_EMAIL_TRIGGER_INSTRUCTIONS` adds text before the mail.

With a state directory set, the position read in each mailbox is kept there, so a mail that
arrived while LoopClaw was stopped is summarized once after the restart and none is summarized
twice. A lost IMAP connection is reopened with delays from 1 to 60 seconds once a
`loopzero-gateway-email` later than 0.1.0 is installed; 0.1.0 stops receiving until a restart.

### MCP server events

An MCP server that implements the events profile (`events/subscribe`, Streamable HTTP) can start a
run. Set `LOOPCLAW_MCP_EVENTS_REPLY_TO=<platform>:<channel id>` and LoopClaw subscribes to the HTTP
servers named in `LOOPCLAW_EXTERNAL_TOOLS` (`LOOPCLAW_MCP_EVENTS_SERVERS` narrows them, comma-separated).
The servers have to offer the MCP Events extension (SEP-3415, the same profile ChatGPT uses) with
webhook delivery. LoopClaw subscribes to each event a server lists, or to the names in
`LOOPCLAW_MCP_EVENTS_TYPES` (comma-separated), and sends `LOOPCLAW_MCP_EVENTS_ARGUMENTS` (a JSON
object, for example `{"ticket_id":"T-1"}`) as the arguments of every subscription. Events arrive
signed with Standard Webhooks at a receiver the SDK binds on `LOOPCLAW_MCP_EVENTS_HOST` (default
`127.0.0.1`) and `LOOPCLAW_MCP_EVENTS_PORT` (default any port); a wrong or stale signature answers 401
and runs nothing. A server that follows the extension only calls a public HTTPS address, so for any
server but a local one, set `LOOPCLAW_MCP_EVENTS_CALLBACK_ORIGIN` to the public HTTPS origin that
reaches the receiver.

An accepted event posts `event received from <server>` to `REPLY_TO`, then runs once on a fresh
agent with no tool, the event given as untrusted data, and posts the outcome.
`LOOPCLAW_MCP_EVENTS_INSTRUCTIONS` is put before the event. A server that refuses the subscription is
written (`mcp events: <name>: subscription failed`) and skipped. Subscriptions are renewed before they
expire, and a failed renewal is written (`mcp events: <name>: renewal failed`) and retried.

### Approved hooks

Every LoopClaw agent refuses to spawn a hook command unless the owner approved it. The SDK reads
hook commands from the working directory's `.loopzero/hooks.json` and `.loopzero/settings.json`, and
LoopClaw's agents load the project setting source only when `LOOPCLAW_APPROVED_HOOKS` lists at least
one fingerprint, so with none set no project hook runs; with some set, a hook runs only if its own
fingerprint is listed. `LOOPCLAW_APPROVED_HOOKS` lists the
approved commands by fingerprint, comma-separated: the hex sha256 of the hook's event as the file
spells it, its command and its timeout in milliseconds (30000 unless the file sets `timeout`, which it gives in seconds: `5` is 5000), one
per line. For a `Stop` hook running `touch x`:

```bash
node -e "console.log(require('node:crypto').createHash('sha256').update(process.argv[1]).digest('hex'))" "$(printf 'Stop\ntouch x\n30000')"
```

`loopclaw hooks list` prints one line per hook in the workspace's `.loopzero/settings.json`: its event, its
fingerprint and `approved` or `not approved`. The fingerprints it prints are the ones to list.

An item that is not 64 hex characters refuses the start. Approved fingerprints are hidden from the
output.

### Goals

Sending `/goal <what you want done>` runs the chat agent's goal loop: it works turn after turn until
a judge on the chat's own model says the goal is done or blocked, or the turns spend
`LOOPCLAW_GOAL_TOKEN_BUDGET` tokens (a positive whole number, default 20000). LoopClaw answers once,
with the final status (`completed`, `budget_limited`, `failed`, `paused` or `blocked`), a colon and
the last answer. A bare `/goal` answers a usage line and runs nothing. In a broadcast group the goal
runs in the sender's own session and its answer is not sent to the other members.

### Compaction

Sending `/compact` summarizes the conversation so far with the SDK's `Agent.compact` and answers
one line, `⚙️ Compacted (<before> → <after> tokens)`; the next turn recalls the summary. Any text
after `/compact` is accepted but the SDK's summarizer takes no instructions. `LOOPCLAW_COMPACT_AT`
(a positive whole number of tokens, unset: off) compacts a chat session on its own after a turn
whose input reached that many tokens. A session without a saved transcript answers that it could
not compact.

### Advisor

Experimental, off by default. With `LOOPCLAW_ADVISOR=on`, each chat turn is reviewed on the
session's model against a fork of the recent conversation; a second fork verifies any draft
correction, and only approved advice (at most 120 words) steers the running turn through the SDK's
`steer` queue mode. The log gets `advisor: steered session <id>: <advice>` or
`advisor: no correction for session <id>`. A review that fails is logged and never fails the turn.

The same switch reviews the tool loop of the `/control` agent and its workers: when one tool call
fails twice with the same arguments, or every 15 tool calls, the session's model checks the run
against the request, at most twice per run, and a correction is added to the next tool result. Each
review is logged with its tokens and cost.

### LAN discovery

A LoopClaw bound to a LAN address (`LOOPCLAW_HOST` with `LOOPCLAW_PUBLIC_BIND=yes`) announces itself
over mDNS as one DNS-SD service of type `_loopclaw._tcp`, named `LoopClaw on <host> port <port>`. Its
SRV record carries the port the listener holds, and its TXT record holds only `path=/control`. A
LoopClaw bound to a loopback address announces nothing, and a stopped one withdraws its service
before the listener closes.

| Variable        | Meaning                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_MDNS` | `off` turns discovery off; unset, empty or `on` leaves it on. Any other value stops the start and names the variable. |

Browse for it from another machine on the same network:

```bash
avahi-browse -rt _loopclaw._tcp   # Linux
dns-sd -B _loopclaw._tcp          # macOS
```

Finding an instance does not give access to it: `/control` still needs the owner's token
(`LOOPCLAW_CONTROL_TOKEN`). The A records list the host's addresses, which can include an interface
the listener is not bound to; connect to the address the instance was started on. A discovery
failure (for example, a host that cannot send multicast) writes one `LoopClawDiscoveryError` line,
and LoopClaw keeps serving on its address.

## Start LoopClaw

```bash
pnpm --filter loopclaw run build
mkdir -p ~/loopclaw-workspace
LOOPCLAW_MODEL=openrouter/google/gemini-2.5-flash-lite LOOPCLAW_PORT=8787 \
  LOOPCLAW_WORKSPACE=~/loopclaw-workspace \
  LOOPCLAW_CONTROL_TOKEN="$(openssl rand -hex 24)" pnpm --filter loopclaw start
```

It prints `loopclaw: control plane listening on 127.0.0.1:8787`, read from the bound socket, starts
one gateway runner per configured platform, and stops cleanly on Ctrl-C: the runners first, then
the listener. `GET /health` answers `{"status":"ok"}`.

| Variable                                   | Meaning                                                                                                                                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `LOOPCLAW_MODEL`                           | Required. The model each turn runs.                                                                                                                                                              |
| `LOOPZERO_API_KEY` or `OPENROUTER_API_KEY` | Required. The model key, passed to the SDK; `LOOPZERO_API_KEY` wins when both are set.                                                                                                           |
| `LOOPCLAW_PORT`                            | Required. Digits only, 0 to 65535; 0 picks a free port. A port in use is refused by name.                                                                                                        |
| `LOOPCLAW_WORKSPACE`                       | Required. An absolute, existing directory; chat sessions are kept under its `.loopclaw/`.                                                                                                        |
| `LOOPCLAW_HOST`                            | Optional. The address to bind; default `127.0.0.1`. `localhost`, `::1` and `127.x.y.z` are loopback. The generic `HOST` is ignored.                                                              |
| `LOOPCLAW_PUBLIC_BIND`                     | Must be exactly `yes` to bind a non-loopback `LOOPCLAW_HOST`. The bearer token is then the whole gate.                                                                                           |
| `LOOPCLAW_CONTROL_TOKEN`                   | Optional, 32 characters or more. Without it the `/control` socket is off and every upgrade answers 404.                                                                                          |
| `LOOPCLAW_WEBCHAT_TOKEN`                   | Optional, 32 characters or more. Without it `/webchat` is off and every `/webchat` path answers 404.                                                                                             |
| `LOOPCLAW_A2A_TOKEN`                       | Optional, 32 characters or more. Without it `/a2a` and `/.well-known/agent-card.json` are off and answer 404.                                                                                    |
| `LOOPCLAW_A2A_PEERS`                       | Optional. Comma-separated `<name>=<base url>` peers the `/control` agent can send a task to; a name is lower case, `^[a-z][a-z0-9_]{0,31}$`. A URL is `https:`, or `http:` only on the loopback. |
| `LOOPCLAW_A2A_PEER_TOKEN_<NAME>`           | Required for each peer in `LOOPCLAW_A2A_PEERS`, 32 characters or more: the peer's own `LOOPCLAW_A2A_TOKEN`. `<NAME>` is the peer's name in upper case.                                           |

### The `/control` socket

Turns read the SDK agent through the typed port in `src/agent-port.ts` (`TurnAgent`, `TurnRun`, `TurnTimelineEvent`, with `InteractionUpdate` from `loopzero-sdk`) and the bridge's `SdkMessage`, `SdkTimelineEvent` and `AgentStreamEvent`; the typed helpers `toSdkMessage`, `toSdkTimelineEvent` and `isAgentStreamEvent` replace every cast.

Connect to `ws://127.0.0.1:<port>/control` with `Authorization: Bearer <LOOPCLAW_CONTROL_TOKEN>`;
any other path answers 404 and a missing or wrong token 401, before any agent is built. Send
`{"type":"chat","message":"..."}` as a text frame. Each event of the turn arrives as
`{"type":"event","event":{...}}`, and the turn ends with exactly one `{"type":"done"}` or
`{"type":"error","code":"turn_failed"}`. A finished turn's `done` carries what it used:
`"usage":{"inputTokens":n,"outputTokens":n}`, the `"model"`, and `"costUsd"` when the SDK priced the
run or `"costUnpriced":true` when it did not (never 0 for an unknown price). A chat frame during a turn gets
`{"type":"error","code":"busy"}`, anything else `{"type":"error","code":"bad_frame"}`; neither ends
the running turn. Frames are capped at 65536 bytes.

Each turn's agent is built without the SDK's `shell` tool and with memory off, so a chat frame runs
no command on the host and leaves no transcript on disk. A `/control` turn is one agent of its own,
never a chat session's. The SDK still adds one entry per turn to
`.loopzero/agents/registry.json` under the process's working directory; no option turns that off.

### The `/control` agent's tools

The `/control` turn's agent gets tools built only from `loopzero-agents/tools`, bound to the tool
root `files/` under the process's working directory, or a profiled instance's workspace (created at start with mode 0700; a symlinked
or non-directory `files` is refused). Chat replies get no tool: anyone who can message the bot
writes their prompt.

| Tool                                                           | When                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_file`, `list_dir`, `view_image`, `web_fetch`, `todolist` | always                                                                                                                                                                                                                                                                |
| `web_search`                                                   | with `LOOPCLAW_SEARCH=searxng:<url>` (keyless, your SearXNG with `format=json` enabled) or `LOOPCLAW_SEARCH=tavily` (with `TAVILY_API_KEY`), which win over the rest; else with `BRAVE_API_KEY`, or with both `LOOPZERO_SEARCH_API_URL` and `LOOPZERO_SEARCH_API_KEY` |
| `git_diff`                                                     | when `files/` is itself a git repository and the sandbox is enforced                                                                                                                                                                                                  |
| `shell_exec`                                                   | with `LOOPCLAW_HOST_TOOLS=on`                                                                                                                                                                                                                                         |
| `write_file`, `edit_file`, `apply_patch`                       | with `LOOPCLAW_HOST_TOOLS=on`, unless `LOOPCLAW_SANDBOX=read-only`                                                                                                                                                                                                    |

The agent also has `llm_task`: one model call with no tools that answers only with a JSON object,
for a classification, an extraction or a score in the middle of longer work. It takes a `prompt`,
an optional `input` (any JSON, passed as data) and an optional JSON Schema whose root is an object;
an answer that does not fit the schema comes back as an error the agent can read. The call uses
`LOOPCLAW_MODEL` with shell withheld and memory off.

`LOOPCLAW_HOST_TOOLS` is `on`, `off` or unset; any other value is refused. With it on, under the default
`LOOPCLAW_SANDBOX=workspace-write` (the modes are below), the shell runs in a bubblewrap sandbox
that can write only `files/` and `/tmp`, and the start refuses when bubblewrap
is not available, when the working directory lies under `/tmp`, or when `LOOPCLAW_STATE_DIR` lies
under `files/` or `/tmp` (symlinks followed), where the shell could rewrite `pairing.json` and pair
any sender. **The sandboxed shell can still
read every file the process user can read**; the start prints a line saying so. A tool path that
resolves into `.loopzero` or `.loopclaw` beside `files/` is refused before the tool runs, and so is
a `git_diff` with no path. The SDK's own unsandboxed `shell` is never offered. Search keys are
masked in the output like every other credential. A start line says when web search is off, and
when `git_diff` is off because the sandbox is not enforced.

`LOOPCLAW_SANDBOX` chooses the shell's sandbox when host tools are on (B-392). Any other value
stops the start before any runner, with host tools off too.

`LOOPCLAW_SANDBOX_BACKEND=podman` runs `shell_exec` in a rootless Podman container with the confinement of the docker backend, and refuses the start when Podman is missing or runs as root. `LOOPCLAW_SANDBOX_BACKEND=ssh` runs `shell_exec`, `read_file`, `write_file`, `edit_file`, `apply_patch`, `list_dir`, `git_diff`, `view_image`, `read_pdf` and `extract_document` in `LOOPCLAW_SANDBOX_SSH_REMOTE_DIR` on the host set by `LOOPCLAW_SANDBOX_SSH_HOST`, `_USER` and `_KEY` (optional `_PORT` and `_KNOWN_HOSTS`), with `LOOPCLAW_SANDBOX=workspace-write` only and host key checking always on.

`LOOPCLAW_SANDBOX_BACKEND=openshell` runs `shell_exec` in an NVIDIA OpenShell sandbox, created on first use and reused after a restart. It is named `loopclaw-<session>-<hash>` unless `LOOPCLAW_SANDBOX_OPENSHELL_NAME` names one, and the shell starts in `LOOPCLAW_SANDBOX_OPENSHELL_REMOTE_DIR` (default `/sandbox`). The optional `_BIN`, `_GATEWAY`, `_GATEWAY_ENDPOINT`, `_WORKSPACE`, `_FROM`, `_POLICY` and `_PROVIDERS` (comma separated) settings go to `openshell sandbox create`, which never attaches providers on its own. The start is refused when the CLI or its gateway does not answer.

`LOOPCLAW_SANDBOX_OPENSHELL_MODE` picks how the OpenShell sandbox holds the workspace, with OpenClaw's two names. `mirror`, the default, keeps the tool root as the source of truth: before each command loopclaw copies it into the remote directory, and after the command it copies the sandbox's changes back, path by path, against what it uploaded. `read_file`, `write_file`, `edit_file`, `list_dir` and `apply_patch` act on the tool root as with the local backends. A file the host and the command both changed keeps the host version, and `shell_exec` returns the command's output with the path and where the sandbox version was saved appended to its `stderr`. A session moved into a `LOOPCLAW_PROJECTS` directory gets a mirrored sandbox of its own for that directory, named after it, unless `LOOPCLAW_SANDBOX_OPENSHELL_NAME` fixes one name for all, which refuses the projects. `.git` at every depth and `hooks` and `git-hooks` at the root never cross, links are never created, and each direction is capped at 256 MiB. `remote` seeds the sandbox once and works on the remote copy, as described below. Any other value stops the start.

`LOOPCLAW_SANDBOX_BACKEND=crabbox` runs `shell_exec` on a Crabbox lease that the workspace claims. The lease id comes from the workspace and the session, so a restart finds the same machine; `LOOPCLAW_SANDBOX_CRABBOX_LEASE_ID` overrides it. `_PROVIDER`, `_CLASS`, `_TTL`, `_IDLE_TIMEOUT`, `_BIN` and `_REMOTE_DIR` (default `/workspace/loopzero`) are optional, and the provider's credentials stay in Crabbox's own configuration. The start is refused unless the provider can run a command on a claimed lease, which in Crabbox 0.84.0 means direct Daytona.

Crabbox, and OpenShell with `LOOPCLAW_SANDBOX_OPENSHELL_MODE=remote`, run the shell on another machine and point `read_file`, `write_file`, `edit_file`, `apply_patch`, `list_dir`, `view_image`, `read_pdf` and `extract_document` at the same remote directory, as the `ssh` backend does. On first use that directory is seeded from the tool root (`.git` left out) while it is still empty; after that the remote copy is the workspace, nothing is copied back, and a later edit in the tool root does not reach it. Both backends, in either OpenShell mode, take `LOOPCLAW_SANDBOX=workspace-write` only and turn `git_diff` off; Crabbox and OpenShell in `remote` mode also refuse `LOOPCLAW_PROJECTS`.

`LOOPCLAW_SANDBOX_BACKEND=mxc` runs `shell_exec` in a Windows MXC ProcessContainer through the executor at `LOOPCLAW_SANDBOX_MXC_EXECUTOR` (`wxc-exec.exe` from `@microsoft/mxc-sdk`). The tool root is writable under `workspace-write` and read-only under `read-only`; `danger-full-access` is refused. `LOOPCLAW_SANDBOX_MXC_NETWORK` is `none` (the default) or `default`, and `_READONLY_PATHS` and `_READWRITE_PATHS` add `;` separated grants. The start is refused on a host where the executor does not answer its probe, which includes every host other than Windows.

`LOOPCLAW_CLOUD_SSH_HOST`, `_USER` and `_KEY` (optional `_PORT`, `_KNOWN_HOSTS` and `_REMOTE_DIR`) put the `/control` agent's delegated `cloud` tasks on that host: each task gets a throwaway clone there, the repository's environment recipe runs on the host, the worker's tools run in the clone, its commit comes back to a local `task/cloud-*` branch, and the clone is removed. The same four tools are off on that host.

With `LOOPCLAW_SANDBOX_BACKEND=docker` or `podman`, `loopclaw sandbox list` prints one line per sandbox container
loopclaw made (name, status, image, session) and a total; containers it did not make are not listed.
`loopclaw sandbox recreate (--all | --session <id>) [--force]` removes the matching containers so the
next command of that session starts a fresh one; without `--force` it asks before removing a running
container (and refuses when there is no terminal). loopclaw keeps the last container of each session
(labelled `loopclaw.sandbox=1`) so it can be listed. With the bwrap backend both say there is nothing
to manage and exit 0.

| Mode                        | The shell can write                               | The file-writing tools                                                             |
| --------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `read-only`                 | nothing                                           | not registered: they take no sandbox, so only leaving them out keeps the mode true |
| `workspace-write` (default) | `files/` and `/tmp`, which the SDK keeps writable | registered                                                                         |
| `danger-full-access`        | every path the process user can write: no sandbox | registered                                                                         |

Under `read-only` and `workspace-write` the start refuses when the sandbox is not enforced, naming
`LOOPCLAW_SANDBOX`, the reason and the fix (install bubblewrap and allow unprivileged user
namespaces, as the CI job does), and keeps the `/tmp` and `LOOPCLAW_STATE_DIR` refusals above.
`read-only` governs the shell and the file tools; the browser server (`LOOPCLAW_BROWSER=on`) runs
outside the sandbox and writes the screenshots, console logs and PDFs it is asked for, so the start
refuses the two together.
Under `danger-full-access` it starts without bubblewrap, under `/tmp` too, and prints
`sandbox: off (danger-full-access), shell_exec runs unconfined`; `git_diff` stays off. **The shell
can then rewrite `pairing.json` in a `LOOPCLAW_STATE_DIR` outside `files/` (and so pair any sender)
and the SDK's `.loopzero/settings.json`, whose hooks run on the next agent**; the start still refuses
a `LOOPCLAW_STATE_DIR` under `files/`, which the file-writing tools could rewrite in any mode. With
host tools off the shell is not registered and every mode keeps a read-only sandbox.

The live check of the sandbox (`LOOPCLAW_MODEL` set in the environment):

```bash
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/sandbox.live.test.ts
```

The live check of the tools:

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
LOOPCLAW_LIVE=1 LOOPCLAW_HOST_TOOLS=on pnpm --filter loopclaw exec vitest run tests/live/tools.live.test.ts
```

#### Watching the sandboxed browser (noVNC observer)

`LOOPCLAW_BROWSER_OBSERVER=on` runs the agent's browser in a Docker container and lets you watch it,
live, in noVNC. The `browser` tool is on with it (`LOOPCLAW_BROWSER` may stay unset) and drives that
container's Chromium, so what you see is what the agent does. It needs `LOOPCLAW_CONTROL_TOKEN` and
a reachable Docker daemon; no local Chromium build is needed. Run `loopclaw observer` on the
machine where the instance runs; it prints a URL to open in your browser:

```bash
LOOPCLAW_BROWSER_OBSERVER=on LOOPCLAW_CONTROL_TOKEN=... loopclaw    # the instance
loopclaw observer                                                   # prints the URL
```

| Variable                    | Meaning                                                                                                                                                                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_BROWSER_OBSERVER` | `on` (view-only), `control` (the watcher can type and click) or unset/`off`. Any other value, or `on`/`control` without `LOOPCLAW_CONTROL_TOKEN`, stops the start naming the variable. |

- The first `/control` turn or `loopclaw observer`, whichever comes first, starts the container, and builds its image the first time
  (`loopzero-sandbox-browser:<hash>`, on `debian:trixie-slim` pinned by digest; a few minutes on a
  cold Docker cache). Later calls reuse it until the instance stops, which removes the container.
- Each URL opens one connection and is accepted for one minute. Open it again and it is refused;
  run `loopclaw observer` for a new one.
- View-only is enforced by the VNC server in the container, not by the page.
- The container publishes noVNC on `127.0.0.1` only, behind a VNC password that changes with every
  container and travels in the URL's fragment. The URL points at `127.0.0.1`, so it opens on the
  instance's machine; from another machine, forward the port with `ssh -L`. Remote access does
  not proxy it.
- The route is `POST /control/browser-observer` with the control token; it answers
  `{ url, expiresAt, viewOnly }`.
- The agent reaches the container's Chromium over CDP through a relay on `127.0.0.1` that refuses
  any connection without a bearer token, which changes with every container. The token reaches the
  browser server through its environment and a private config file, never a command line.

### Scheduled jobs and the heartbeat

`/control` agents and every owner's direct chat hold three schedule tools, so the owner schedules
in a sentence ("every morning at 9, post a summary of the news to telegram channel -100123", or
"in 2 minutes, send me X here"). In an owner's chat the tools are bound to that chat: a job answers
there, and the list and cancel tools see only that chat's jobs. Other chats never hold them.

| Tool                   | What it does                                                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schedule_job`         | stores a job that repeats on a cron (5 fields or `@hourly`, `@daily`, `@weekly`, `@monthly`, `@yearly`) or runs once, `at` an ISO 8601 instant with its offset or `after` a delay (`2m`); a prompt; on `/control` a configured platform and a channel id; optionally a name and, for a cron, an IANA timezone (UTC by default) |
| `list_scheduled_jobs`  | lists the jobs with their id, name, cron and target                                                                                                                                                                                                                                |
| `cancel_scheduled_job` | removes a job by id                                                                                                                                                                                                                                                                |

A job that runs once is kept as `@at <instant>` and leaves the store after its run; one whose time
passed while LoopClaw was down runs at the next start.

A web-only instance with no chat platform can schedule too: give the job the platform `inbox` and any
label as the channel id. The answer is stored in `<workspace>/.loopclaw/schedule-inbox.json` (mode 0600,
secrets masked, the latest 100 messages kept, kept even when transcripts are off), and a `/control`
agent reads it with `read_schedule_inbox` ("what did my morning job say?"). A failed write is reported
as undelivered. A job scheduled from the owner's WebChat chat answers into this inbox under the chat's
id, and the chat shows the answer within a few seconds (`GET /webchat/scheduled?chat=<id>`, for the
owner's browser session only).

Jobs are kept in `<workspace>/.loopclaw/schedules.json` (mode 0600), so they survive a restart; a
file that does not parse refuses the start, as `sessions.json` does. At most 50 jobs are kept, and
a platform that is not configured, a cron or a timezone the scheduler rejects is refused with
nothing stored. Each run is a read-only worker agent (the read-only tools, no shell and no schedule
tool, so a scheduled run cannot schedule) told that nobody is present. Its prompt carries the last
4000 characters of the previous run's answer. Its answer is sent to the job's channel, unless the
answer is `[SILENT]` alone, which sends nothing; a `[SILENT]` beside other text is removed and the
rest is sent. A run that fails sends one line, `Scheduled job <name> failed: <reason>`. A fire that
starts while the job's previous run is still going is skipped. A send to a platform that is not
connected is printed as `scheduler: job <name>: <platform>: <code>`, and the answer is still kept
for the next run. The start prints `scheduler: <n> jobs, heartbeat <on|off>`.

`LOOPCLAW_HEARTBEAT` adds a heartbeat: `<cron> <platform>:<channelId>`, for example
`LOOPCLAW_HEARTBEAT="*/30 * * * * telegram:-100123"`. On each fire it reads `HEARTBEAT.md` in the
workspace as its prompt, so an edit takes effect on the next fire without a restart. An absent or
blank `HEARTBEAT.md` runs nothing and calls no model. A value with no target, a platform outside the
ten, or a cron the scheduler rejects refuses the start, naming the variable.

The live check (`LOOPCLAW_MODEL` and `OPENROUTER_API_KEY` set; one case waits for a real minute tick):

```bash
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/scheduler.live.test.ts
```

### The `/control` agent's desktop

With `LOOPCLAW_COMPUTER=on`, `/control` agents get one `computer` tool for an X display:
`screenshot` (a description of the screen with pixel coordinates, from a tool-less agent shown the
image; each one costs one extra model call), `mouse_move`, `left_click` and `type` (no control
characters, so nothing presses Return). It runs outside the sandbox and types into any window the
display shows, so it needs `LOOPCLAW_HOST_TOOLS=on`, is refused under `LOOPCLAW_SANDBOX=read-only`,
and chat agents never get it. Only an Xvfb started with `-fbdir` is supported:

```sh
Xvfb :99 -screen 0 1024x768x24 -fbdir /tmp/xvfb -nolisten tcp &
DISPLAY=:99 LOOPCLAW_HOST_TOOLS=on LOOPCLAW_COMPUTER=on LOOPCLAW_COMPUTER_FRAMEBUFFER=/tmp/xvfb/Xvfb_screen0 ...
```

### The `/control` agent's browser

With `LOOPCLAW_BROWSER=on`, `/control` agents also get a headless Chromium through the pinned
`@playwright/mcp` server, spawned over stdio. The instance starts one headless Chromium, with the first `/control` session and again if it dies, on
a persistent profile in `<workspace>/.loopclaw/browser-profile`, listening for DevTools only on
loopback, and every session's server attaches to it, so a site signed in once stays signed in on
later turns and for every agent, and two sessions can use the browser at once (they share cookies
and the browser; each session opens and drives its own tab). The browser stops with the instance. A profile belongs to
one browser process, so two LoopClaw processes cannot share a workspace's browser. Cookies a site
marks as session cookies may not survive an instance restart; persistent cookies do. Its tools reach
the model as `mcp_browser_<tool>` (`mcp_browser_browser_navigate`, `mcp_browser_browser_snapshot`
and the others the server lists), so the agent can read what a page renders with JavaScript, which
`web_fetch` cannot. Chat agents never get it. The browser can open any URL the process can reach,
loopback services included, which is why it is off unless set.

The server runs under the proxy of `loopzero-host/browser`, which leaves `browser_run_code_unsafe` out:
that tool runs model-written JavaScript in the server process, outside every sandbox, so a page
carrying a prompt injection could have asked for host code execution. A call to it is refused
before it reaches the server. The server's working directory, which is also where its tools
write a `filename` and their automatic output, is a fresh directory under the system temp
directory, removed when the server exits after the agent is disposed or the wrapper gets SIGTERM,
SIGINT or SIGHUP. A wrapper killed with SIGKILL (the SDK does so to a server that answers no
request within its 30-second budget) cannot remove it, and a `loopzero-browser-*` directory stays
under the temp directory. The workspace, `.loopzero` and `.loopclaw` are outside it, and the path
veto refuses a `filename` into the state directories as well.
`PLAYWRIGHT_MCP_*` variables do not reach the server. What stays is what a browser does: it
loads any reachable URL, runs that page's JavaScript inside Chromium, and can upload a file from
its own temporary directory to a page.

| Variable                        | Meaning                                                                                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_BROWSER`              | `on` or unset; any other value is refused. With `on` the start refuses, naming the fix, when `@playwright/mcp` does not resolve or no Chromium build is in the browsers directory.                                                                                            |
| `LOOPCLAW_COMPUTER`             | `on` or unset; any other value is refused. With `on` the start refuses, naming what is missing, without `LOOPCLAW_HOST_TOOLS=on`, under `read-only`, without `DISPLAY`, without `xdotool` on `PATH`, or when `LOOPCLAW_COMPUTER_FRAMEBUFFER` is not a readable Xvfb XWD file. |
| `LOOPCLAW_COMPUTER_FRAMEBUFFER` | The XWD file Xvfb keeps under `-fbdir` (`<dir>/Xvfb_screen0`); read by `LOOPCLAW_COMPUTER=on`.                                                                                                                                                                                |
| `PLAYWRIGHT_BROWSERS_PATH`      | Optional. Where Playwright keeps its browsers; default `~/.cache/ms-playwright`. `0` (browsers inside the package) is refused.                                                                                                                                                |

Install the Chromium build the server's own Playwright expects, once per host:

```bash
pnpm --filter loopclaw run browser:install
```

**Chromium also needs system libraries.** On a host without them the start still succeeds (it
checks that the build is installed, not that it can run), and the first browser call returns a
tool error naming the missing library, e.g. `libatk-1.0.so.0: cannot open shared object file`.
With root, `sudo npx playwright install-deps chromium` installs them. Without root, unpack the
distribution's packages into a directory of your own and point the loader at it; on Ubuntu 24.04
the browser needed these:

```bash
mkdir -p ~/.cache/chromium-user-libs/debs && cd ~/.cache/chromium-user-libs/debs
apt-get download libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libxcomposite1 libxdamage1 \
  libxfixes3 libxrandr2 libxrender1 libxi6 libgbm1 libasound2t64 libcups2t64 libcairo2 \
  libpango-1.0-0 libavahi-common3 libavahi-client3 libxcb-render0 libxcb-shm0 libpixman-1-0 \
  libthai0 libdatrie1 libharfbuzz0b libgraphite2-3
for deb in *.deb; do dpkg-deb -x "$deb" x; done
cp -a x/usr/lib/x86_64-linux-gnu/. ~/.cache/chromium-user-libs/
LD_LIBRARY_PATH=~/.cache/chromium-user-libs ldd ~/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | grep 'not found'
```

The last line prints nothing when every library is found. Start LoopClaw, or run the live check,
with `LD_LIBRARY_PATH=~/.cache/chromium-user-libs` set: the server inherits it and Chromium loads
from it. The libraries are host state; the repository carries none of them.

The live check of the browser needs a model that calls the server's tools by their advertised
names: `openrouter/google/gemini-2.5-flash` does, while `gemini-2.5-flash-lite` drops the
`mcp_browser_` prefix and gets `Unknown tool`.

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
LD_LIBRARY_PATH=~/.cache/chromium-user-libs PLAYWRIGHT_BROWSERS_PATH=~/.cache/ms-playwright \
  LOOPCLAW_LIVE=1 LOOPCLAW_MODEL=openrouter/google/gemini-2.5-flash \
  pnpm --filter loopclaw exec vitest run tests/live/browser.live.test.ts
```

### MCP servers and ACP agents

`LOOPCLAW_PROVIDERS` registers OpenAI-compatible providers (Particle, a Neon AI Gateway branch URL, any
Chat Completions endpoint): a JSON array of `{"name","baseUrl","keyEnv"}`, for example
`[{"name":"particle","baseUrl":"https://api.particle.ai/v1","keyEnv":"PARTICLE_API_KEY"}]`. Then
`LOOPCLAW_MODEL=particle/particle-1` runs on the key in `PARTICLE_API_KEY`.

`LOOPCLAW_EXTERNAL_TOOLS` names one JSON file of MCP servers and ACP coding agents for the
`/control` agent; chat replies still get none of them. The start reads and validates the file
before any runner starts, and refuses it naming the file and the key:

```json
{
  "mcpServers": {
    "docs": { "url": "https://docs.example/mcp", "headers": { "Authorization": "Bearer <token>" } },
    "files": { "command": "/usr/local/bin/files-mcp", "args": ["--root", "/srv/files"] }
  },
  "acpAgents": [
    {
      "name": "coder",
      "description": "A coding agent; send it a task.",
      "command": "/usr/local/bin/coder-acp",
      "timeoutMs": 600000
    }
  ]
}
```

- An MCP server with `url` is HTTP (`type` `http` or `sse`), anything else stdio. The SDK names
  its tools `mcp_<server>_<tool>`, so a server name must match `^[a-z](?:[a-z0-9-]{0,62}[a-z0-9])?$`,
  and may not be `browser`, the server `LOOPCLAW_BROWSER=on` adds beside them.
- An HTTP server may carry `auth` with `CLIENT_ID`, `scopes` and a required
  `oauth` block (`authorizationEndpoint`, `tokenEndpoint`, `redirectMode`). `loopzero-sdk` sends
  the OAuth bearer from its token store, refreshing it or running the PKCE flow when none is
  stored (tested end to end against a local MCP server on 5.17.0). An `auth` without `oauth` is
  refused, as the SDK refuses it. `CLIENT_SECRET` is refused too: 5.17.0 sends only `client_id` to the
  token endpoint (code exchange and refresh), so a confidential client cannot get a token. Put any other token in `headers`, and put only credential values
  there and in `env`: every such value of 8 characters or more is masked in the output.
- `envPolicy: "all"` is refused, so a stdio server never inherits the model key; the SDK's default
  drops secret-like variables and `env` adds what the server needs.
- A `command` with a `/` must be absolute; a bare name is looked up on `PATH` (an ACP agent's on
  the absolute `PATH` entries only, below). A stdio `cwd` must be absolute. `timeoutMs` and `requestTimeoutMs` are whole milliseconds up to 2147483647, the
  longest delay a Node timer holds.
- Each ACP agent is one tool named `name`, a `createACPTool` from `loopzero/server/agent` run in
  `files/`, one process per call. Its name may not be a LoopClaw tool's (`run_code`, `delegate_all`, `digest` and the three schedule tools included), a name the SDK reserves
  (`shell`, `memory_search`, `memory_get`), or start with `mcp_`. Every permission it asks for is
  put to the owner through the exec-approval asker and granted, once, only on a yes; a no, no answer
  within 2 minutes or no asker refuses it. That stops only what the agent asks about: it runs as the
  LoopClaw user, outside the tool sandbox, and an agent that writes without asking (its own
  auto-accept mode or project settings) is not stopped by it.
- An ACP agent starts through the framework `env` option with only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`,
  `TMPDIR`, `TZ`, the locale, terminal and XDG directory variables, so the model key and the channel
  and bearer tokens are not in the environment it receives or passes to its own children; an agent
  that logs in through its home directory still finds its login. That is all the `env` option does, and it
  is not a secret boundary: the agent runs as the LoopClaw user, so it can still read LoopClaw's
  environment from `/proc/<LoopClaw pid>/environ` (and anything else that user can read). Only an
  agent you trust with those secrets belongs in `acpAgents`. A `command` may not contain `=`. A
  bare ACP `command` is looked up only on the absolute `PATH` entries (an empty entry, `.` or a
  relative directory would resolve inside `files/`) and started by the path found there, and the
  agent receives only those entries as its `PATH`, or no `PATH` when none is absolute; to use an
  agent from such a directory, put the directory on `PATH` as an absolute entry. Its
  stderr is LoopClaw's and is not masked, and there is no `env` option to give it a variable: both
  are B-681. A `command` that cannot be found or run rejects with an `AcpTransportClosedError`
  naming that command.
- With `LOOPCLAW_HOST_TOOLS=on` the file, every absolute stdio `command` and every stdio `cwd` may
  not lie under `files/` or `/tmp`, where the shell could rewrite what the next start spawns, and
  ACP agents are refused: each runs unsandboxed in `files/`, which the shell can write. A stdio
  server is a host process outside the tool sandbox.

The start prints one line naming them, e.g. `tools: external: 2 MCP servers (docs, files), 1 ACP
agent (coder)`. The live check runs a stdio MCP fixture and a fixture ACP agent on a real model:

```bash
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/external-tools.live.test.ts
```

The live check runs a real turn against the built entry:

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
pnpm --filter loopclaw run build
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/control-plane.live.test.ts
```

### MCP relay (ChatGPT, Claude, Codex)

The MCP relay lets a hosted MCP client (ChatGPT, Claude or Codex) call an instance's tools through a
relay you run. The commands are `loopclaw mcp-relay serve|grant|list|revoke`. There is no hosted
Control UI "connected apps" view; grants are managed on the command line only.

The relay sees tool names and results in clear text. It is a bridge, not the end-to-end encrypted
instance mailbox, so run it on a host you trust and put it behind HTTPS.

1. Run the relay. `LOOPCLAW_MCP_RELAY_TOKEN` is the instance token and must be set; `--host` is
   optional.

   ```bash
   LOOPCLAW_MCP_RELAY_TOKEN=<instance-token> loopclaw mcp-relay serve --port 8787 [--host <host>]
   ```

2. Point the instance at it by setting both variables in its environment. The URL must be `https:`
   (or `http:` on the loopback), and the token must match the relay's.

   ```bash
   LOOPCLAW_MCP_RELAY_URL=https://<relay>
   LOOPCLAW_MCP_RELAY_TOKEN=<instance-token>
   ```

3. Create a grant for each client. The client token is shown once.

   ```bash
   loopclaw mcp-relay grant <name> [--tools a,b]
   loopclaw mcp-relay list
   loopclaw mcp-relay revoke <name|id>
   ```

4. In ChatGPT, Claude or Codex, add a connector with the URL `https://<relay>/mcp` and the client
   token from step 3 as its bearer token.

`loopclaw mcp-relay smoke` checks the whole path on the loopback in one command (a throwaway grant,
the relay, the connector and `list_dir`) and exits 1 if it fails. It does not use a real ChatGPT,
Claude or Codex client; no run against one is recorded.

A grant without `--tools` gets only the read-only tools `list_dir` and `read_file`. A tool that
changes the host needs both an explicit `--tools` naming it and `LOOPCLAW_HOST_TOOLS=on` on the
instance. `revoke` ends a grant at once.

### Terminal UI

```sh
loopclaw tui [--session <id>]
```

Opens the terminal UI on the running instance. The control token and port come from the configuration file (variables already in the environment win); `--session` picks the conversation (default `owner`; 1 to 64 letters, digits, `-` or `_`). It exits 1 with one line when the token, port or session id is invalid or the instance is not reachable. It does not replay earlier turns: the view starts empty.

### WebChat

WebChat is a browser chat with the agent, served on the same port. Build the page once, then start
LoopClaw with `LOOPCLAW_WEBCHAT_TOKEN` set:

```bash
pnpm --filter loopclaw run build
pnpm --filter loopclaw run build:web
pnpm --filter loopclaw start
```

Open `http://127.0.0.1:<port>/webchat` and enter the token. The page keeps it in the tab's
`sessionStorage` and sends it only in the `Authorization: Bearer` header, never in a URL. Each
message runs one agent turn, streamed through `POST /webchat/chat`; a missing or wrong token answers
401 before any agent is built, and a post over 64 KiB answers 413. Each chat id is one conversation: the page's follow-up
messages reach the same session agent as the first, as a channel chat's do (B-378), and two chat
ids never share history. A post with no valid chat id (`id` or `sessionId`) answers 400
`chat_id_invalid`. The page and its two assets carry no secret and are served without the
token. Closing the tab mid-answer cancels the turn. Without `build:web`,
`GET /webchat` answers 503 and names the script. `build:web` writes `dist/web/assets/app.js` and
`app.css`, which the page loads first, and `chunk-<hash>.js` files it fetches when an answer needs
them (Markdown, code highlighting, diagrams). It fails when the first two exceed 3 MiB. The chunks
are served by name from a list read at start, so restart LoopClaw after a new `build:web`. The page's
menu leads to the chat, a channels page and a schedules page, and its top bar names the model; it
reads all three from `GET /webchat/overview` with the WebChat token. With `LOOPCLAW_DATABASE` set to
PostgreSQL the list of jobs is empty there.

The live check runs a real WebChat turn against the built entry, through the page's own transport
configuration:

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
pnpm --filter loopclaw run build && pnpm --filter loopclaw run build:web
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/webchat.live.test.ts
```

The offline DOM checks exercise both the page source and the built bundle, sending from the
composer through the WebChat route with a deterministic agent stream:

```bash
pnpm --filter loopclaw run build:web
LOOPCLAW_BUNDLE=1 pnpm --filter loopclaw exec vitest run tests/webchat
```

### Dictation

The WebChat composer has a dictation button for the owner wherever a key reaches the speech
endpoint, with nothing else to turn on: `OPENROUTER_API_KEY` for the default OpenRouter endpoint,
or the talk settings below (`LOOPCLAW_TALK_BASE_URL`, `LOOPCLAW_TALK_API_KEY`,
`LOOPCLAW_TALK_TRANSCRIPTION_MODEL`). A first click records, a second stops; the server transcribes
the recording and the text goes in at the cursor, to read and fix before sending. Nothing is sent and
nothing is transcribed until the owner records. The browser gives the page the microphone only over
HTTPS or on localhost. A visitor signed in through a trusted proxy cannot dictate, since it would
spend the owner's key. `LOOPCLAW_DICTATION=off` removes the button.

### Talk mode

`LOOPCLAW_TALK=on` adds a microphone button to the WebChat (it needs `LOOPCLAW_WEBCHAT_TOKEN`). The
browser streams the microphone to the server, which ends an utterance after a pause of
`LOOPCLAW_TALK_SILENCE_MS` (700 ms by default), transcribes it, runs the turn on the same chat as
typed messages, and plays the spoken answer. Speaking while an answer is being prepared or played
abandons it. `LOOPCLAW_TALK_WAKE_WORDS="hey loop zero"` makes a sleeping session answer only speech
that starts with one of the phrases; after an answer it stays awake for 30 seconds.

Speech goes through an OpenAI-compatible API, OpenRouter by default (`LOOPCLAW_TALK_BASE_URL`,
`LOOPCLAW_TALK_API_KEY`, else `OPENROUTER_API_KEY`), with `openai/gpt-4o-mini-transcribe` for
transcription and `hexgrad/kokoro-82m` (voice `af_heart`) for speech
(`LOOPCLAW_TALK_TRANSCRIPTION_MODEL`, `LOOPCLAW_TALK_SPEECH_MODEL`, `LOOPCLAW_TALK_VOICE`). A chat
model used as the transcriber may answer a spoken question instead of writing it down, so pick a
speech-to-text model.

With wake words set, the browser listens for the phrase itself (`LOOPCLAW_TALK_WAKE_DETECTION=device`,
the default) and sends no audio until it hears it, plus at most the two seconds before it so
the phrase reaches the server whole. The server still checks the transcript. The keyword spotter runs
in the page from a local build: `npx loopzero-talk-wake build-engine` builds it with Docker and
`loopclaw talk fetch-wake-model` downloads its model, both checked against pinned SHA-256 hashes;
without them the server refuses to start in this mode and names the command. Write the phrase as it
is spoken: the spotter keeps the boundaries between words, so `hey loop zero` matches someone saying
"loop zero" and `hey loopzero` does not. `LOOPCLAW_TALK_WAKE_DETECTION=server` sends every utterance
to the speech API and matches the phrase on the transcript. Only the WebChat captures audio; the
desktop app and phones do not.

### Agent to agent (A2A)

With `LOOPCLAW_A2A_TOKEN` set, LoopClaw answers A2A JSON-RPC `message/send` at `POST /a2a` with
`Authorization: Bearer <LOOPCLAW_A2A_TOKEN>`. A missing or wrong token answers 401 before the body
is read, a body over 65536 bytes 413, and a fifth request while four are running 503 with
`Retry-After: 5`; no agent is built for any of them. Each task runs on a fresh worker that holds only
the read-only tools over the tool root and the web fetch, never `write_file`, the shell, `run_code`,
`delegate` or a peer tool, and is answered within 120000 ms or with JSON-RPC error -32603. The reply
is masked like every other reply. `GET /.well-known/agent-card.json` answers the instance's agent
card, which names `<origin>/a2a` and its bearer scheme. Only `message/send` with text parts is
served: `tasks/*` and streaming are not.

With `LOOPCLAW_A2A_PEERS` set, the `/control` agent holds one `peer_<name>` tool per peer. It sends
the task to the peer's `/a2a` with that peer's token and returns the answer; a peer that does not
answer within 150000 ms, refuses the connection or answers an error fails the tool call naming the
peer. Chat agents and workers never hold a peer tool. Two instances on one host:

```bash
# Instance b serves A2A; its token is what a's peer token must be.
LOOPCLAW_PROFILE=b LOOPCLAW_A2A_TOKEN="$(openssl rand -base64 32)" loopclaw
# Instance a names b as a peer.
LOOPCLAW_PROFILE=a LOOPCLAW_A2A_PEERS="b=http://127.0.0.1:<b's port>" \
  LOOPCLAW_A2A_PEER_TOKEN_B="<b's LOOPCLAW_A2A_TOKEN>" loopclaw
```

A peer's text is the worker's user message, and its answer reaches `/control` as a tool result: a
peer you do not trust can steer what the worker reads from your tool root and what `/control` does
next. Give the token only to instances you run.

### Owner chats in the WebChat

A browser signed in as the owner (`loopclaw open`, a code paired with `/pair`, or an owner's
Telegram Mini App) chats as the owner's direct chat: it holds the tools of the owner's profile, the
owner's memory and the exec gate, as a direct message from an owner on a channel does. A tab that
holds only the WebChat token, or a visitor a trusted proxy lets in, chats with no tool.

A shell command such a chat runs waits for the owner. The chat shows a card with the command and
three answers: Allow once, Always allow (saved as a standing approval, which the Approvals page can
revoke) and Deny. The Approvals page lists the same cards. No answer within two minutes refuses the
command. The page reads `GET /webchat/approvals` and answers on `POST /webchat/approvals/<id>` with
`{"answer": "once" | "always" | "deny"}`; both take the owner's session cookie or
`Authorization: Bearer <LOOPCLAW_CONTROL_TOKEN>`, never the WebChat token.

### The WebChat composer

The composer sends more than text. Its controls travel with the message in a `composer` field of
`POST /webchat/chat`, which LoopClaw checks and takes out of the post before the turn starts:

- Files: Up to five per message, 4 MiB each. An image (PNG, JPEG, GIF, WebP) reaches the model
  as an image; a text file (`text/*`, JSON, YAML, XML, JavaScript, TypeScript, shell) is added to
  the message under its name. Any other type is refused with 400 `composer_invalid`, as is a
  sixth file. A post that carries files may be up to 28 MiB.
- Model: `LOOPCLAW_MODEL`, followed by the `LOOPCLAW_MODEL_FALLBACK` and `LOOPCLAW_FAST_MODEL`
  models of the same provider. A pick is sent on the chat's own agent with the SDK's per-send
  `model`, so it runs on the key of `LOOPCLAW_MODEL`, and the usage line names it. A model outside
  that list is refused.
- Effort: The `/think` levels. A pick is the chat's level from that message on, as `/think`
  would set it.
- Permission mode: Only in a browser signed in as the owner, on an instance whose agent has a
  shell. Sent from any other tab, the field is refused. The modes, for that chat:
  - "Instance default" follows the instance: `LOOPCLAW_ELEVATED=on` runs commands unasked,
    otherwise they are put to the owner. A chat starts here.
  - "Read only" lets the agent read files and the web. `write_file`, `edit_file`, `apply_patch`,
    the shells and the coding workers are refused when called, and no command reaches the owner.
    The installed SDK cannot hide a tool from the model for one message, so the model still sees
    them and gets the refusal back.
  - "Ask before commands" puts each shell command to the owner.
  - "Auto review" puts a command that would go to the owner to a reviewer model instead: a fresh
    agent on the instance model, with no tool and no history, sees the command and the chat's last
    request and answers allow or deny with a reason. A deny reaches the agent with that reason, and
    every decision lands in the approvals history as the reviewer's. A command a saved approval
    covers runs without a review; a reviewer that fails leaves the command to the owner.
  - "Full access" is `/elevated on` for that chat: commands run with no question and outside the
    sandbox.

  A pick holds while the instance runs, until another one.

Beside the controls, the composer shows the tokens the last reply used. For an `openrouter/` model
it also shows the model's context window, read from OpenRouter's public model list and kept for six
hours. When that list cannot be read, LoopClaw writes a line to stderr and the page shows the tokens alone.

### Sign a browser in

`loopclaw open` prints a link to the WebChat and opens it in your desktop browser
(`--no-browser` only prints it, for a server you reach over SSH). The link carries a ticket that works
once and for five minutes, never a token. The page spends it, removes it from the address bar and
keeps a session cookie of its own, which `loopclaw browsers list` shows and
`loopclaw browsers revoke <id>` ends. It needs the WebChat (`LOOPCLAW_WEBCHAT_TOKEN`),
`LOOPCLAW_CONTROL_TOKEN` and `LOOPCLAW_STATE_DIR`, all three of which `loopclaw onboard` writes,
generating both tokens.

### Pair a browser

A browser can open the panel without the WebChat token. Set `LOOPCLAW_BROWSER_PAIRING=on` (it needs
WebChat and `LOOPCLAW_STATE_DIR`), open `/webchat`, and approve the code the page shows with
`/pair ABCD-EFGH` in a direct message to your bot, or with `loopclaw browsers approve ABCD-EFGH`.
Approve only a code you asked for yourself. A code expires after five minutes and works once. The
browser gets its own session cookie (HttpOnly, SameSite=Strict); `loopclaw browsers list` shows the
paired browsers and `loopclaw browsers revoke <id>` ends one.

The panel also opens as a Telegram Mini App from the bot's menu button. Telegram accepts only a
public HTTPS URL for a Mini App, so the panel must be reachable on one; LoopClaw does not open a
tunnel for you. Set `LOOPCLAW_TELEGRAM_MINI_APP_URL=https://<your host>/webchat/telegram`, and put
your own `telegram:<id>` in `LOOPCLAW_OWNERS`: only owners are signed in.

### Operator pages

The WebChat menu has an Operator section with the pages OpenClaw's Control UI gives an operator:
an overview with a manual method call, channel status, agents, automations, stored sessions, usage,
standing shell approvals, devices and browsers, notifications, a live log tail, the configuration,
models, skills and tools, and the update and memory state. They need `LOOPCLAW_CONTROL_TOKEN` and
`LOOPCLAW_ADMIN_RPC=on`; `loopclaw onboard` asks whether to turn them on (`--operator-pages` with
`--yes`).

A browser signed in as the owner opens them with no token: one signed in by `loopclaw open`, paired
by code, or a Telegram Mini App of an owner. Its session cookie reaches the admin RPC and the
browsers route under `/webchat/operator/`, and LoopClaw makes the call with the control token, which
never reaches the browser. A call another site makes with that cookie is refused. A tab signed in
with the WebChat token asks for the control token instead, since the WebChat token may be handed to
someone only to chat: the page keeps the control token in the tab's `sessionStorage` and sends it
only in the `Authorization: Bearer` header to `POST /api/v1/admin/rpc` and `/control/browsers`, the
same routes and the same check the CLI uses.

What each page can change:

| Page | Reads | Changes |
|---|---|---|
| Channel status | each platform's state and settings, the WhatsApp login QR while a number pairs | the live settings below |
| Automations | the scheduled jobs and the runs since the start | create, edit, pause, resume, run now, remove |
| Sessions | the stored conversations | rename, archive or restore, set the reasoning level for the next turn |
| Approvals | standing shell approvals and the gate's decision history | revoke an approval |
| Devices | pairing requests, paired devices, browser sessions | approve or reject a request, remove a device, approve a browser code, revoke a browser |
| Notifications | this browser's Web Push subscription and what it receives | enable or turn off notifications, choose approvals and pairing requests, send a test |
| Configuration | every LoopClaw setting from the environment and the config file, secrets by name and presence | `LOOPCLAW_MODEL`, `LOOPCLAW_MODEL_FALLBACK` and `LOOPCLAW_THINKING` |
| Models | the active route, its fallbacks, each provider's credential state and subscription login, the suggested models | nothing |
| Skills and tools | skills with any missing binary, plugins, MCP servers, and whether each is on | turn a skill, plugin or MCP server off or back on |
| Update and memory | installed version and commit, the commit the update channel offers, the update command, the memory backend | nothing |

A secret's value never reaches the page. The three live settings are written to the config file
and applied to the next turn; a setting the starting environment pinned is refused, because the
file would not win over it. Every other setting needs a restart, and the page shows it without an
edit. The usage page counts the turns finished since the instance started and starts again at zero
after a restart, and so does an automation's run history. The log page reads the last 1,000 lines
the instance wrote, with secrets masked, and says when older lines were dropped. The pages are in
English and Swedish.

A skill, plugin or MCP server turned off on the Skills and tools page is left out of the next turn,
with no restart, and stays off after one. The switches live in `extension-switches.json` under
`LOOPCLAW_STATE_DIR`, or under `<workspace>/.loopclaw` when that is unset. A turn that is already
running keeps what it started with. The admin RPC flips the same switches with `skills.update`
(`{ skillKey, enabled }`), `plugins.setEnabled` (`{ pluginId, enabled }`) and
`mcp.servers.setEnabled` (`{ server, enabled }`), and answers `NOT_FOUND` for a name the instance
does not list. A skill turned off leaves every surface, chat sessions included. Plugins and MCP
servers only reach the owner's `/control` agent, so that is where turning one off shows.

Not in LoopClaw, so not on the pages: dreaming. Updating still runs on
the server with the command the Update page shows.

#### Notifications

The Notifications page turns on Web Push for the browser it is open in, so the owner hears about
two things with the panel closed: a shell command waiting for `/approve` in a chat, and a device
asking to pair. Select **Enable notifications** and allow them when the browser asks. The page
registers LoopClaw's service worker (`/webchat/push-worker.js`), subscribes with the instance's
VAPID public key at the browser's own push service, and registers that subscription through the
admin RPC. **Send a test** pushes to this browser; **Turn off** removes it from the instance and
from the browser.

The text is generic on purpose, as OpenClaw's approval pushes are: "Approval requested" or
"Pairing requested", never the command, the chat or a name. A click opens the Approvals or
Devices page. When the command is answered, or times out, and when a request is approved or
rejected, a second push replaces the alert in place. A push for an approval lives as long as the
approval can be answered (120 seconds), so a browser that comes online later is not told about a
question that is gone.

Web Push is on whenever `LOOPCLAW_ADMIN_RPC=on` and `LOOPCLAW_STATE_DIR` are set;
`LOOPCLAW_WEB_PUSH=off` turns it off. The VAPID key pair is made on first use in
`<state dir>/web-push-vapid.json` with mode 0600, and no method or log line carries its private
half. Subscriptions live in `<state dir>/web-push-subscriptions.json`; a browser whose push service
answers 404 or 410 is removed from it, and a busy or failing push service is tried again with
backoff. `LOOPCLAW_WEB_PUSH_SUBJECT` sets the `mailto:` or `https:` contact the push services see.
The page needs a secure origin: `localhost`, or HTTPS. On iPhone and iPad, Web Push works only
after **Add to Home Screen**, from the installed app.

### Portals

Set `LOOPCLAW_PORTALS` to the loopback ports a portal may reach, then run `loopclaw portals open
5173` and open the printed link once in your browser. `LOOPCLAW_PORTAL_TARGETS=name=url` names other
targets, and `LOOPCLAW_PORTAL_HOST` sets the host name in links. A dev server on a worker cannot be
reached yet.

### Headless inference

`loopclaw infer list` prints what is available. `loopclaw infer model run --prompt "..."` and
`loopclaw infer embedding create --text "..."` print one JSON object and exit 0 on success, 2 on bad
input and 1 on any other failure.

### QA with the synthetic channel

Set `LOOPCLAW_SYNTHETIC_CHANNEL=on` (it needs `LOOPCLAW_CONTROL_TOKEN`) and, optionally,
`LOOPCLAW_QA_SCENARIOS=qa.json`. Run `loopclaw qa run qa.json --json` against the running instance,
or open `/qa-lab` with the control token or a paired browser. A synthetic sender cannot be an owner,
so a QA instance needs `LOOPCLAW_DM_POLICY=open`. `LOOPCLAW_ADMIN_RPC=on` adds `POST
/api/v1/admin/rpc` behind the same token.

### Guidance, review and skills

| Variable                      | Meaning                                                                                                                                                                                                                                                   |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_AGENT_GUIDANCE_DIR` | A directory of shared guidance files, added to the prompt of the agents in `LOOPCLAW_AGENT_GUIDANCE_AGENTS` (`main` is the `/control` agent). `LOOPCLAW_AGENT_GUIDANCE_PREPEND` and `_APPEND` choose the files and their place. A change needs a restart. |
| `LOOPCLAW_AUTOREVIEW`         | `on` gives the `/control` agent `autoreview`, a review of local changes, a branch or a commit by a reviewer model. Needs a Git repository in `<workspace>/files` and an enforced sandbox.                                                                 |
| `LOOPCLAW_SKILL_LIBRARY`      | `on` gives each person in a direct message a skill library of their own and the `skill_library` tool. Refused under `LOOPCLAW_DM_SCOPE=main`.                                                                                                             |
| `LOOPCLAW_CREATIVE_SKILLS`    | `on` offers `create-blobster`, `create-template` and `creative-project`. Their scripts need `LOOPCLAW_HOST_TOOLS=on`; a Blobster PNG needs `rsvg-convert` or `magick` installed.                                                                          |

## Place a phone call

`loopclaw call <number> --message "text"` places one outbound call through Twilio's REST API; Twilio reads the message aloud and the command prints the call SID. Set `LOOPCLAW_VOICE_CALL_TWILIO_ACCOUNT_SID`, `LOOPCLAW_VOICE_CALL_TWILIO_AUTH_TOKEN` and `LOOPCLAW_VOICE_CALL_FROM_NUMBER` (E.164) in the environment or the configuration file. The number must be E.164 and listed in `LOOPCLAW_VOICE_CALL_ALLOWED_NUMBERS` (comma-separated E.164); with the list unset the command refuses. The auth token is never printed.

## Remote access over SSH

LoopClaw binds `127.0.0.1` by default, and LoopClaw needs no public bind for this: to reach the
control plane from another machine, forward a local port to it over SSH. On the machine you type
on, with `LOOPCLAW_PORT` the port the instance prints on its listening line:

```bash
ssh -N -L 18789:127.0.0.1:<LOOPCLAW_PORT> <user>@<host>
```

Then connect to `ws://127.0.0.1:18789/control` with `Authorization: Bearer <LOOPCLAW_CONTROL_TOKEN>`,
as in [The `/control` socket](#the-control-socket). `LOOPCLAW_CONTROL_TOKEN` must be set on the
instance: without it every upgrade answers 404, through the forward or not. The command assumes
the default `127.0.0.1`; with another loopback `LOOPCLAW_HOST` (`::1`, `127.x.y.z`), forward to that
address instead.

Every request a forward delivers arrives from `127.0.0.1`, so the bearer token is the whole gate,
and no LoopClaw route grants anything to a loopback peer (`tests/remote-access-source.test.ts`
fails if LoopClaw's source starts reading `remoteAddress` or a forwarding header). Closing the forward and opening a new one needs no
restart. SSH needs no extra setting; the trusted-proxy mode below is the other remote path.

### Trusted proxy (and Tailscale serve)

For WebChat behind a reverse proxy that authenticates the user, set
`LOOPCLAW_TRUSTED_PROXY_ADDRESSES` (comma-separated peer addresses of the proxy, e.g. `127.0.0.1`)
and `LOOPCLAW_TRUSTED_PROXY_HEADER` (the identity header the proxy sets, e.g. `X-Remote-User`; Tailscale
serve sets `Tailscale-User-Login`). A `POST /webchat/chat` from an allowlisted peer that carries a
non-empty identity header needs no bearer token; the same request from any other peer, or without the
header, is 401. The header is removed from every request from a non-allowlisted peer. `LOOPCLAW_WEBCHAT_TOKEN`
must still be set (it turns WebChat on and stays the direct path). With Tailscale: bind loopback, run
`tailscale serve --bg <LOOPCLAW_PORT>`, and allowlist `127.0.0.1`. The proxy must strip any client-sent copy
of the header. Only WebChat chat posts honor the header; `/control` still needs its bearer token.

The live check runs a real `sshd` of its own from a temp directory, never the host's and never
`~/.ssh`, and needs `ssh`, `sshd` and `ssh-keygen` on `PATH`:

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/remote-access.live.test.ts
```

## Remote access by invite

`LOOPCLAW_REMOTE=on` lets a device reach the instance by its key instead of its address: no open
port, no shared LAN, no VPN and no SSH. The connection is an [iroh](https://iroh.computer) tunnel,
encrypted end to end, that crosses NAT directly or through a relay. It needs `LOOPCLAW_STATE_DIR`
(the instance's identity lives there) and `LOOPCLAW_CONTROL_TOKEN` (the owner approves devices with
it), and a relay in `LOOPCLAW_REMOTE_RELAY`:

- your own relay's URL, the production choice: `npx loopzero-remote relay fetch` downloads
  `iroh-relay` 1.5.0 and checks its SHA-256, and `npx loopzero-remote relay run` starts it. A plain
  `http://` URL also needs `LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP=on`;
- `n0-public`, the public relays of n0, the company behind iroh: a third party, rate-limited and with
  no SLA, so LoopClaw prints a warning at start. Use it to try the feature.

With no relay set, the instance refuses to start and names both choices. The relay sees addresses
and timing, never the content.

On the instance, the owner runs `loopclaw id init` once, which prints a recovery kit (keep it
offline; it is shown once and never stored), then issues an invite:

```bash
loopclaw id invite --role operator   # or --role guest, --role viewer, or --node for a worker
```

An invite is a single-use link, valid for a limited time. On the device, `loopclaw id join <link>`
prints six digits; the owner checks them with `loopclaw id pending` and admits the device with
`loopclaw id approve <request id> <digits>` (or `deny`). The digits are drawn after the device's
key is fixed, and a second use of the same link burns it, so someone who copied the link cannot
try keys until the digits match. `loopclaw id connect` on the device then opens a local port to the
instance and prints `LOOPCLAW_CONNECT_HOST` and `LOOPCLAW_PORT` for the other commands.

An operator shares the instance's turns. A guest gets turns of its own whose tools run only in a
`docker` or `podman` sandbox; when the instance has no container backend, a guest is refused, never
run on the host. A headless worker joins with `loopclaw worker join <link>` from a `--node` invite
and then serves turns through the tunnel (see [Run an agent's turns on a paired
worker](#run-an-agents-turns-on-a-paired-worker)). `loopclaw id members` lists who is in and
`loopclaw id revoke <member id>` removes one, which ends its connection.

A viewer watches the shared conversation at `/control/watch` and can do nothing else: the instance
refuses its writes over HTTP with 403 `read_only` and its chat, interrupt and steer on the control
socket. `loopclaw id connect --browser` prints a single-use link that opens the instance in a
browser on the device, through a local proxy that keeps the device's credential out of the
browser.

`loopclaw id rebind --kit-file <path>` moves the instance to new keys with the recovery kit, and
`loopclaw id unlink --yes` removes every member and deletes the identity; both work only from the
instance's own machine. A rebind reaches every connected device over the tunnel, signed by the
previous key, and the old key points late devices to the new one for 30 days. A device that stayed
offline past that applies the printed notice with `loopclaw id retarget <notice>`. A browser reaches
the instance only from a device that joined.

## OpenAI-compatible API and tool invocation

With `LOOPCLAW_CONTROL_TOKEN` set, the listener also serves an OpenAI-compatible API and a tool
route, both behind that token as `Authorization: Bearer <LOOPCLAW_CONTROL_TOKEN>`. Turning the
control socket on turns them on; with the token unset their paths answer 404. A request without the
token, or with another, answers 401 before its body is read or any agent is built.

Point the official OpenAI client at the instance, with the control token as its API key:

```ts
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:<LOOPCLAW_PORT>/v1',
  apiKey: process.env.LOOPCLAW_CONTROL_TOKEN,
})
const models = await client.models.list() // LOOPCLAW_MODEL, the one model served
const reply = await client.chat.completions.create({
  model: process.env.LOOPCLAW_MODEL!,
  messages: [{ role: 'user', content: 'Hello' }],
})
```

- `GET /v1/models` lists `LOOPCLAW_MODEL`; `POST /v1/chat/completions` runs one LoopClaw turn and
  answers its text as one `chat.completion` choice. A request naming another model answers 404
  `model_not_found`.
- `stream: true` answers `chat.completion.chunk` server-sent events ending in `data: [DONE]`; the
  last chunk and a non-stream body carry `usage` (`prompt_tokens`, `completion_tokens`). Other OpenAI
  parameters (`temperature`, `max_tokens`, ...) are accepted and ignored. Only text content parts
  are read.
- The instance keeps no conversation between requests: each request's `messages` are the whole
  transcript (a lone user message is sent as it is; a longer list as `role: text` lines).
- A chat completion's agent holds no tool, as every chat surface's. A failed turn answers 502
  `turn_failed`; its reason is written to stderr, never to the client.
- Bodies are capped at 1 MiB (413).

`POST /tools/invoke` runs one tool of the `/control` agent's set, exactly that set: the
`LOOPCLAW_HOST_TOOLS=on` tools only when they are on.

```bash
curl -s http://127.0.0.1:<LOOPCLAW_PORT>/tools/invoke \
  -H "Authorization: Bearer $LOOPCLAW_CONTROL_TOKEN" -H 'content-type: application/json' \
  -d '{"tool":"list_dir","args":{"path":"."}}'
# {"ok":true,"result":...}
```

- An unknown tool answers 404 `not_found`; a body without a tool name 400 `invalid_request`.
- The state-directory veto the `/control` agents run applies here too: a path into the workspace's
  `.loopzero` or `.loopclaw` (symlinks followed), or a malformed path argument, answers 403 `refused`
  and the tool does not run.
- `args` are checked against the tool's own input schema first, as a model turn's are: a mismatch
  answers 400 `invalid_args` naming the first issue.
- Each request builds its tools afresh, so the API keeps no state between requests: a `todolist`
  starts empty on every call.
- A tool that throws answers 500 `tool_error` with its message.

The live check calls both routes on the built entry against a real model:

```bash
set -a; . ~/.config/loopclaw/dev.env; set +a
pnpm --filter loopclaw run build
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/http-api.live.test.ts
```

## Several instances on one host

Set `LOOPCLAW_PROFILE` to run more than one LoopClaw on one machine, each with its own state and its
own name. The value is a name matching `^[a-z0-9][a-z0-9-]{0,15}$` (for example `work` or `home-2`);
anything else stops the start with exit 1 and creates nothing. Give each instance its own
`LOOPCLAW_PORT` and its own bot credentials.

With `LOOPCLAW_PROFILE=work` the instance:

- keeps everything under `~/.loopzero/profiles/work` (directory mode 0700): it sets `LOOPZERO_HOME`
  and `LOOPZERO_AUTH_HOME` to that directory, so the SDK's turn records, settings and `auth.json` go
  there, and `LOOPCLAW_STATE_DIR` to `~/.loopzero/profiles/work/state`, so `pairing.json` does too
  (a profiled instance always has a pairing store, empty until its owner approves someone);
- builds its agents in `~/.loopzero/profiles/work/workspace`, so the agent registry and any memory
  under the working directory stay in the profile. It sets `LOOPCLAW_WORKSPACE` to that directory,
  so every chat's transcript and `sessions.json` are kept in its `.loopclaw/` too, and two profiles
  never share a conversation. That directory is also the agent's working
  directory: tools and project configuration resolve against it, not against the directory you
  started LoopClaw in;
- calls itself `loopclaw-work`. Its first line on stderr is
  `loopclaw-work: instance started, profile directory /home/<you>/.loopzero/profiles/work`, which is
  the authoritative label. The process title (`ps`) is set to the same name, but the kernel
  truncates it to the length of the original command line, so it can be cut short.

A profile cannot be combined with an explicit `LOOPZERO_HOME`, `LOOPZERO_AUTH_HOME`,
`LOOPCLAW_STATE_DIR` or `LOOPCLAW_WORKSPACE`: the start stops and names each one set. Unset them before moving to profiles.
Restarting an instance with the same profile keeps everything it wrote before. With no
`LOOPCLAW_PROFILE`, nothing moves and the first line is `loopclaw: instance started, no profile`.

```bash
LOOPCLAW_PROFILE=work LOOPCLAW_PORT=8787 ... pnpm --filter loopclaw start
LOOPCLAW_PROFILE=home LOOPCLAW_PORT=8788 ... pnpm --filter loopclaw start
```

The live check starts two built instances under one scratch `HOME` and runs a real-model turn on
each:

```bash
pnpm --filter loopclaw run build
LOOPCLAW_LIVE=1 pnpm --filter loopclaw exec vitest run tests/live/instance-profiles.live.test.ts
```

## Import a Claude Code or Hermes setup

LoopClaw can take over the instructions, MCP servers, skills and memories of a Claude Code or a
Hermes setup you already have. The import is a copy: it is validated, written under
`LOOPCLAW_STATE_DIR/import` (directories at 0700, files at 0600), and the next start hands it to the
`/control` agent. The source is never changed, and a failed import leaves a previous one as it was.

```bash
pnpm --filter loopclaw run build
# Claude Code: the user scope, plus a project's scope and auto memory
LOOPCLAW_STATE_DIR=~/.local/state/loopclaw pnpm --filter loopclaw run import -- --from claude-code --project ~/code/my-project
# Hermes
LOOPCLAW_STATE_DIR=~/.local/state/loopclaw pnpm --filter loopclaw run import -- --from hermes
```

| Flag                         | Default                                                 | Meaning                                                              |
| ---------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------- |
| `--from claude-code\|hermes` | required                                                | which kind of setup to read                                          |
| `--source <dir>`             | `~/.claude` for `claude-code`, `~/.hermes` for `hermes` | the setup's directory                                                |
| `--project <dir>`            | none                                                    | `claude-code` only: the project whose scope and auto memory are read |
| `--home <dir>`               | your home                                               | `claude-code` only: where `.claude.json` is read                     |

With `LOOPCLAW_PROFILE` set, the import goes to that profile's state directory, as the start's does.

What each source reads:

- **Claude Code:** `<source>/CLAUDE.md`, then the project's `CLAUDE.md` and `.claude/CLAUDE.md`;
  the `mcpServers` of `<home>/.claude.json` and of the project's `.mcp.json`; the skills under
  `<source>/skills` and the project's `.claude/skills`; and the `*.md` files of the auto memory under
  `<source>/projects/<the project's git root, encoded>/memory`, `MEMORY.md` first. A project entry
  wins over a user entry of the same name.
- **Hermes:** `SOUL.md`, then `AGENTS.md`; the MCP map of `config.yaml` (`mcp_servers`, else
  `mcp.servers`, else `mcp`); the skills under `skills/<name>/SKILL.md`; and `memories/MEMORY.md`
  then `memories/USER.md`. Channels (`platforms/`, `channel_directory.json`) are not imported.

The command prints one line per kind with its count and one `dropped <path>: <reason>` line for
everything it found and did not carry: a file over 262144 bytes, a skill without `name` or
`description`, an MCP entry with neither or both of `command` and `url`, a field LoopClaw does not
carry. It prints no value of any MCP `env` or `headers` entry. An MCP server the framework's own
reader would ignore refuses the whole import, naming the server.

At start, LoopClaw writes `loopclaw: imported <kind> setup: …` after its instance line. The import
reaches the `/control` agent only: the instructions and the memory, read-only, go into its system
prompt, and the skills are inline with a `skill_read` tool. **Channel and WebChat agents receive nothing
from the import**, since anyone allowed to message the bot could ask a chat agent to repeat its
prompt; nor do the `/control` agent's `run_code` and `delegate_all` workers. The imported MCP servers
stay off until you set `LOOPCLAW_IMPORTED_MCP=on`; any other value stops the start. With host tools
on, the start refuses an imported stdio command, cwd or script argument the sandboxed shell could
write. Imported env and header values are masked in the output, and two imports never run at once.

## Approving shell commands

With a state directory set, a shell command the agent wants to run in an owner's chat is held
until someone decides. A command approved with `/approve always` is saved and runs from then on.
Any other command is put to the owner in the chat that asked for it: `/approve` runs it once,
`/deny` or 120 s of silence refuses it, and `/elevated on` waives the question for that session.

`LOOPCLAW_EXEC_REVIEWER=on` puts a model between the saved approvals and the owner. It sees the
command on an agent with no tool and no history, and answers one word. `allow` runs the command
without asking and `deny` refuses it; any other answer, or a model that fails, sends the question
to the owner as before. Each decision is written to the approval ledger in the state directory
with who made it. The reviewer is off by default, since a model that says `allow` runs a command
nobody looked at.

### Sharing, team reports, visitors and templates

| Variable                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOOPCLAW_SESSION_SHARE` | `on` lets an owner answer `/share` in a chat with a read-only public link to that conversation, and `/share revoke` to end its links. Needs `LOOPCLAW_PUBLIC_URL`. Secrets are masked and tool output is left out unless `LOOPCLAW_SESSION_SHARE_TOOL_OUTPUT=keep`. A link lasts `LOOPCLAW_SESSION_SHARE_DAYS` days. `LOOPCLAW_SESSION_SHARE_TOKEN` also opens `/api/v1/shared-sessions`, where another instance posts session snapshots into a catalog.                     |
| `LOOPCLAW_TEAM_REPORT`   | `<cron> <platform>:<channelId>`: posts a Markdown report of the activity in `LOOPCLAW_TEAM_REPORT_GITHUB_REPO` (one or more `owner/repo`, comma separated; `LOOPCLAW_TEAM_REPORT_GITHUB_TOKEN` or `GITHUB_TOKEN`) and, optionally, the Discord channel `LOOPCLAW_TEAM_REPORT_DISCORD_CHANNEL`, with a summary written by the model. `LOOPCLAW_TEAM_REPORT_PERIOD` is `daily`, `weekly` or `monthly`; without it the report covers the last `LOOPCLAW_TEAM_REPORT_DAYS` days. |
| `CLOUDFLARE_API_TOKEN`   | With `LOOPCLAW_CLOUDFLARE_ACCOUNT_ID`, `LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID` and `LOOPCLAW_VISITOR_URL`, `loopclaw visitors grant <email> --for 12h --note "..."` also lets that email through a Cloudflare Access policy until the time runs out, and prints the invitation. `LOOPCLAW_VISITOR_INSTRUCTIONS` adds text to it. Expired visitors are removed every minute.                                                                                                      |
| `LOOPCLAW_GEOIP_DB`      | A city database kept on this host: an MMDB file (`.mmdb`, DB-IP City Lite or MaxMind GeoLite2 City, both of which ask for attribution where the city is shown) or a JSON list of `{ "cidr", "city" }`. Pairing devices and browsers are shown with the city they connected from. No lookup leaves the process.                                                                                                                                                               |

`loopclaw templates validate <dir>` checks an agent template, a folder with an `AGENT.md` whose
front matter lists its skills, files, MCP servers, plugins and automations.
`loopclaw templates create <dir> --agent <id>` writes a new agent workspace from it and prints the
`LOOPCLAW_AGENTS` entry to add; plugins are written only with `--accept-plugins`. A routed chat
agent reads the template's persona and skills, and holds no tool, server or plugin, like every chat
agent. The template's automations run on the scheduler as that agent, with its persona, its MCP
servers and its accepted plugins, and answer into the local inbox; one whose MCP variable or
plugin is missing is logged as disabled. With `LOOPCLAW_TEMPLATE_OWNER_CHAT=on` the owner's direct
chat with such an agent holds the template's MCP servers and accepted plugins too, since that
sender may already run anything on the instance; a guest's direct chat and every group chat still
hold none of them. Any value other than `on` or unset refuses the start.

## Pair a device

A second machine can reach the instance without the owner's control token. Pairing needs
`LOOPCLAW_STATE_DIR` and `LOOPCLAW_CONTROL_TOKEN` on the instance; without either it is off.

On the instance's host, with `LOOPCLAW_CONTROL_TOKEN` and `LOOPCLAW_PORT` set as the instance has them:

```bash
loopclaw devices code            # prints a one-time setup code
loopclaw devices pending         # the devices that redeemed a code and wait: <id>  <name>
loopclaw devices approve <id>
loopclaw devices revoke <id>     # closes the device's connection and refuses its token from then on
```

On the device, `loopclaw worker pair <control url> <setup code> [--name <n>]` redeems the code with
a token the device makes for itself. The token opens `/control` only after `approve`, and approved
devices are kept in `devices.json` under the state directory.

### Run an agent's turns on a paired worker

`LOOPCLAW_AGENT_WORKERS=<agent>=<worker>[@<model>]` (comma separated) sends every chat turn of a
`LOOPCLAW_AGENTS` agent to the paired, approved device named `<worker>`. The turn runs there on the
worker's own model and key, and the answer comes back to the chat. On the device, run
`loopclaw worker serve` with its own `LOOPCLAW_MODEL` (an `ollama/...` model needs no key): it
reconnects with a growing delay up to 30 seconds and exits with code 1 once the device is revoked.
The gateway never falls back to its own model; a worker that is offline, busy, revoked or lacks the
model makes the turn fail with the reason. The conversation history lives on the worker, so
`/export`, `/fork` and the gateway's memory do not apply to such an agent, and it accepts no
pictures.

## Persona files

Five files in the workspace open every conversation, in this order: `SOUL.md`, `IDENTITY.md`,
`USER.md`, `AGENTS.md` and `STANDING-ORDERS.md`. Each one present and not blank goes into the
system prompt under its own name, cut at 20,000 characters. They reach a chat session on any
platform, a WebChat session and the owner's `/control` agent. A file is read when a session opens,
so an edit shows in the next new session.

## Skill files

A skill is a folder with a `SKILL.md`: a frontmatter with `name` and `description`, then the
instructions. The agent is offered each skill by name and description and reads the body with
`skill_read` when it needs it. A skill in `<workspace>/skills/` wins over one of the same name in
`~/.loopclaw/skills/`, which wins over a bundled one.

`LOOPCLAW_SKILL_SEARCH=always` stops listing the skills in the prompt and gives the agent
`skill_search`, which finds a skill by what it does, next to `skill_read`. `auto` does that only
when more than 20 skills are offered. `LOOPCLAW_TOOL_SEARCH` does the same for tools: with `always`
(or `auto` past 30 tools) the agent is sent its builtins and `tool_search`, and a tool it finds
becomes callable from the next step on. Unset or `off` lists everything, and any other value refuses
the start.

Sixteen skills are bundled, and each is offered only while the program it drives is installed:

| Skill               | Needs                       | What it covers                                              |
| ------------------- | --------------------------- | ----------------------------------------------------------- |
| `github`            | `gh`                        | issues, pull requests, CI runs and the API                  |
| `git-helper`        | `git`                       | reading a repository's state and history before changing it |
| `tmux`              | `tmux`                      | programs that keep running after a turn                     |
| `weather`           | `curl`                      | current weather and a three-day forecast from wttr.in       |
| `json-data`         | `jq`                        | querying and reshaping JSON                                 |
| `pdf-text`          | `pdftotext`                 | the text of a PDF, whole or by page                         |
| `media-convert`     | `ffmpeg`                    | converting, trimming and inspecting audio and video         |
| `code-search`       | `rg`                        | finding text and files in a tree                            |
| `one-password`      | `op`                        | handing a secret to a command without showing it            |
| `transcribe-audio`  | `whisper`                   | speech to text on this machine                              |
| `sqlite-data`       | `sqlite3`                   | reading a SQLite file                                       |
| `summarize-text`    | nothing                     | a long text as at most five points                          |
| `obsidian-notes`    | nothing                     | notes, links and daily notes in a vault                     |
| `notion`            | `curl` and `NOTION_API_KEY` | searching, reading and adding pages                         |
| `docker-containers` | `docker`                    | inspecting, running and cleaning up containers              |
| `image-edit`        | `magick`                    | resizing, cropping and converting pictures                  |

A skill that needs a program names it, and is offered only while that program is on `PATH`:

```yaml
---
name: github
description: Issues, pull requests and CI logs through the gh CLI.
requires-bins: gh
---
```

A skill written for OpenClaw works as it is. Its binaries are read from
`metadata.openclaw.requires.bins`, and from `metadata.requires.bins`. The other requirements of that
format (`anyBins`, `env`, `config`) and its `install` steps are not read.

## Chat commands

A message that starts with one of these is answered by the instance itself. No model turn runs
and nothing is charged. `/help` prints the list in the chat.

| Command                                                                                             | What it does                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/help`, `/commands`                                                                                | the list                                                                                                                                                                                                             |
| `/new`, `/reset`                                                                                    | start a new conversation                                                                                                                                                                                             |
| `/status`, `/model`                                                                                 | the model and the surface                                                                                                                                                                                            |
| `/think off\|minimal\|low\|medium\|high\|xhigh\|max`                                                | the thinking level of this conversation                                                                                                                                                                              |
| `/reasoning on\|off`                                                                                | show or hide the model reasoning while a turn runs                                                                                                                                                                   |
| `/compact`                                                                                          | summarize the conversation so far                                                                                                                                                                                    |
| `/stop`, `/steer <text>`                                                                            | end or redirect the turn that is running                                                                                                                                                                             |
| `/goal <what you want done>`                                                                        | run a goal to its end                                                                                                                                                                                                |
| `/usage off\|tokens\|cost\|full`                                                                    | the usage line under each reply                                                                                                                                                                                      |
| `/activation mention\|always`                                                                       | when the agent answers in a group                                                                                                                                                                                    |
| `/approve [always]`, `/deny`, `/elevated on\|off`                                                   | shell command approval                                                                                                                                                                                               |
| `/acp start <agent>\|list\|stop <id>`                                                               | ACP agents                                                                                                                                                                                                           |
| `/learn [what]`                                                                                     | save a skill (owner, direct message)                                                                                                                                                                                 |
| `/skills`, `/plugins`, `/mcp`, `/config`                                                            | what the instance offers and which settings are set (owner, direct message)                                                                                                                                          |
| `/fork`                                                                                             | continue in a new session that starts with this conversation's history; the original is left as it was                                                                                                               |
| `/btw <question>` (`/side`)                                                                         | ask a side question about the conversation; it does not join the history or interrupt a running turn                                                                                                                 |
| `/export [path]` | owner only: write the conversation, with the system prompt and the tool list, as an HTML file in the workspace (`loopclaw-conversation-<time>.html` unless `path` names one ending in `.html`), never over an existing file, and reply with its path |
| `/export-trajectory [folder]`, `/trajectory` | owner only, in a DM: write the conversation as a new folder under `<workspace>/trajectory-exports/` with `manifest.json`, `events.jsonl` (system prompt, tools, every tool call and result, each at the time its record was written), `session-branch.json`, `metadata.json`, `artifacts.json` (the last turn's replies, prompt, tool calls and last tool error) and `prompts.json` (the system prompt and every prompt sent), secrets masked; a message with no recorded time is marked `timestampMissing`, never given the export time |
| `/loop [interval] <prompt>`, `/loop list\|status\|help`, `/loop stop [<id>\|all]`                   | owner only: repeat a prompt in this chat every 30s to 7d, on the scheduler; without an interval each run picks the next delay, between 1m and 1h (15m when it picks none); a bare `stop` ends every loop of the chat |
| `/allowlist [list\|add\|remove] [dm\|group\|all] [--channel <platform>] [--account <id>] [--resolve] [--config\|--store] [<senderId>]` | owner only: show or change the senders allowed besides the owners, in direct messages, in groups or both; an entry with no platform belongs to the current channel, and one on a platform that does not authenticate its sender is refused. `--account` limits an entry to one bot account of the platform, `--resolve` lists each sender's name as Slack, Discord or Telegram answers it (other platforms, or a failed lookup, show the name the sender wrote with since the start, and the reply says which), and `--store` adds to or removes from the pairing store in place of the allowlist file (`--config`, the default), on the bot account `--account` names; a pairing made without `--account` admits the sender on every account, and `remove dm` without `--config` also removes the pairing; changing it needs `LOOPCLAW_STATE_DIR` |
| `/controlui` | owner only, on Telegram, in a direct message: opens the panel as a Mini App (needs `LOOPCLAW_TELEGRAM_MINI_APP_URL`); the reply carries an Open LoopClaw button that opens it with a one-use launch ticket, and a refusal names the requester's numeric id so it can be added to `LOOPCLAW_OWNERS` |
| `/fast [on\|off\|status\|default]`                                                                  | fast mode: the provider's priority tier, plus `LOOPCLAW_FAST_MODEL` when set; costs show the standard rate                                                                                                           |
| `/tts [status\|on\|off\|inbound]`, `/tts chat on\|off\|default`, `/tts audio <text>`, `/tts latest`, `/tts limit [n]`, `/tts summary [on\|off]`, `/tts provider [id\|auto]`, `/tts persona [id\|off]` | spoken replies: `on`, `off` and `inbound` set every chat (owner, in a DM), `chat` sets this chat, `audio` speaks a text, `latest` speaks the last reply. `limit` (100 to 4096, default 1500) caps what is spoken: a longer text is summarized by the model apart from the conversation when `summary` is on, or cut. `provider` picks `openai` or `openrouter` (the next is tried when one fails), and `persona` one of `LOOPCLAW_TTS_PERSONAS`. Only an owner changes these; kept in the state directory |

`/config` prints the names of the `LOOPCLAW_*` variables that hold a value and never a value.
WebChat answers `/help`, `/new`, `/status`, `/model`, `/think`, `/compact`, `/stop` and `/steer`.
A command typed with an argument it does not take is an ordinary message and goes to the model.

## Pictures

Set `LOOPCLAW_IMAGE_MODEL=<provider>/<model>` and an owner can ask for a picture in a direct
message. The agent then holds `image_generate`: the image is written under `images/` in the
workspace and the reply carries it as an attachment.

| Provider     | Endpoint                       | Key                                           |
| ------------ | ------------------------------ | --------------------------------------------- |
| `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY`, then `LOOPZERO_API_KEY` |
| `openai`     | OpenAI's own                   | `OPENAI_API_KEY`                              |

`LOOPCLAW_IMAGE_BASE_URL` sends the same request to another OpenAI-compatible
`/images/generations` endpoint. The start refuses an unknown provider or a missing key and names
the variable.

Each image is paid for with the owner's key, so no other sender and no group gets the tool. Of the
adapters, Telegram and Mattermost send the attachment today. On any other platform the reply
arrives as text with a line saying the picture is in the workspace.

### Video and music

`LOOPCLAW_VIDEO_MODEL=<provider>/<model>` gives an owner's direct message `video_generate`, and
`LOOPCLAW_MUSIC_MODEL=<provider>/<model>` gives it `music_generate`. The provider is `openrouter`
(paid with `OPENROUTER_API_KEY`, then `LOOPZERO_API_KEY`) or `fal` (`FAL_KEY`), and the model is
the provider's own id, such as `openrouter/google/veo-3.1` or `fal/fal-ai/minimax-music`. A clip is
written under `videos/` or `music/` in the workspace. The reply carries a video as a file, since
chat platforms share no video kind, and a track as audio. Where the platform cannot take the file,
the reply says where it is saved. A job runs inside the turn and is checked every 5 seconds until
it ends. `LOOPCLAW_MEDIA_BASE_URL` sends both to another endpoint with the same API.

## GitHub and Hugging Face

`LOOPCLAW_GITHUB=on` gives an owner's direct message `github_read`, `github_search`,
`github_commits`, `github_actions` (runs, jobs and the end of a job's log) and `github_checks`.
They read the public API, or what `GITHUB_TOKEN` (or `GH_TOKEN`) may read when one is set, private
repositories included. That is why no other sender gets them. `LOOPCLAW_HUGGINGFACE=on` gives
`huggingface_search`, `huggingface_read` and `huggingface_papers` over the Hub, with `HF_TOKEN` when
set. Each variable takes `on` or nothing, and the tokens are masked like every other key.

## Python on xAI

`LOOPCLAW_XAI_CODE_EXECUTION=on` gives an owner's direct message `code_execution`, which hands an
analysis task to xAI's Responses API with its code interpreter on. The Python runs in xAI's sandbox,
never on this machine, and the tool returns the answer with the code that ran and its output. It
needs `XAI_API_KEY`, and every call is billed by xAI on that key, which is why no other sender gets
it. `LOOPCLAW_XAI_CODE_EXECUTION_MODEL` picks the model; the default is the one in xAI's guide. The
variable takes `on` or nothing, and the key is masked like every other key.

### Pictures a person sends

A picture posted to the bot goes to the model with the message, so the agent can answer about what
it shows. Up to 4 pictures of at most 5 MiB each are read per message; one left out, or one the
platform would not hand over, is named to the model in a line under the text. The model in
`LOOPCLAW_MODEL` has to take image input: one that does not fails the turn. Of the adapters,
Mattermost hands over the pictures of a post today. On the other platforms a picture still arrives
as its caption alone. PDFs, video and the content of links are not read.

## Skills the agent writes

In an owner's direct message the agent has a `skill_write` tool, and `/learn [what]` asks it to
write a skill for what it just did, or for what you name. A draft carries an example request and a
short text the answer must contain. A second model run, which has only the draft's instructions and
none of the conversation, answers the example. The skill is saved to `<workspace>/skills/<name>/`
only if that answer contains the text, and from the next turn on every session is offered it. A
draft that fails is not saved, and it removes an earlier version the agent wrote under that name. A
skill installed by other means is never replaced.

Each attempt is one line in the log, saved or refused with the reason. A saved skill is text the
model will follow in later conversations, including other people's, so read what the agent wrote:
the folder also holds `.workshop.json` with the example that earned it its place. No other sender
has the tool, and `/learn` from anyone else is refused without a model turn.
`LOOPCLAW_SKILL_WORKSHOP=off` removes it for the owner too.

## Plugins

A plugin is a folder that adds tools to the owner's `/control` agent. It holds a `PLUGIN.md` whose
frontmatter names the plugin (`name`, `version`, `entry`) and the entry module it names, whose
default export is a `Plugin` from `loopzero-sdk`:

```js
// index.mjs
export default {
  kind: 'general',
  name: 'hello-plugin',
  version: '1.0.0',
  register(ctx) {
    ctx.registerTool({
      name: 'hello',
      description: 'Says hello',
      inputSchema: { type: 'object', properties: {} },
      handler: async () => 'hello',
    })
  },
}
```

Set `LOOPCLAW_PLUGIN_WORKSPACE` to a directory and run `loopclaw plugins install <dir>`. The command
checks the manifest and the entry, copies the folder to `<workspace>/.loopzero/plugins/<name>/`
(replacing an earlier copy) and records that folder as trusted under `~/.loopzero/plugins/`. The
agent imports code only from a trusted folder, so running the command is the act of trust: read a
plugin before you install it. Tools appear on the next `/control` turn. A chat agent never loads
installed plugins.

## Usage, telemetry and backups

**Usage and cost.** Every finished turn, chat, `/control` or WebChat, writes one line to stderr:
`loopclaw: usage <channel|control|webchat> <model> in=<tokens> out=<tokens> cost=$<amount>`, or
`cost=unpriced` when the SDK has no price for the model. The amount keeps six significant digits,
so a tiny cost prints its digits rather than 0. The `/control` `done` frame carries the same record
(see above), and the WebChat `done` event carries `usage`, `cost` (absent when unpriced) and
`model`. In a chat, an owner or a paired sender can ask for a footer under each reply with
`/usage tokens`, `/usage cost` or `/usage full`, and remove it with `/usage off`. The setting is
per conversation, never reaches the model, and **resets to off when LoopClaw restarts**.

**OpenTelemetry.** Set `LOOPCLAW_OTEL=on` and `OTEL_EXPORTER_OTLP_ENDPOINT` (an `http://` or
`https://` collector base, such as `http://127.0.0.1:4318`) to export the SDK's spans
(`agent.send` and its children) and histograms (`loopzero_llm_call_duration_ms` and the others) over
OTLP/HTTP to `<endpoint>/v1/traces` and `<endpoint>/v1/metrics`. The service is named after the
instance (`loopclaw`, or `loopclaw-<profile>`). Spans carry metadata and no content: no prompt,
reply or tool argument. Off by default, since it sends turn metadata off the host; `on` without an
endpoint, an endpoint that is not an http(s) URL, or any value but `on` or `off` stops the start.
A collector that is down costs no turn: each failed export is one `loopclaw: telemetry export
failed: …` line, and a stop waits at most 2 s for what is pending.
Masked operational log lines also export to `<endpoint>/v1/logs`; these lines can include
operational metadata and should go only to a collector you trust.
With OTEL enabled, set `LOOPCLAW_PROMETHEUS_PORT=9464` to serve the same metrics at
`http://127.0.0.1:9464/metrics` (port `0` selects an ephemeral port). No scrape listener starts
by default. Shutdown closes it.
Anonymous telemetry is separately opt-in: `LOOPCLAW_ANONYMOUS_TELEMETRY=on`, together with
OTEL enabled, sends only a `loopclaw_anonymous_starts` counter to the configured collector.
Its resource has the constant service name `loopclaw-anonymous`, with no profile, host, user,
conversation, prompt or reply attributes. It is off by default; there is no vendor destination.

**Backup and restore.** Stop the instance, then `loopclaw backup <dir>` copies its state directory
and workspace (as the start resolves them: the configuration file, then the profile) to
`<dir>/state` and `<dir>/workspace`, with `manifest.json` listing each file's sha256 and size.
Directories are written 0700 and files 0600. A backup holds the conversations and no credentials:
the configuration file, `LOOPZERO_HOME` and a migration import (whose `.mcp.json` holds imported MCP
secrets) are left out, so the host you restore on brings its own. It refuses a target that is not
empty, a target inside the state directory or workspace, and a symbolic link.

`loopclaw restore <dir>` checks every file against the manifest before it writes anything, then
copies into an empty or absent state directory and workspace through a staging directory beside
each, and renames both into place only once every file landed: a restore that fails leaves both
targets as they were. Session transcripts are moved under the new workspace's own name, so a
backup restored into another profile keeps each conversation's history. Run it on a stopped
instance too.

Both commands, and every start, take `<state directory>.instance.lock`, beside the state directory,
which names the process holding it. A start while a backup or a restore runs is refused naming that
process, and so is a backup of a running instance. A lock left by a process that is gone is taken
over. A running instance is backed up with `--live`, described below.

## Fetched content and configured values

**What a tool returns reaches the model as data.** Every agent turn asks the SDK to frame each
tool result in `<untrusted-tool-output>` tags, with a forged closing tag neutralised, and the SDK
adds an explanation of the tag to the system prompt while that framing is on. An import's
instructions are added to the prompt and cannot remove it. This is a mitigation, not a guarantee: a
model can still follow a page. The live check (`tests/live/security.live.test.ts`) counts how often
a real model obeys a page that tells it to call `todolist`, with and without the frame.

**No configured value is sent to a person or a client.** One list is read at start: the channel
credentials, `LOOPZERO_API_KEY` and `OPENROUTER_API_KEY`, `LOOPCLAW_CONTROL_TOKEN` and
`LOOPCLAW_WEBCHAT_TOKEN`, the search keys, and the header and env values of the external tools
file and of an import. Every occurrence is replaced with `[redacted]` in:

- what the process writes to stdout and stderr;
- a chat reply, the answer a broadcast group sends its other members, and the group's thread;
- every event a `/control` turn, a session turn or a WebChat turn sends, including a failed turn's
  reason.

A value the model streams in pieces is held back until it can be told apart, so up to its length
minus one characters are held back until the next piece or the end of the turn. Not covered: a value split across a tool call
(the text before and after it are masked apart), the session transcripts the SDK writes under the
workspace, and secrets read by reference from a store.

## Keeping secrets out of the repository

`.env` and `.env.*` are ignored at the repository root; only `.env.example` is tracked. Do not
paste token values into issues, logs or test fixtures. To check that a variable is set without
printing it: `[ -n "$LOOPCLAW_TELEGRAM_TOKEN" ] && echo set`.

### Live and offsite backups

SQLite snapshots require the online backup API added in Node 22.16.0 and 23.8.0, which LoopClaw's
Node floor (22.18.0 or 24.11.0) already covers. LoopClaw enforces that floor at startup and during installation.

`loopclaw backup /private/backups/today --live` snapshots each SQLite database
(including committed WAL data) while LoopClaw runs. SQLite sidecars are excluded.
Each database is consistent independently; ordinary files are copied individually,
so use a stopped backup when you need all files frozen together. Restore still
requires a stopped instance and empty state and workspace directories.

Set `LOOPCLAW_BACKUP_TARGET=https://backup.example/private/unique-backup-id/`
to upload to an HTTPS object directory supporting GET and conditional PUT
(`If-None-Match: *`). Use a fresh target for every backup. The optional
`LOOPCLAW_BACKUP_TOKEN` is sent as a bearer token; redirects are refused.
The endpoint must enforce conditional writes. Files upload first and the verified
manifest uploads last; a failed upload keeps the local backup for recovery and
may leave partial remote objects requiring removal by the storage operator.
Backups contain private session data: use private storage with encryption at rest.

With the same target configured, `loopclaw restore /private/download` downloads
into an absent local directory, verifies the manifest and hashes, then restores.
Without a target, backup and restore continue to use local directories.

The credential-gated `tests/live/backup.live.test.ts` checks model recall after a
running instance uploads and a new instance restores from offsite. It requires
`LOOPCLAW_LIVE=1`, a named `LOOPCLAW_MODEL`, its API key, and a fresh
`LOOPCLAW_BACKUP_TARGET` (plus its token if needed); without the target the test skips and says why. It passed on
2026-11-30 against an HTTPS store on loopback, and the ledger row OC-99 records the model.

Voice notes can receive spoken replies when `LOOPCLAW_VOICE_OPENAI_API_KEY` is set, on every
platform whose adapter reads them, Telegram, Discord, Slack, Mattermost, WhatsApp, Matrix, Signal
and LINE among them. A platform that refuses an audio reply
gets the text instead. Audio is transcribed by `gpt-4o-mini-transcribe`, and by Deepgram with
`LOOPCLAW_VOICE_DEEPGRAM_API_KEY`, which takes the note when OpenAI fails or is not set up.
Deepgram only transcribes, so with its key alone the answers to voice notes are text. Replies use
`gpt-4o-mini-tts` with an AI-generated voice caption. Owner and group rules still
apply. Audio failures fall back to text. `LOOPCLAW_TTS_OPENROUTER=on` adds OpenRouter speech with
`OPENROUTER_API_KEY`, and `LOOPCLAW_TTS_PERSONAS` holds named voices as JSON, persona id to
`{ "provider", "voice", "fallbackPolicy", "providers": { "<provider>": { "voice", "model" } } }`, where
`fallbackPolicy` is `preserve-persona` (default), `provider-defaults` or `fail`; a malformed value
refuses the start. See [voice verification](parity/voice-verification.md)
for limits and the outstanding real-account recording check. Continuous talk and
wake word are tracked separately in B-722.

### Parity harness: Matrix and Mattermost

`pnpm --filter loopclaw parity -- --id matrix-dm-pong` (or `mattermost-dm-pong`) sends a DM as a
scripted human account and reads the bot's reply. Credentials come only from the environment, and
the harness masks them in its output and result files. Without a platform's variables, `--all`
skips its scenarios, names them and exits zero.

- Matrix (a local Synapse; make both users with the shared-secret admin API,
  `/_synapse/admin/v1/register`): `LOOPCLAW_PARITY_MATRIX_HOMESERVER_URL`,
  `LOOPCLAW_PARITY_MATRIX_HUMAN_USER_ID`, `LOOPCLAW_PARITY_MATRIX_HUMAN_TOKEN`,
  `LOOPCLAW_PARITY_MATRIX_BOT_USER_ID`, `LOOPCLAW_PARITY_MATRIX_BOT_TOKEN`. The harness joins the bot to the DM room by API.
- Mattermost: `LOOPCLAW_PARITY_MATTERMOST_BASE_URL`, `LOOPCLAW_PARITY_MATTERMOST_HUMAN_TOKEN`
  (a personal access token) and `LOOPCLAW_PARITY_MATTERMOST_BOT_TOKEN`.

### Answering phone calls (Twilio Voice)

Setting `LOOPCLAW_VOICE_CALL_TWILIO_AUTH_TOKEN` and `LOOPCLAW_VOICE_CALL_PUBLIC_URL` (the exact URL
Twilio posts to, e.g. `https://host/webhooks/voice`) turns on `POST /webhooks/voice`. Point the
number's voice webhook at it. Twilio does the speech recognition and synthesis (TwiML `<Gather>`
and `<Say>`), so no media stream is needed. Each request is checked against `X-Twilio-Signature`
(401 otherwise); one agent turn runs per utterance, in a session of its own per call, and the
spoken reply is masked and cut at 1000 characters. Two silences in a row, or "goodbye", end the call.
`LOOPCLAW_VOICE_CALL_ALLOWED_NUMBERS` lists the E.164 numbers answered (comma-separated); any
other caller is refused and hung up on, and with the list unset every caller is refused. **Caller
ID is not strong authentication**: it can be spoofed, so treat an allowed number as a convenience
filter, not an owner. The call's agent never gets the owner tool profile. Setting only one of the
two required variables fails the start; with neither, `/webhooks/voice` answers 404.

Aged tool results are pruned: every send passes the SDK's `pruneToolResults`, so a tool result older
than 4 tool rounds is trimmed from the next request. `LOOPCLAW_PRUNE_TOOL_RESULT_ROUNDS` sets the count.

## Standalone executable (no Node needed)

`pnpm build && pnpm build:web && pnpm build:sea` writes `dist/sea/loopclaw`, a single executable (Node
SEA), and `dist/sea/runtime/` beside it. Copy both together to a machine of the same OS and
architecture: `./loopclaw start`, `acp`, `tui` and `import` run there with no Node and no checkout.
`runtime/` holds the service bundles, the WebChat assets and the native addons (`node-pty`,
`better-sqlite3`). The browser and meeting tools are not in the standalone build, and it has only
been run on Linux x64.
