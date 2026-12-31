# loopzero-host

Node-only utilities for long-running agent apps: a daemon, a personal assistant, a bot host. It holds the process-level pieces such an app needs (login service, config file, ordered start and stop, backups).

It contains no web code and no agent runtime code. Those live in `loopzero` and `loopzero-agents`.

## `HostError`

Base class for every error `loopzero-host` throws.

```ts
import { HostError } from 'loopzero-host'

try {
  throw new HostError('host_example', 'something failed', { cause: new Error('root') })
} catch (error) {
  if (error instanceof HostError) {
    console.log(error.code) // 'host_example': stable and machine-readable
    console.log(error.cause)
  }
}
```

## `defineInstanceConfig`

Declare an app's per-user config file (`loopzero-host/instance-config`) and get its path, load, write and audit.

```ts
import { defineInstanceConfig } from 'loopzero-host/instance-config'
import { homedir } from 'node:os'

const config = defineInstanceConfig({
  app: 'my-agent',
  keys: {
    MY_AGENT_MODEL_KEY: { secret: true },
    MY_AGENT_PORT: { parse: (raw) => Number.parseInt(raw, 10) },
  },
})

config.path(process.env, homedir()) // $MY_AGENT_CONFIG, else $XDG_CONFIG_HOME or ~/.config/my-agent/my-agent.env
config.load(process.env, homedir()) // copies keys the environment does not hold; the environment wins
await config.write(config.path(process.env, homedir()), { MY_AGENT_PORT: '8080' }, { force: false })
config.fix(config.audit(config.path(process.env, homedir())))
```

`MY_AGENT_PROFILE=work` selects `my-agent-work.env`. A missing file named by `MY_AGENT_CONFIG` throws `InstanceConfigError`; a missing default file makes `load` return `undefined`. `write` creates the file 0600 and a directory it creates 0700, replaces atomically, refuses an existing file without `force`, refuses undeclared keys and values with `"`, `\` or a line break, and runs each key's `parse` first. Errors name keys and paths, never values. `audit` reports a file or app-owned directory open beyond its owner; `fix` applies `chmod` and returns the findings it fixed.

### `entryArgs` and `applyEntryArgs`

A Task Scheduler task carries no environment. Put `config.entryArgs()` (`--config <resolved path>`, plus `--profile <name>` when set; optional `env` and `homeDir`) in `ServiceSpec.args`, and call `config.applyEntryArgs(process.argv.slice(2), process.env)` before `load`. It sets the path and profile variables, accepts nothing else, and throws `InstanceConfigError` on an unknown, valueless or repeated flag, leaving `env` unchanged.

### `onboard`

First-run setup. Each declared key takes its value from `answers`, then from the environment variable named in `secretFromEnv` (an unset variable throws `InstanceConfigError` naming it), then from a prompt; a `secret: true` key is read with echo off. Values are checked with each key's `parse` and `validate` before anything is written; without `force` an existing file is refused by `write` itself. A key with `generate: () => string` always takes its value from `generate()`: it is never prompted for, and `answers` and `secretFromEnv` do not override it. Interactive use without a TTY throws `onboarding needs a terminal; pass the answers instead`.

```ts
// my-agent onboard [--yes] [--model m] [--api-key-env NAME] [--force]
const { path } = await config.onboard(
  { stdin: process.stdin, stdout: process.stdout, env: process.env, homeDir: os.homedir() },
  {
    interactive: !flags.yes,
    force: flags.force,
    answers: flags.model === undefined ? {} : { MODEL: flags.model },
    secretFromEnv: flags.apiKeyEnv === undefined ? {} : { API_KEY: flags.apiKeyEnv },
    prompts: { MODEL: { question: 'Model', default: 'claude-sonnet-5-5' } },
  },
)
```

**Hot reload.** `config.watch(path, env, { debounceMs?, validate?, onEvent })` watches the file's directory (so an editor's rename-over is seen), debounces 250 ms by default, and returns `{ close() }`; the watcher and timer are unref'd. A changed key declared `hot` is applied to `env` unless the caller set that variable; every other changed key is listed in `restartRequired`. A file whose hot key fails its `parse`, or that `validate(candidate)` refuses by throwing, gives `refused` and keeps the running values. A watcher error closes the watcher and reports `{ kind: 'watch-failed', cause }`. Events (`applied`, `unchanged`, `refused`, `watch-failed`) name keys, never values. `config.reload(path, env, previous)` is the single step and returns `{ result, accepted }`. Pair it with `restartSelf`:

```ts
config.watch(path, process.env, {
  onEvent: (event) => {
    if (event.kind === 'applied' && event.restartRequired.length > 0)
      void restartSelf({ startEnv: originalEnv })
  },
})
```

## `loopzero-host/service`

Install an agent app as a login service and restart it through its supervisor. Linux (`systemd --user`), macOS (launchd LaunchAgent) and Windows (Task Scheduler) exist today; `serviceBackend` throws `UnsupportedPlatformError` for any other platform.

```ts
import {
  serviceBackend,
  isSupervised,
  restartSelf,
  waitForPredecessor,
} from 'loopzero-host/service'

const backend = serviceBackend() // linux -> systemd
await backend.install({
  label: 'my-agent',
  command: '/usr/bin/node',
  args: ['/srv/my-agent/dist/main.js'],
  env: { MY_AGENT_CONFIG: '/home/me/.config/my-agent.json' },
  workingDirectory: '/srv/my-agent',
}) // writes ~/.config/systemd/user/my-agent.service, then daemon-reload, enable --now, restart
console.log(await backend.status('my-agent')) // 'running' | 'stopped' | 'not-installed' | 'unknown'
```

- `install` writes the unit atomically. If a `systemctl` step fails it throws `ServiceCommandError` (with `command` and `exitCode`), puts the previous unit back (or removes the file on a first install) and runs `daemon-reload`.
- A value the unit cannot hold (a line break, a bad label) throws `ServiceDefinitionError` naming the field, never the value. `%` is doubled everywhere and `$` in `ExecStart=`, per systemd.syntax(7).
- macOS: `serviceBackend('darwin', { uid: process.getuid(), logFile })` writes `~/Library/LaunchAgents/<label>.plist` and runs `launchctl bootout` (a missing service is no error) then `launchctl bootstrap gui/<uid>`. `install` without `uid` throws `ServiceDefinitionError`. stdout and stderr go to `logFile`, default `~/Library/Logs/<label>.log`. A failing `bootstrap` removes the plist and throws `ServiceCommandError`. `KeepAlive` restarts the agent only after a non-zero exit, so `restartSelf` (exit code 75) restarts it and a clean stop stays stopped. `uninstall` keeps the plist when `bootout` fails and `launchctl print` does not say the service is absent (exit 113). `restart` runs `launchctl kickstart -k gui/<uid>/<label>`. `launchdPlist(spec, { logFile })` returns the XML-escaped plist text.
- The unit stops at logout unless lingering is on: run `loginctl enable-linger <user>` to keep it running.

### Windows (Task Scheduler)

`serviceBackend('win32')` registers a logon-triggered scheduled task named by `label` (least privilege, no time limit, restart after failure every minute) from a UTF-16 XML file kept in a fresh private temporary directory and removed afterwards. `scheduledTaskXml(spec, { user })` returns the definition.

`daemonCommands(backend, { stdout, stderr, env, runner?, prefix? })` gives `install`, `uninstall`, `status`, `restart` and `logs` over a backend, for values the app already parsed (argv parsing stays in the app). `install(target)` takes `{ label, command, args, env?, workingDirectory?, description?, entryArgs? }`; on Windows the task carries no environment, so `entryArgs()` (such as `instanceConfig.entryArgs`) is appended to `args` and `env` is not passed (a non-empty `env` without `entryArgs` throws `ServiceDefinitionError`). On Linux `install` prints a `loginctl enable-linger` notice when `lingerEnabled(user, runner?)` answers `false`. `status` resolves 0 when running and 3 otherwise. Backend failures throw; the commands resolve the exit code.

- **A task carries no environment.** `install` with a non-empty `spec.env` throws `ServiceDefinitionError`: pass the values as `args` instead. Every argument is quoted per the `CommandLineToArgvW` rules.
- The task runs as `USERDOMAIN\USERNAME` from `options.env`; without `USERNAME`, `install` throws `ServiceDefinitionError`. `command` and `workingDirectory` must be Windows absolute paths.
- A failing `/Create` or `/Run` deletes the task and throws `ServiceCommandError`.
- State is read through `Get-ScheduledTask` (`schtasks` output is localised). `uninstall` stops the task's process tree, then deletes the task; a failed `/Delete` counts as success only when PowerShell confirms the task is absent. `definitionPath` returns the task name.

Restart from inside the app:

```ts
await waitForPredecessor(process.env) // first thing in a successor: waits for the old pid to exit
// later, when a setting that needs a restart changes:
const next = await restartSelf({ startEnv: originalEnv })
if (next.kind === 'exit') process.exit(next.code) // 75: the supervisor starts the app again
```

`isSupervised` is true for `INVOCATION_ID` on Linux and for `XPC_SERVICE_NAME` other than `0` on macOS. Otherwise `restartSelf` spawns a detached successor (it gets `LOOPZERO_HOST_RESTART_AFTER_PID`) and resolves with its pid. `restartSelf` is asynchronous because Node reports a failed spawn through the child's `error` event after `spawn` returns: it rejects with a `RestartError` whose `cause` is that actual error (or the error `spawn` threw). On a platform other than Linux or macOS it rejects with `UnsupportedPlatformError`.

## `loopzero-host/backup`

Back up and restore named directories of an agent app. Needs `loopzero-sdk` (peer) for the atomic manifest write; SQLite databases need Node 22.16 or later.

```ts
import { backup, restore, BackupError } from 'loopzero-host/backup'

const roots = { state: '/srv/app/state', workspace: '/srv/app/workspace' } // names: [a-z0-9-]+, absolute paths

await backup({
  roots,
  out: '/srv/backups/2026-11-19', // must be absent or empty, and not overlap a root
  exclude: (root, relativePath) => root === 'state' && relativePath === 'import', // e.g. credentials
  lock: async () => {
    const release = await takeMyLock()
    return async () => release() // acquired before the first read, released after success or failure
  },
})

await restore({ from: '/srv/backups/2026-11-19', roots })
```

- Restoring to a different project path: pass `transform: rehomeTranscripts({ root: 'state', projectsDir: '.app/projects', from: oldPath, to: newPath })` so the SDK's `projects/<encoded path>/` transcripts move under the new path's name and sessions resume there. Name the root and the `projects` directory your app uses.
- Each root is copied to `<out>/<name>`; `manifest.json` (path, sha256, size per file) is written last, atomically. Directories are 0700 and files 0600.
- A symbolic link in a root makes `backup` reject with a `BackupError` naming it. A failed backup removes its output.
- A root that is itself a symbolic link is rejected too. Backups are portable between POSIX systems; a file name holding a backslash (legal on POSIX only) cannot be restored on Windows, where `restore` refuses it.
- SQLite files (found by header) are snapshotted with the `node:sqlite` backup API, without their `-wal`, `-shm` and `-journal` files.
- `restore` checks every file against the manifest before writing, refuses manifest paths that leave their root, stages each root beside its target, checks the bytes again, then renames into place. An existing target is kept aside and put back if a later root fails to place.
- `restore({ ..., transform })` maps each archived path (relative to its root, `/`-separated, with the root name as the second argument) to the path written below that root's target, e.g. to re-key a directory that encodes an absolute path. A result that is empty, absolute, holds `..` or a backslash, or that two files share, rejects before anything is written.
- The lock protects cooperating writers only; the renames of several roots are not crash-atomic.

### Storage locations

Keep backups in named places, optionally encrypted at rest with AES-256-GCM.

```ts
import { createStorageRegistry } from 'loopzero-host/backup'

const storage = createStorageRegistry({
  file: '/srv/app/config/storage.json',
  defaultRoot: '/srv/app/backups',
})
await storage.init('offsite', { root: '/mnt/shared/backups', encrypted: true }) // names: [A-Za-z0-9][A-Za-z0-9_-]{0,63}
const archive = await storage.store('offsite', '/srv/backups/2026-11-19') // verifies the manifest first
await storage.fetchLatest('offsite', '/srv/restore-from') // into must be absent or empty; then `restore`
await storage.test('offsite') // writes, reads back, decrypts and removes a probe
```

- **The key lives in the registry file** (`file`, mode 0600, written atomically) as base64, next to the location it belongs to. Lose that file and an encrypted archive cannot be opened; copy it somewhere safe. No error or returned value holds it.
- An encrypted entry with no valid key makes `store`, `fetchLatest` and `test` fail with `BackupError`; plaintext is never used instead.
- An archive is one file (`backup-<time>-<id>.tcbk`, 0600): `TCBK`, a version byte, a mode byte, then a length-prefixed stream of directories and files, read and written through streams so memory does not grow with the backup. A wrong key, a changed byte or a foreign file rejects with `BackupError`.
- `fetchLatest` unpacks into a private staging directory beside `into`, checks the manifest, then renames it into place; on any failure nothing is left behind. Entries that are absolute, hold `..` or a backslash, or are repeated are refused.
- `test` reports `sizeBytes` (the archives held) and `freeBytes` when the file system tells.
- **Earlier LoopClaw data.** A registry written as a flat `{ "<name>": { root, encrypted, key } }` (hex key) is read as is and rewritten in the current format at the next `init`. `fetchLatest` and `test` also read local `backup-<time>.tcb` archives (base64 JSON, `TCBK1` encryption), and pick the newest archive across both formats; `store` always writes `.tcbk`.
- **Timeout.** A remote request is abandoned after 60 s of silence (`createStorageRegistry({ ..., timeoutMs })`), body included.
- **Manifest-last directory transfer.** `uploadDirectory(dir, url, { token, timeoutMs })` and `downloadDirectory(dir, url, ...)` move a backup directory file by file to an HTTPS object directory, the manifest last, with no listing endpoint (`If-None-Match: *`, redirects refused, each request bounded by `timeoutMs`, default 60 s).
- **HTTPS location.** `init('cloud', { root: 'https://host/dir', encrypted, token })` stores archives on a server instead of a directory (`createStorageRegistry({ ..., ca })` adds trusted PEM authorities for a private server). `token` is sent as `Authorization: Bearer` and kept in the registry file only; `list` and errors omit it. The server holds objects at `<url>/<name>`: `PUT` with `If-None-Match: *` (answer 412 for an existing name), `GET`, and `GET <url>/` returning `{"names": [...]}`. `store` uploads `backup-….tcbk` first and `backup-….tcbk.manifest.json` (the manifest) last; only an archive with that marker is a backup, so an interrupted upload is never fetched. `test` checks the listing only (`sizeBytes` is 0).
- Registry updates are not locked across processes.

## `createAppHost` (`loopzero-host/app-host`)

Starts an app's services in order, stops them in reverse, and does it once however the app ends: a failed start, `close()` or SIGINT/SIGTERM.

```ts
import { createAppHost } from 'loopzero-host/app-host'

const host = createAppHost({
  signals: process,
  exit: (code) => process.exit(code),
  onError: (step, error) => console.error(step, error),
  stopTimeoutMs: 10_000,
})
const store = host.service(
  'store',
  () => openStore(),
  (s) => s.close(),
)
const server = host.service(
  'server',
  () => listen(store()),
  (s) => s.close(),
)
await host.start() // a failure stops the started services in reverse, then rejects with AppHostStartError
// later: const result = await host.close() // { ok: true } or { ok: false, failed, timedOut }
```

- `service(name, start, stop?)` registers a service; start order is registration order. The returned getter gives the started value and throws before the service has started. Registering after `start()` throws.
- `start()` rejects with `AppHostStartError` (`step`, `cause`, `rollbackFailures`). Calling it twice returns the same promise.
- `close()` stops the started services in reverse, once; later calls return the same promise. A stop that throws is reported through `onError` and the remaining stops still run. One watchdog (`stopTimeoutMs`) covers the whole teardown; stops still pending then are listed in `timedOut` and not run. A `close()` during `start()` waits for the start to settle and stops what started.
- With `signals`, the first SIGINT or SIGTERM runs `close()`, then `exit(0)`, or `exit(1)` if a step failed or timed out. A second signal goes to `onError` and is ignored. Listeners are removed when the teardown ends.

Use `createAppHost` for a supervised service (systemd, a container), where a clean stop exits 0. For a terminal session (Ctrl-C, exit code 130) keep using `createShutdown` from `loopzero-agents/commands`. `loopzero-host` does not import `loopzero-agents`.

## `createWebChat` (`loopzero-host/web-chat`)

A chat page the process serves by itself. There is no bundle to build and no package to add: the page is plain HTML, CSS and JavaScript held inside this one.

```ts
import { createWebChat } from 'loopzero-host/web-chat'

const chat = createWebChat({
  token: process.env.WEBCHAT_TOKEN, // at least 16 characters
  title: 'Ada',
  reply: async (message, chatId, signal) => {
    const run = await (await agentFor(chatId)).send(message)
    return (await run.wait()).result ?? ''
  },
  onError: (error) => console.error(error),
})
const { port, close } = await chat.listen(8787) // 127.0.0.1 unless you pass a host
```

`reply` returns the whole answer or an async iterable of its pieces, which the page shows as they arrive. `chatId` names the conversation of one browser tab, and `signal` aborts when the browser goes away. `handle(request)` answers a web `Request` when you already run a server.

| Request | Answer |
|---|---|
| `GET /`, `/app.js`, `/app.css` | the page, with a policy that loads nothing from elsewhere and refuses framing |
| `POST /chat` with `{ "message", "chatId" }` and `Authorization: Bearer <token>` | the answer as `text/plain`, streamed |
| a missing or wrong token | 401, before `reply` runs |
| a body over `maxBodyBytes` (default 65536) | 413 |
| a body that is not that JSON, or a chat id outside `[A-Za-z0-9._:-]` and 128 characters | 400 |

The token is never in the page. A person types it, or opens `http://host:port/#token=<token>`: a browser keeps what follows the `#` to itself, and the page stores it for the tab and clears the address bar. An error `reply` throws goes to `onError`; the browser gets a fixed sentence and never the error's text.

## `operatorConsoleMethods` (`loopzero-host/operator-console`)

The server side of an operator console. Give the methods to `createAdminRpc` beside your own, so
every read and write of the console sits behind the admin RPC's bearer token.

```ts
import { createAdminRpc } from 'loopzero-host/admin-rpc'
import { createLogTail, createUsageTally, operatorConsoleMethods } from 'loopzero-host/operator-console'

const logs = createLogTail({ capacity: 1000 })
const usage = createUsageTally()
const rpc = createAdminRpc({
  token: process.env.CONTROL_TOKEN,
  methods: {
    ...myMethods,
    ...operatorConsoleMethods({ logs, usage, sessions: listStoredSessions, approvals: standingApprovals }),
  },
})
logs.write(maskedLine) // mask secrets first: the tail keeps what it is given
usage.record({ surface: 'webchat', model: 'openrouter/x', inputTokens: 10, outputTokens: 4, costUsd: 0.001 })
```

| Method | Params | Answer |
|---|---|---|
| `logs.tail` | `{ cursor?, limit? }` | `{ cursor, lines, truncated }`; pass `cursor` back to read only newer lines |
| `sessions.usage` | none | `{ since, totals, bySurface, byModel }`, unpriced turns counted apart from the cost |
| `sessions.list` | `{ limit? }` (1 to 1000, default 100) | `{ count, sessions: [{ id, modifiedAt }] }` |
| `exec.approvals.get` | none | `{ approvals: [{ command, grantedAt, expiresAt? }] }` |
| `exec.approvals.revoke` | `{ command }` | `{ command, revoked: true }`, or `NOT_FOUND` |

| `sessions.patch` | `{ id, title?, archived?, thinking? }` | `{ session }`; titles and archive flags need `sessionLabels`, the level `sessionThinking` |
| `exec.approvals.history` | `{ limit? }` | `{ count, decisions: [{ at, tool, command?, allowed, decidedBy, reason }] }` |
| `config.get` | none | `{ file?, entries: [{ key, value?, secret, set, applies, channel? }] }`; a secret never carries `value` |
| `config.set` | `{ key, value }` (`null` unsets) | refused for a secret, an unknown key or an entry whose `applies` is `restart` |
| `secrets.list` | none | `{ secrets: [{ name, present }] }` |
| `models.list`, `extensions.list`, `update.status`, `memory.status` | none | what the app's source returns; with `extensionSwitches`, every `extensions.list` entry carries `enabled` |
| `skills.update`, `plugins.setEnabled`, `mcp.servers.setEnabled` | `{ skillKey, enabled }`, `{ pluginId, enabled }`, `{ server, enabled }` | `{ ok, <name>, enabled, restartRequired: false, entry }`, or `NOT_FOUND` for a name `extensions` does not list; need `extensionSwitches` |
| `channels.login.code` | `{ channel }` | `{ channel, code: { text, issuedAt } \| null }` |

`sessions.list` also takes `includeArchived` and hides archived sessions without it. Keep titles
and archive flags with `openSessionLabels(file)` from `loopzero-host/sessions`, and write one
setting of an instance config file with `config.setEntry(path, key, value)`, which keeps the
file's other lines, comments and includes.

Keep the switches with `openExtensionSwitches(file)`: the names turned off for each kind, in one
0600 file. Every read checks whether the file was saved since, so the agent factories of the same
app, or of another process, see a switch as soon as it is written. Give it to
`operatorConsoleMethods` as `extensionSwitches` beside `extensions`, and read `disabled(kind)` where
the app builds a turn.

A source left out leaves its methods out. Bad params answer `INVALID_REQUEST`. The names follow
OpenClaw's Gateway methods; `logs.tail` reads memory, not a file, so its answer has no `file`.

## `createModelConnection` (`loopzero-host/model-connection`)

The owner of a self-hosted app connects its model on a screen: a ChatGPT sign-in by device code, or a
pasted key from OpenRouter, OpenAI or Anthropic. A key is kept only after a model answers with it.
Needs `loopzero-agents` next to it.

```ts
import { createModelConnection } from 'loopzero-host/model-connection'

const connection = createModelConnection({
  dir: '.data',
  fallbackModel: () => process.env.LLM_MODEL,
})

await connection.saveKey(pasted) // undefined, or { code: 'no_credit', message: '...' }
await connection.startChatGptSignIn()
await connection.view() // { model, models, chatgpt, signIn: { url, userCode }, problem }
await connection.current() // the model to run on, or undefined until one is connected
```

`view()` never carries a key or a token. The key is written to `<dir>/model/key.json` with mode 0600
and put in the variable the SDK reads. The ChatGPT sign-in is kept where `loopzero auth login` keeps it.

`confinedAccess(model)` gives a program in a container a stand-in key and the rules for the egress
proxy of `loopzero-sdk/sandbox`. The proxy puts the real key in, and lets only requests for an answer
pass:

```ts
const { key, provider, rules } = connection.confinedAccess(model)
await jobs.run({ ...job, agent: { ...agent, credentials: rules } })
```

## `createWebPush` (`loopzero-host/web-push`)

Web Push from the server to a browser that has no page of yours open. Messages are encrypted as
RFC 8291 specifies (`aes128gcm`, a fresh key and salt per message) and every request carries a
VAPID JWT (RFC 8292), all with `node:crypto`: the package adds no dependency.

```ts
import { createAdminRpc } from 'loopzero-host/admin-rpc'
import { createWebPush, webPushMethods, webPushServiceWorker } from 'loopzero-host/web-push'

const push = createWebPush({
  keyFile: `${stateDir}/web-push-vapid.json`,
  subscriptionsFile: `${stateDir}/web-push-subscriptions.json`,
  subject: 'mailto:ops@example.com',
  categories: ['approvals', 'pairing'],
})
const rpc = createAdminRpc({ token, methods: { ...myMethods, ...webPushMethods(push, { test: { title: 'Test' } }) } })
// Serve webPushServiceWorker({ defaultTitle: 'My app' }) as text/javascript, then:
await push.send(
  { title: 'Approval requested', body: 'Open the console.', tag: 'approval-42', url: '/console#approvals' },
  { category: 'approvals', ttlSeconds: 120, urgency: 'high' },
)
```

The VAPID key pair is made on first use and kept in `keyFile` with mode 0600. The private key
never leaves that file: `openVapidIdentity` returns the public key and a function that signs, and
no method answers with more. Subscriptions are kept in `subscriptionsFile`, 0600, one per endpoint.
An endpoint must be an `https:` URL, `p256dh` a point on P-256 and `auth` 16 bytes; anything else
is refused before it is stored.

`send` encrypts for each browser that chose the category and posts to its push service:

| The push service answers | `send` does |
|---|---|
| 2xx | `delivered` |
| 404 or 410 | removes the subscription, `expired` |
| 429, 5xx, or no answer | waits and tries again, up to 3 tries: `Retry-After` when given, else 1 s then 2 s; it gives up once a wait would outlive the message's TTL |
| any other status | `failed`, the subscription kept |

A message's JSON must fit one push record (`MAX_WEB_PUSH_PLAINTEXT_BYTES`, 3993 bytes), or `send`
throws `payload_too_large` before anything is sent. The `Topic` header defaults to a hash of the
tag, so a push service replaces an undelivered message with a newer one of the same tag.

| Method | Params | Answer |
|---|---|---|
| `push.web.vapidPublicKey` | none | `{ vapidPublicKey }` |
| `push.web.subscribe` | `{ endpoint, keys: { p256dh, auth }, label?, categories? }` | `{ subscriptionId, categories }`; a bad subscription is `INVALID_REQUEST` |
| `push.web.unsubscribe` | `{ endpoint }` | `{ removed }` |
| `push.web.status` | `{ endpoint? }` | `{ subscribed, count, categories, subscription? }` |
| `push.web.preferences.get`, `.set` | `{ endpoint }`, `{ endpoint, categories }` | `{ categories }`, or `NOT_FOUND` |
| `push.web.test` | `{ endpoint? }` | `{ results }`, one browser or every one, whatever its categories |

No answer carries an endpoint or a subscription key. The service worker shows the title, body and
tag of each push. A click focuses an open page in its scope and leads it to the message's `url`,
or opens one; a `url` outside the worker's origin and scope leads to the scope. Serve the worker
from inside the page's directory, or send `Service-Worker-Allowed` to widen its scope.
`decryptWebPushPayload` is the receiving side, for a test push service that holds the browser's
private key.

## `createChannelAssistant` (`loopzero-host/channel-assistant`)

Turns channels, an agent factory and an access policy into a running chat assistant. Needs the optional peer `loopzero-gateway`. The host does not import `loopzero-gateway-agent`: with owned sessions, pass `replyHandler` (or `handler`) yourself.

```ts
const assistant = createChannelAssistant({
  channels: [{ platform: 'telegram', build: () => adapter, descriptor }],
  sessions: { agent: ({ key, agentId, context }) => buildAgent(key) }, // feeds Agent.sessionPool; or `{ pool }` with your own `handler`
  access: { owners, dm: 'pairing', pairing, isAuthenticated }, // or `accessHook`; exactly one is required
  preHooks: [emailHook], // before the access policy
  hooks: [appHook], // after the access policy, before `help`
  help: helpHook,
  replyHandler: ({ agentFor, secrets }) =>
    createAgentHandler({ agentFor, secrets, decorateReply, onTurnEnd }), // createAgentHandler is from `loopzero-gateway-agent`
  maskStreams: [process.stdout, process.stderr], // masked with `secrets`; `assistant.flushMask()` on exit
  transcripts: { start: (heldIds) => startSweeper(heldIds) },
  services: [{ name: 'control-plane', start, stop }], // after the channels, stopped first
  events: { agent: () => toolLessAgent() }, // assistant.withEventAgent(work)
  secrets: [token], // masked in every reply and written line
})
await assistant.start() // `background: true` returns before the platforms connect
assistant.router // webhook routes
await assistant.close() // channels stop, then session agents are disposed; once
```

Hook order is `preHooks`, access policy, `hooks`, `help`. An assistant with no access policy is refused; to serve everyone, say `access: { dm: 'open', owners: new Set(), isAuthenticated: () => false }`. `close()` stops the services, the channels, the sweeper, then the sessions.

### Pairing per bot account (`loopzero-host/channel-access`)

`openAccountPairingStore({ dir })` reads and writes `<dir>/pairing.json`, the same file `createFilePairingStore` from `loopzero-gateway` keeps. A sender in its `paired` list is admitted on every bot account; a pairing made through this store goes under `accounts.<account>` and admits the sender on that account only. Pass the store as `pairing` to `createChannelAccessHook`: it issues each code through `forAccount(account)`, so approving the code pairs the sender on the account the code was sent from.

```ts
const pairing = openAccountPairingStore({ dir: stateDir })
await pairing.pair('slack', 'U123', 'work') // false when already paired there
await pairing.unpair('slack', 'U123', 'work') // { removed, removedEvery }
pairing.paired('slack', 'work') // { every: [...], own: [...] }
```

Removing a pairing on the default account also removes the entry admitted on every account. The file is written atomically with mode 0600. A file that cannot be read or parsed, or an account id that is not lowercase letters, digits and single underscores, fails with `PairingStoreError` (`unreadable`, `malformed`, `invalid_account`).

### Sender names and trajectory files (`loopzero-host/chat-commands`)

`platformUserLookupOf(platform, adapter)` returns a lookup for a sender's display name through the adapter's own client: Slack `users.info`, Discord `users.fetch` and Telegram `getChat`. Other platforms return `undefined`. `resolveSenderNames({ platform, senderIds, lookup, seen })` asks that lookup for each sender (at most `maxLookups`, 50 by default) and uses the names seen in messages when there is no lookup or a lookup fails. It never rejects, and `source` says whether the names came from the platform or from the messages seen.

`exportConversationTrajectory` writes, beside `events.jsonl`, `artifacts.json` (the last turn's assistant texts, final prompt, tool metas and last tool error) and `prompts.json` (the system prompt and every submitted prompt), in the shape of OpenClaw's trajectory export. Both pass through `redact`, and `manifest.json` lists them under `supplementalFiles`.

## `applyOutboundProxy` and `validateProxy`

```ts
import { applyOutboundProxy, validateProxy } from 'loopzero-host'

const { installed } = applyOutboundProxy(process.env, { variable: 'APP_PROXY' })
const check = await validateProxy(process.env.APP_PROXY!, {
  target: 'api.openai.com:443',
  timeoutMs: 5000,
})
if (!check.ok) console.error(check.reason, check.message) // 'connect_refused' | 'timeout' | 'connection_error' | 'invalid_proxy_url'
```

- `applyOutboundProxy` installs an undici `ProxyAgent` as the **process-wide** global dispatcher when the variable is set, so every `fetch` in the process goes through the proxy. With it unset or blank nothing is installed (`installed: false`).
- `validateProxy` sends a CONNECT for `target` (`host:port`) to an `http:` or `https:` proxy and returns `{ ok: true, statusCode }` or a typed failure. `timeoutMs` defaults to 5000. Credentials in the URL are sent as basic auth and never appear in messages.

## `teeOutput`

`teeOutput({ file, maxBytes, keep, streams? })` mirrors this process's stdout and stderr (or `streams`) into a 0600 file that never grows past `maxBytes`, keeping `keep` rotated files (`file.1` newest). It returns an uninstall function that restores the streams. It throws if the file cannot be opened.

## `announceService` (`loopzero-host/discovery`)

Announces a running service on the local network (DNS-SD) through a publisher you inject; the package has no multicast dependency.

```ts
import { announceService } from 'loopzero-host/discovery'

const announcement = announceService({
  type: 'myagent',
  name: 'My agent',
  port: 8080,
  txt: { path: '/api' },
  host,
  publisher,
})
// announcement.announced is false (reason 'loopback') when host is loopback
await announcement.stop()
```

- `publisher` is `{ publish({ name, type, port, txt }), unpublishAll(): Promise<void>, destroy(): Promise<void>, onError?(listener): () => void }`. `loopzero-host/discovery-bonjour` exports `createBonjourPublisher({ onError?, interface?, ip? })`, an adapter over `bonjour-service`, an optional peer dependency pinned to `1.4.4`. It reports socket, answer-path, send and name-conflict errors as `DiscoveryError` instead of letting the library exit the process.
- `onError` (optional) is called once, after the announcement has stopped, for the first error a publisher with `onError` reports after `publish`. You create it, so a loopback `host` avoids using it but not building it.
- A loopback `host` (`localhost`, `::1`, `127.0.0.0/8`) announces nothing; the result has `announced: false` and `reason: 'loopback'`.
- `name` is trimmed to 63 UTF-8 bytes (RFC 6763) on a character boundary; the result's `name` is what was published.
- `stop()` calls `unpublishAll` then `destroy`, each waited for at most one second, so it resolves within about two seconds even if the publisher never answers. It is idempotent and never rejects.

## `loopzero-host/remote-access`

Puts a [`loopzero-remote`](../remote/README.md) tunnel in front of an app's own `http.Server`, so a
device admitted by invite reaches the app by key, with no open port. It needs the optional peer
`loopzero-remote`.

- `remoteIngress` turns each tunnel stream into a connection on your server, labelled
  `remote:<member id>`; `isRemotePeer`, `isLocalPeer` and `remoteMemberIdOf` read that label, so a
  route can tell tunnel traffic from local traffic.
- `remoteRoleGrant(role)` says what a role may do (`DEFAULT_REMOTE_ROLES`: `operator`, `guest`,
  `node`). `assertGuestSandbox` throws `RemoteGuestSandboxUnavailableError` when a guest would run
  without a `docker` or `podman` backend (`CONTAINER_SANDBOX_BACKENDS`); a guest is never run on the
  host instead.
- `remoteAccessAdminRoute` is the owner's route to invite, approve, deny, remove, rebind and unlink.
  Rebind and unlink are refused unless the request comes from the machine itself.
- `viewer` is a read-only role, enforced on the server: `remoteReadOnlyGuard` lets only `GET`,
  `HEAD` and `OPTIONS` (`READ_ONLY_METHODS`) through from a viewer, `assertRemoteWrite` throws
  `RemoteReadOnlyError` for any write, and the admin route answers 403 `read_only` to a viewer even
  with the owner's token. `createConversationFeed` and `remoteWatchRoute` serve the shared
  conversation to watch (a page, server-sent events and JSON), without approval callback URLs.

## License

Apache-2.0

## Browser (`loopzero-host/browser`)

`browserMcpServer(options)` returns a stdio MCP server config for a Playwright MCP browser an agent can drive (`browser_navigate`, `browser_snapshot`, ...). The server runs behind a filtering proxy:

- `browser_run_code_unsafe` (it runs model-written JavaScript in the server process) is **always** left out of `tools/list` and refused on `tools/call`; `deny: ['tool', ...]` adds more tools.
- The server's working directory and `--output-dir` are `outputDir`, an absolute directory you own (its contents stay after exit). Without it, a fresh temporary directory is used and removed on exit. The `roots` capability and `PLAYWRIGHT_MCP_*` variables are stripped so neither widens the file root.
- Page snapshots are inlined into tool results; JSON-RPC batches are refused; calls run one at a time.

```ts
import { browserMcpServer, createSharedBrowser } from 'loopzero-host/browser'

// A fresh headless Chromium per session.
const isolated = browserMcpServer({ mode: 'isolated', outputDir: '/var/app/browser-out' })

// One persistent Chromium shared by many sessions; each session works in a tab of its own, or with
// `tab: 'last'` goes on in the tab opened last.
const shared = createSharedBrowser('/var/app/browser-profile')
const cdpEndpoint = await shared.start()
const attached = browserMcpServer({ mode: 'shared', cdpEndpoint })
// ... when the app stops:
await shared.close()
```

`startBrowserScreencast(connection, options)` shows a tab while the agent works in it, and lets a person take over for a captcha or a login. It uses the CDP endpoint you already have, so it needs no container:

```ts
import { startBrowserScreencast } from 'loopzero-host/browser'

const cast = await startBrowserScreencast(await shared.connect(), { control: true })
for await (const { data, metadata } of cast) show(data, metadata) // JPEG bytes
```

From another handler, `await cast.input({ type: 'mouse', action: 'down', x, y })` replays an event in the tab. `x` and `y` are in the space of `metadata.deviceWidth` by `metadata.deviceHeight`, not of the picture, which may be scaled down. Without `control` the viewer can only watch. Chromium sends a picture when the page changes, and waits for yours to be used before it sends more. `listBrowserTabs(connection)` gives the `targetId` of each tab. Authenticate whoever you send the pictures to: they see what the agent sees.

### Reading a table without a model

`readBrowserPage(answer)` takes the text a browser tool answered and gives `{ url, text, rows }`, where `rows` holds the cells of every table row. Hand it to code that counts or adds up: a model that copies rows by hand loses some.

### Holding what a page sends

`startBrowserGate(connection, options)` keeps the requests that may change something on a server in the browser until your code lets them go. It works below the page, so an agent that clicks a button, submits a form or runs its own JavaScript meets the same gate:

```ts
import { startBrowserGate } from 'loopzero-host/browser'

const gate = await startBrowserGate(connection, {
  onRequest: async (request) => {
    // { method: 'POST', url: 'https://shop.example/orders', body: 'item=3', pageUrl, ... }
    if (await askTheOwner(request)) await request.send()
    else await request.drop()
  },
  liveHosts: ['chat.example.com'],
})
```

- Held by default: every method other than `GET`, `HEAD` and `OPTIONS`, and a `GET` whose address names an action, such as `/items/3/delete`. `holds` replaces that rule.
- `send()` lets a request go once and resolves to `{ sent, status }`; `sent` is `false` when the page had given it up.
- What goes over a WebSocket cannot be held, so a page gets one only to a host in `liveHosts`. WebTransport and WebRTC are taken out of the pages.
- When the process that holds the gate dies, Chromium sends what was waiting. Use a browser that ends with it: `startSandboxBrowserObserver` in `loopzero-agents` gives `cdp.lifelineHeaders` for that.
- An agent that can run programs next to the browser goes around the gate.

### Asking a person (`loopzero-host/browser-approvals`)

`createBrowserApprovals` puts a person behind that gate. It asks only about what the agent did, keeps a
request the page repeats from asking twice, and tells the model how each one ended:

```ts
import { createBrowserApprovals } from 'loopzero-host/browser-approvals'

const approvals = createBrowserApprovals({
  rules: { read: readRules, write: writeRules }, // { allow: string[], live: string[] }
  record: async (request) => {
    await notify(`Send this? ${request.what}`)
    return { settle: (send) => keepDecision(request.id, send) }
  },
})
const gate = await startBrowserGate(connection, await approvals.gateOptions())
approvals.attach(gate)

// Around each tool of the browser:
const problem = approvals.beforeTool(args) // a reason not to run it, or undefined
const outcomes = await approvals.afterTool() // waits for the person

// From the screen:
approvals.requests() // [{ id, what: 'POST shop.example/orders', url, pageUrl, content }]
await approvals.answer(id, { send: true, always: false })
```

What a page sends by itself, outside a tool call, is dropped and listed in `stopped()`, and `allow(what)`
lets it out from then on. Call `newTurn()` when the person asks for something new, so that what they
refused before can be asked again.

It needs a Chromium headless shell (`npx playwright-core install chromium-headless-shell`). This is Playwright's output-directory control plus a proxy, not an operating-system sandbox: tools such as `browser_evaluate` still run page-side JavaScript and the browser reaches the network.
