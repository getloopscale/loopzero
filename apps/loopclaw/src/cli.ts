#!/usr/bin/env node
import './runtime.js'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Writable } from 'node:stream'

import { exitAfterFlush } from 'loopzero-agents/commands'
import type { DockerRunner } from 'loopzero-agents/sandbox'
import {
  SkillsRegistryError,
  buildSkillPackage,
  downloadSkill,
  installSkill,
  publishSkill,
  searchSkills,
} from 'loopzero-skills-registry'
import { isSea } from 'node:sea'
import { fileURLToPath } from 'node:url'

import {
  backupInstance,
  BackupRefusal,
  restoreInstance,
  uploadBackup,
  downloadBackup,
} from './backup/backup.js'
import { BackupError, createStorageRegistry, type StorageRegistry } from 'loopzero-host/backup'
import { portState, StatePortRefusal } from './state-port.js'
import type { DatabaseDeps } from './database-setting.js'
import { InstanceLockedError } from 'loopzero-sdk/persistence'
import { LoopZeroAgentError } from 'loopzero-sdk'
import { describeError, LoopClawConfigError } from './control-plane/errors.js'
import { installPlugin } from './plugins/install.js'
import { daemonInstall, type DaemonIo, daemonRestart, daemonStatus, daemonUninstall } from './daemon.js'
import { runCommand, type Runner } from './run-command.js'
import { parseCall, parseOnboard, parseUpdate, UsageError } from './cli-args.js'
import { type OnboardInput, onboard } from './onboard.js'
import { placeOutboundCall } from './voice/outbound-call.js'
import { doctor } from './ops/doctor.js'
import { healthCommand } from './ops/health.js'
import { logsCommand } from './ops/logs.js'
import { pathCommand } from './ops/workspace-path.js'
import { meetingsCommand } from './meetings/meetings.js'
import { clawsCommand } from './routing/claws.js'
import { templatesCommand } from './agent/templates-command.js'
import { proxyCommand } from './ops/proxy.js'
import { resolveInstance } from './instance.js'
import { ordersCommand } from './agent/standing-orders.js'
import { talkCommand } from './voice/talk-cli.js'
import { visitorsCommand } from './webchat/visitors.js'
import { triageCommand } from './ops/triage.js'
import { statusCommand } from './ops/status.js'
import { loginWhatsApp } from './channels/whatsapp-qr.js'
import { readControlClientSettings } from './control-client/settings.js'
import { configurationPath, loadConfiguration } from './config-file.js'
import { resolvePlatforms, whatsappSessionDir } from './channels/platforms.js'
import { auditCommand } from './ops/audit.js'
import { securityCommand } from './security-audit.js'
import { sandboxCommand } from './sandbox/sandbox-command.js'
import { update } from './update.js'
import { mintAttachGrant, writeAttachConfig } from './mcp/attach.js'
import { hooksCommand } from './agent/hooks-list.js'
import { resumeCommand, sessionsCommand } from './sessions/sessions-command.js'
import { knowledgeCommand } from './tools/knowledge-command.js'
import { researchCommand } from './tools/research-command.js'
import { serveMcpStdio } from './mcp/serve-tools.js'
import { mcpRelayCommand } from './mcp-relay/command.js'
import { loopclawVersion } from './version.js'

/**
 * The `loopclaw` command (B-374, plan D2). A second leaf entry beside `src/main.ts`: it never
 * imports the entry or the composition root, so `start` runs the built entry as a child process,
 * which loads the configuration file itself.
 */

/** SIGHUP too: the entry has its own session, so a closed terminal would otherwise orphan it. */
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
type ForwardedSignal = (typeof FORWARDED)[number]

/** Where signals arrive: the real process, or a stand-in in the tests. */
export interface SignalSource {
  on(signal: ForwardedSignal, listener: (signal: NodeJS.Signals) => void): unknown
  removeListener(signal: ForwardedSignal, listener: (signal: NodeJS.Signals) => void): unknown
}

export interface CliIo extends DaemonIo {
  readonly stdin: OnboardInput
  readonly stdout: Writable
  readonly stderr: Writable
  readonly isTTY: boolean
  readonly signals: SignalSource
  /** Runs `systemctl`, `loginctl` and `git` for `daemon` and `update`. */
  readonly runner: Runner
  /** The HTTP client `call` uses; the global `fetch` when absent. */
  readonly fetch?: typeof fetch
  /** Test seam: the PostgreSQL pool `state port` talks to. */
  readonly database?: DatabaseDeps
  /** Test seam: the `docker` process `sandbox` talks to. */
  readonly docker?: DockerRunner
}

const USAGE = `usage: loopclaw <command>

  loopclaw start [--config <path>] [--profile <name>]
                            run LoopClaw in the foreground with the configuration file
  loopclaw acp [--config <path>] [--profile <name>]
                            serve the /control agent over the Agent Client Protocol on stdio, for an editor such as Zed
  loopclaw onboard [flags]  write the configuration file, asking for each setting
      --yes                 ask nothing; then --model, --api-key-env, --port and --owners are required
      --model <id>          the model, such as openrouter/google/gemini-2.5-flash-lite
      --api-key-env <NAME>  the variable that holds the model key; the key itself is never a flag
      --port <n>            the WebChat port on 127.0.0.1
      --owners <platform:id,...>
                            who owns this instance, as platform:senderId, such as telegram:12345
      --workspace <dir>     the agent's working directory, an absolute path (default under ~/.local/share)
      --force               replace a configuration file that already exists
      --install-daemon      then install and start the login service, as daemon install does
      --operator-pages      turn on the WebChat's operator pages (LOOPCLAW_ADMIN_RPC=on)
      --host-tools          give the owners a shell and file tools, confined by bubblewrap (LOOPCLAW_HOST_TOOLS=on)
  loopclaw daemon install   run LoopClaw as a login service, started now and at login:
                            a systemd user unit, a launchd agent or a Task Scheduler task
  loopclaw daemon uninstall stop and remove that service
  loopclaw daemon status    exit 0 when the service is running, 3 otherwise
  loopclaw daemon restart   restart the installed service
  loopclaw update [--channel stable|dev]
                            fetch and fast-forward the checkout on its channel, rebuild, restart
  loopclaw security audit [--fix]
                            report risky configuration; --fix narrows file permissions; exit 3 while findings remain
  loopclaw audit [--run <id>]
                            the exec decision ledger: each command, whether it ran, who approved it and when; exit 1 when empty
  loopclaw doctor [--fix] [--offline]
                            check the configuration, the model key at the provider and the running instance
                            (--offline: the configuration only; --fix: file modes, missing state directory);
                            exit 3 on a failed check, never printing a value
  loopclaw status           the instance, its model and channels, whether an instance answers on LOOPCLAW_PORT, and whether the service runs; exit 3 when neither does
  loopclaw channels         each chat platform: configured, or the variables it still needs; exit 3 when none is configured
  loopclaw triage [--out <dir>]
                            write a sanitized diagnostics archive (.tar.gz) and a prompt for a coding agent; no secret value is written
  loopclaw claws add|update <dir> | remove <id> | list
                            install, replace, remove or list packaged agents (claw.json, persona files, skills)
  loopclaw templates validate <dir> | create <dir> --agent <id> [--workspace <dir>] [--accept-plugins] | list
                            check an agent template (AGENT.md) or create an agent workspace for LOOPCLAW_AGENTS from it
  loopclaw path resolve|find|validate <lzero://root/path[#fragment]> [--json] | read <lzero://...>
                | list <lzero://root[/dir]> [--json] | set <lzero://...#fragment> <value> [--dry-run]
                            read, list or edit workspace files; a Markdown section (#Rules) or JSON leaf (#a.b.0)
  loopclaw qa validate <file> | run <file> [--scenario <id>]... [--fail-fast] [--json]
                            check a scenario file, or run it on the instance's synthetic channel
  loopclaw proxy validate [--proxy-url <url>] [--target <host:port>] | start [--port <n>] | sessions
                            check the operator's HTTPS proxy is reachable; run a local capture proxy (LOOPCLAW_DEBUG_PROXY_URL routes a turn through it) and list what it saw
  loopclaw orders add <text> | list | remove <number>
                            standing orders every new chat session of the agent keeps until removed
  loopclaw visitors grant <email> --for <30m|12h|7d> [--note <text>] | revoke <email> | list
                            expiring WebChat visitor grants; enforced for trusted-proxy identities when LOOPCLAW_VISITOR_ACCESS=on;
                            with CLOUDFLARE_API_TOKEN, LOOPCLAW_CLOUDFLARE_ACCOUNT_ID, LOOPCLAW_CLOUDFLARE_ACCESS_APP_ID and
                            LOOPCLAW_VISITOR_URL also added to and removed from a Cloudflare Access email policy, with an invitation
  loopclaw logs [--lines <n>] [--file <path>] [--follow]
  loopclaw health
                            the last log lines (file, launchd log or user journal), secrets masked
  loopclaw plugins install <dir>
                            copy a plugin folder (PLUGIN.md and its entry) into LOOPCLAW_PLUGIN_WORKSPACE and trust it
  loopclaw backup <dir>     copy state and workspace; --live snapshots SQLite while running; LOOPCLAW_BACKUP_TARGET uploads offsite
  loopclaw restore <dir>    verify a backup and copy it into an empty instance
  loopclaw backup --to <name>        write the backup, encrypted when the location is, into a named storage location
  loopclaw restore --from <name>     restore the newest backup of a storage location
  loopclaw storage init <name> [--path <absolute dir>] [--no-encrypt]
  loopclaw storage list|test [<name>]  named storage locations (encrypted by default); test writes and reads back a probe
  loopclaw sandbox list | recreate (--all | --session <id>) [--force]
                            with LOOPCLAW_SANDBOX_BACKEND=docker or podman: list the sandbox containers loopclaw made; remove them so the next command starts fresh (asks before a running one without --force)
  loopclaw state port --to <postgres url> [--force]
                            copy the stores that have a schema (scheduled jobs) to PostgreSQL; refuses a target holding rows unless --force; keeps the source
  loopclaw whatsapp login   link WhatsApp Web by QR (LOOPCLAW_WHATSAPP_BACKEND=baileys; needs the baileys package installed); exit 1 if not linked
  loopclaw login [openai] [--force] | login status
                            sign in to a ChatGPT Plus/Pro plan by device code for LOOPCLAW_MODEL=openai-chatgpt/<model>;
                            status prints the stored login without a token (exit 3 when none)
  loopclaw logout           remove the stored ChatGPT login
  loopclaw talk fetch-wake-model
                            download the on-device wake model (pinned SHA-256) to LOOPCLAW_TALK_WAKE_MODEL_DIR or ~/.loopzero/talk-wake/models
  loopclaw tui [--session <id>]
                            the terminal UI on the running instance, with the token and port from the configuration file
  loopclaw mcp              serve LoopClaw's tools as an MCP server on stdin/stdout (claude mcp add loopclaw -- loopclaw mcp)
  loopclaw mcp-relay grant <name> [--tools a,b] | list | revoke <name|id> | serve --port <n> [--host <h>] | smoke
                            serve runs the hosted relay (instance token in LOOPCLAW_MCP_RELAY_TOKEN); per-client grants for remote MCP clients; grant prints the token once; default tools list_dir and read_file
  loopclaw attach [--session <id>] [--print-config]
                            launch Claude Code (claude) with a temporary MCP config for this session that expires in an hour; --print-config prints the config instead
  loopclaw resume           print the messages of the most recently updated chat session
  loopclaw import <claude-code|hermes> [--dry-run] [--source <dir>] [--project <dir>] [--home <dir>]
                            copy a Claude Code or Hermes setup into the state directory; --dry-run lists the files and writes none
  loopclaw hooks list       the project hooks in .loopzero/settings.json: event, fingerprint, approved or not approved; exit 1 when none
  loopclaw knowledge timeline <entity> | checkpoints [--limit <n>] | restore <commit>
                            an entity's facts and commitments in time order, replaced ones included; the knowledge file's Git checkpoints; put the file back as it was at one
  loopclaw research list | show <id>
                            the deep research jobs, newest first; print one's report, or its progress while it runs
  loopclaw sessions list|show <id>|export <id> [--json]
                            list the chat sessions, show one's summary, or print its messages (an id prefix is enough)
  loopclaw sessions gc [--dry-run] [--days <n>]
                            remove chat transcripts older than the retention (LOOPCLAW_TRANSCRIPT_RETENTION_DAYS, default 30); --dry-run lists them
  loopclaw sessions share <id> --to <dir> | open <id> --from <dir>
                            share a session read-only with another instance through <dir>, or open one shared with you
  loopclaw transcripts list|show <id>|export <id> [--json]
                            list the stored chat transcripts or print one's messages (an id prefix is enough)
  loopclaw meetings join <meet link> [--minutes <n>] | list | show <id>
                            join a Google Meet as a guest in headless Chrome and keep the captions as notes; list or print the notes
  loopclaw skills search <term>
                            list registry skills matching <term> (name, latest version, description) from LOOPCLAW_SKILLS_REGISTRY
  loopclaw skills install <name>[@<version>]
                            download, verify (sha256) and install a registry skill into <LOOPCLAW_WORKSPACE>/skills/<name>
  loopclaw skills publish <dir>
                            upload a skill folder (SKILL.md with name, description, version) to LOOPCLAW_SKILLS_REGISTRY with LOOPCLAW_SKILLS_TOKEN
  loopclaw devices code | pending | approve <id> | revoke <id>
                            issue a one-time setup code for worker pair, list the devices waiting, approve or revoke one
  loopclaw open [--no-browser]
                            print a link that signs a browser into the WebChat once, within five minutes, and open it
  loopclaw browsers list | approve <code> | revoke <id>
                            list the paired browsers and Telegram Mini App sessions, approve the code a browser shows, or revoke one
  loopclaw observer          with LOOPCLAW_BROWSER_OBSERVER: print a one-connection noVNC URL that shows the sandboxed browser
  loopclaw portals list | open <port> [--title <t>] [--path </p>] | open --target <name> | close <id>
                            with LOOPCLAW_PORTALS: show a local dev server in your browser; open prints a one-time sign-in link
  loopclaw infer list | model run --prompt <text> [--model <id>] | model list | embedding create --text <t>...
               | image generate --prompt <text> --output <file> | web search --query <text> [--limit <n>]
                            headless inference; prints one JSON envelope ({"version":1,"ok":...}); exit 0, 1 on failure, 2 on usage
  loopclaw id init | status | pending | members | invite --role <r> | invite --node | approve <request id> <code>
             | deny <request id> | revoke <member id> | rebind --kit-file <path> | unlink --yes
                            remote access (LOOPCLAW_REMOTE=on): create the identity, invite devices, approve the six digits they show
  loopclaw id join <link> [--label <l>] | connect | retarget <notice>
                            on a device: join an instance with an invite, open a local port to it through the tunnel, follow a rebind
  loopclaw worker pair <control url> <setup code> [--name <n>] [--inference worker|gateway] | join <invite link> [--name <n>] | run <message> | serve | status
                            pair this device as a worker; with inference worker its model calls run here and log in worker.log;
                            serve runs whole chat turns the gateway sends (LOOPCLAW_AGENT_WORKERS) on this device's model
  loopclaw call <number> --message <text>
                            place an outbound phone call through Twilio that says the message; <number> must be E.164 and listed in LOOPCLAW_VOICE_CALL_ALLOWED_NUMBERS
  loopclaw --help           this text
  loopclaw --version        print the version
`

/**
 * The entry as a child in its own process group, so a terminal's SIGINT reaches only this process,
 * which forwards it once; the exit code is the child's, or 1 with the signal named.
 */
function startChild(
  args: readonly string[],
  io: CliIo,
  entry: string = io.entry,
  env: NodeJS.ProcessEnv = io.env,
): Promise<number> {
  const child = spawn(process.execPath, [entry, ...args], { stdio: 'inherit', detached: true, env })
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal)
  }
  for (const signal of FORWARDED) io.signals.on(signal, forward)
  return new Promise<number>((resolve) => {
    const settle = (code: number): void => {
      for (const signal of FORWARDED) io.signals.removeListener(signal, forward)
      resolve(code)
    }
    child.once('error', (error) => {
      io.stderr.write(`loopclaw: cannot start ${entry}: ${describeError(error)}\n`)
      settle(1)
    })
    child.once('exit', (code, signal) => {
      if (code !== null) return settle(code)
      io.stderr.write(`loopclaw: the entry stopped on ${signal ?? 'an unknown signal'}\n`)
      settle(1)
    })
  })
}

type Command = (args: readonly string[], io: CliIo) => Promise<number>

const DAEMON_VERBS: Readonly<Record<string, (io: CliIo, runner: Runner) => Promise<number>>> = {
  install: daemonInstall,
  uninstall: daemonUninstall,
  status: daemonStatus,
  restart: daemonRestart,
}

function daemon(args: readonly string[], io: CliIo): Promise<number> {
  const [verb, ...extra] = args
  const run = verb === undefined ? undefined : DAEMON_VERBS[verb]
  if (run === undefined || extra.length > 0)
    throw new UsageError('loopclaw daemon: expected install, uninstall, status or restart')
  return run(io, io.runner)
}

/** The one directory argument of `backup` and `restore`. */
function directoryArgument(name: string, args: readonly string[]): string {
  const [dir, ...extra] = args
  if (dir === undefined || dir.startsWith('-') || extra.length > 0)
    throw new UsageError(`loopclaw ${name}: expected one directory`)
  return dir
}

/** The named storage locations of this instance: `storage.json` beside the configuration file. */
function storageRegistry(io: CliIo): StorageRegistry {
  const home = dirname(configurationPath(io.env, io.homeDir))
  return createStorageRegistry({ file: join(home, 'storage.json'), defaultRoot: join(home, 'storage') })
}

/** A scratch directory name for staging a backup on its way to or from a location. */
function scratchDir(): string {
  return join(mkdtempSync(join(tmpdir(), 'loopclaw-storage-')), 'backup')
}

/** `--to`/`--from <name>` and the rest of the arguments. */
function takeOption(flag: string, args: readonly string[]): { value?: string; rest: string[] } {
  const at = args.indexOf(flag)
  if (at < 0) return { rest: [...args] }
  const value = args[at + 1]
  if (value === undefined || value.startsWith('-'))
    throw new UsageError(`loopclaw: ${flag} expects a storage location name`)
  return { value, rest: args.filter((_, i) => i !== at && i !== at + 1) }
}

/** `backup` and `restore` (B-400 FR-008, FR-009): exit 0, or 1 with the refusal on stderr. */
function backupCommand(name: 'backup' | 'restore'): Command {
  return async (args, io) => {
    const live = name === 'backup' && args.includes('--live')
    const named = takeOption(
      name === 'backup' ? '--to' : '--from',
      live ? args.filter((arg) => arg !== '--live') : args,
    )
    const location = named.value
    const scratch = location === undefined ? undefined : scratchDir()
    if (location !== undefined && named.rest.length > 0)
      throw new UsageError(`loopclaw ${name}: expected no directory with a storage location`)
    const dir = scratch ?? directoryArgument(name, named.rest)
    try {
      if (location !== undefined) {
        if (name === 'backup') {
          const { files } = await backupInstance(io.env, dir, { homeDir: io.homeDir, live })
          const archive = await storageRegistry(io).store(location, dir)
          io.stdout.write(`loopclaw: backed up ${files.length} files to ${location} (${archive})\n`)
        } else {
          await storageRegistry(io).fetchLatest(location, dir)
          const { files } = await restoreInstance(io.env, dir, { homeDir: io.homeDir })
          io.stdout.write(`loopclaw: restored ${files.length} files from ${location}\n`)
        }
        return 0
      }
      const target = io.env.LOOPCLAW_BACKUP_TARGET
      if (name === 'restore' && target)
        await downloadBackup(dir, target, io.env.LOOPCLAW_BACKUP_TOKEN)
      const run = name === 'backup' ? backupInstance : restoreInstance
      const { files } = await run(io.env, dir, { homeDir: io.homeDir, live })
      if (name === 'backup' && target) await uploadBackup(dir, target, io.env.LOOPCLAW_BACKUP_TOKEN)
      io.stdout.write(
        `loopclaw: ${name === 'backup' ? 'backed up' : 'restored'} ${files.length} files ${name === 'backup' ? 'to' : 'from'} ${dir}\n`,
      )
      return 0
    } catch (error) {
      if (!(error instanceof BackupRefusal) && !(error instanceof BackupError) && !(error instanceof InstanceLockedError)) throw error
      io.stderr.write(`loopclaw: ${error.message}\n`)
      return 1
    } finally {
      if (scratch !== undefined) rmSync(dirname(scratch), { recursive: true, force: true })
    }
  }
}

/** `state port --to <url> [--force]`: exit 0, or 1 with the refusal on stderr. */
async function stateCommand(args: readonly string[], io: CliIo): Promise<number> {
  const [verb, ...tail] = args
  if (verb !== 'port') throw new UsageError('loopclaw state: expected port')
  const force = tail.includes('--force')
  const named = takeOption('--to', tail.filter((arg) => arg !== '--force'))
  if (named.value === undefined || named.rest.length > 0)
    throw new UsageError('loopclaw state port: expected --to <postgres url> [--force]')
  try {
    const done = await portState(io.env, io.homeDir, named.value, force, io.database)
    for (const { store, rows } of done) io.stdout.write(`loopclaw: copied ${rows} rows of ${store}\n`)
    return 0
  } catch (error) {
    if (!(error instanceof StatePortRefusal) && !(error instanceof LoopClawConfigError)) {
      const text = describeError(error)
      io.stderr.write(`loopclaw: ${text.split(named.value).join('<target>')}\n`)
      return 1
    }
    io.stderr.write(`loopclaw: ${error.message}\n`)
    return 1
  }
}

/** `storage init|list|test`: exit 0, 1 on a refusal or a failed test. */
async function storageCommand(args: readonly string[], io: CliIo): Promise<number> {
  const [verb, ...rest] = args
  const registry = storageRegistry(io)
  try {
    if (verb === 'init') {
      const encrypted = !rest.includes('--no-encrypt')
      const pathOption = takeOption(
        '--path',
        rest.filter((arg) => arg !== '--no-encrypt'),
      )
      const [name, ...extra] = pathOption.rest
      if (name === undefined || extra.length > 0)
        throw new UsageError('loopclaw storage init: expected <name> [--path <dir>] [--no-encrypt]')
      if (pathOption.value !== undefined && !isAbsolute(pathOption.value))
        throw new BackupRefusal('--path must be an absolute directory')
      const location = await registry.init(name, {
        ...(pathOption.value === undefined ? {} : { root: pathOption.value }),
        encrypted,
      })
      io.stdout.write(
        `loopclaw: storage location ${name} initialized at ${location.root}${location.encrypted ? ' (encrypted)' : ''}\n`,
      )
      return 0
    }
    if (verb === 'list' && rest.length === 0) {
      const locations = (await registry.list()).map((location) => ({
        ...location,
        state: /^https:\/\//i.test(location.root) || existsSync(location.root) ? 'ok' : 'error',
      }))
      io.stdout.write(`${JSON.stringify(locations, null, 2)}\n`)
      return 0
    }
    if (verb === 'test' && rest.length === 1 && rest[0] !== undefined) {
      const name = rest[0]
      const result = await registry.test(name)
      const encrypted = (await registry.list()).find((l) => l.name === name)?.encrypted ?? false
      io.stdout.write(
        `${JSON.stringify(
          result.ok
            ? { name, state: 'ok', encrypted, sizeBytes: result.sizeBytes, ...(result.freeBytes === undefined ? {} : { freeBytes: result.freeBytes }) }
            : { name, state: 'error', encrypted, error: result.reason },
        )}\n`,
      )
      return result.ok ? 0 : 1
    }
  } catch (error) {
    if (!(error instanceof BackupRefusal) && !(error instanceof BackupError)) throw error
    io.stderr.write(`loopclaw: ${error.message}\n`)
    return 1
  }
  throw new UsageError('loopclaw storage: expected init <name>, list or test <name>')
}

/** `whatsapp login`: print the pairing QR and wait for the scan; the pairing is kept in the session directory. */
async function whatsappCommand(args: readonly string[], io: CliIo): Promise<number> {
  if (args.length !== 1 || args[0] !== 'login')
    throw new UsageError('loopclaw whatsapp: expected login')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const sessionDir = whatsappSessionDir(env)
  if (sessionDir === undefined)
    throw new LoopClawConfigError(
      'whatsapp login needs LOOPCLAW_WHATSAPP_SESSION_DIR or LOOPCLAW_STATE_DIR',
    )
  const linked = await loginWhatsApp(sessionDir, (text) => io.stdout.write(`${text}\n`))
  if (!linked) {
    io.stderr.write(
      'loopclaw: WhatsApp was not linked (the QR was not scanned in time, or the connection failed)\n',
    )
    return 1
  }
  io.stdout.write(
    `loopclaw: WhatsApp linked; set LOOPCLAW_WHATSAPP_BACKEND=baileys and run loopclaw start\n`,
  )
  return 0
}

/** `tui`: the terminal UI as a child; the token and port come from the configuration file unless the environment sets them. */
function tuiCommand(args: readonly string[], io: CliIo): Promise<number> {
  const [flag, id, ...extra] = args
  if (
    args.length > 0 &&
    (flag !== '--session' || id === undefined || id.startsWith('-') || extra.length > 0)
  ) {
    throw new UsageError('loopclaw tui: expected [--session <id>]')
  }
  const env: NodeJS.ProcessEnv = { ...io.env }
  if (id !== undefined) env.LOOPCLAW_SESSION = id
  loadConfiguration(env, io.homeDir)
  readControlClientSettings(env) // a bad token, port or session id ends here with exit 1, before the child starts
  return startChild([], io, join(dirname(io.entry), 'tui', 'main.js'), env)
}

/**
 * `loopclaw channels`: one line per platform, from the same reading of the configuration `start`
 * does. A missing platform names its variables; no value is printed.
 */
function channelsCommand(args: readonly string[], io: CliIo): number {
  if (args.length > 0) throw new UsageError('loopclaw channels: expected no arguments')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const { configured, skipped } = resolvePlatforms(env, io.platform)
  for (const { platform } of configured) io.stdout.write(`${platform}: configured\n`)
  for (const { platform, missing } of skipped) io.stdout.write(`${platform}: not configured (missing ${missing.join(', ')})\n`)
  return configured.length === 0 ? 3 : 0
}

const COMMANDS: Readonly<Record<string, Command>> = {
  channels: (args, io) => Promise.resolve(channelsCommand(args, io)),
  start: startChild,
  // The ACP server is its own leaf entry beside `main.js`: stdin and stdout are the protocol, so the child inherits them.
  acp: (args, io) => startChild(args, io, join(dirname(io.entry), 'main-acp.js')),
  onboard: async (args, io) => {
    const options = parseOnboard(args)
    await onboard(options, io)
    // A refused onboarding has thrown above, so no service is installed for a file never written.
    return options.installDaemon === true ? daemonInstall(io, io.runner) : 0
  },
  daemon,
  update: (args, io) => update(parseUpdate(args), io, io.runner),
  security: securityCommand,
  audit: (args, io) => auditCommand(args, io),
  doctor: (args, io) => {
    if (args.some((arg) => arg !== '--fix' && arg !== '--offline'))
      throw new UsageError('loopclaw doctor: expected [--fix] [--offline]')
    return doctor(io, { fix: args.includes('--fix'), offline: args.includes('--offline') })
  },
  status: (_args, io) => statusCommand(io, io.runner),
  hooks: (args, io) => Promise.resolve(hooksCommand(args, io)),
  sessions: (args, io) => Promise.resolve(sessionsCommand(args, io)),
  knowledge: (args, io) => knowledgeCommand(args, io),
  research: (args, io) => Promise.resolve(researchCommand(args, io)),
  transcripts: (args, io) => {
    const [verb, ...rest] = args
    if (verb !== 'list' && verb !== 'show' && verb !== 'export')
      throw new UsageError('loopclaw transcripts: expected list | show <id> | export <id> [--json]')
    return Promise.resolve(sessionsCommand([verb === 'list' ? 'list' : 'export', ...rest], io))
  },
  proxy: (args, io) => proxyCommand(args, io),
  orders: (args, io) => {
    // The workspace the daemon works in: the configuration file's, or the profile's own.
    const env: NodeJS.ProcessEnv = { ...io.env }
    loadConfiguration(env, io.homeDir)
    Object.assign(env, resolveInstance(env, { homeDir: io.homeDir }).overrides)
    return Promise.resolve(ordersCommand(args, { ...io, env }))
  },
  visitors: (args, io) => visitorsCommand(args, io),
  talk: (args, io) => {
    const env: NodeJS.ProcessEnv = { ...io.env }
    loadConfiguration(env, io.homeDir)
    return talkCommand(args, { env, stdout: io.stdout })
  },
  logs: (args, io) => logsCommand(args, io, io.runner),
  health: (args, io) => healthCommand(args, io),
  triage: (args, io) => triageCommand(args, io),
  claws: (args, io) => clawsCommand(args, io),
  templates: (args, io) => templatesCommand(args, io),
  meetings: (args, io) => meetingsCommand(args, io),
  plugins: (args, io) => pluginsCommand(args, io),
  skills: async (args, io) => {
    if (args[0] === 'search') {
      const [, term, ...more] = args
      if (term === undefined || term.startsWith('-') || more.length > 0)
        throw new UsageError('loopclaw skills: expected search <term>')
      const env: NodeJS.ProcessEnv = { ...io.env }
      loadConfiguration(env, io.homeDir)
      const base = (env.LOOPCLAW_SKILLS_REGISTRY ?? '').trim()
      if (base === '')
        throw new LoopClawConfigError(
          'LOOPCLAW_SKILLS_REGISTRY is not set (the skills registry URL)',
        )
      try {
        const found = await searchSkills(base, term)
        io.stdout.write(
          found.length === 0
            ? 'no skills found\n'
            : found.map((s) => `${s.name}  ${s.latest}  ${s.description}\n`).join(''),
        )
        return 0
      } catch (error) {
        if (!(error instanceof SkillsRegistryError)) throw error
        io.stderr.write(`loopclaw: ${error.message}\n`)
        return 1
      }
    }
    if (args[0] === 'install') {
      const [, spec, ...more] = args
      if (spec === undefined || spec.startsWith('-') || more.length > 0)
        throw new UsageError('loopclaw skills: expected install <name>[@<version>]')
      const env: NodeJS.ProcessEnv = { ...io.env }
      loadConfiguration(env, io.homeDir)
      const base = (env.LOOPCLAW_SKILLS_REGISTRY ?? '').trim()
      if (base === '')
        throw new LoopClawConfigError(
          'LOOPCLAW_SKILLS_REGISTRY is not set (the skills registry URL)',
        )
      const workspace = (env.LOOPCLAW_WORKSPACE ?? '').trim()
      if (workspace === '')
        throw new LoopClawConfigError(
          'LOOPCLAW_WORKSPACE is not set (the workspace to install into)',
        )
      try {
        const pkg = await downloadSkill(base, spec)
        const done = await installSkill(join(resolve(io.cwd, workspace), 'skills'), pkg, {
          registry: base,
        })
        io.stdout.write(`Installed ${pkg.name}@${pkg.version} -> ${done.dir}\n`)
        return 0
      } catch (error) {
        if (!(error instanceof SkillsRegistryError)) throw error
        io.stderr.write(`loopclaw: ${error.message}\n`)
        return 1
      }
    }
    const [verb, dir, ...extra] = args
    if (verb !== 'publish' || dir === undefined || dir.startsWith('-') || extra.length > 0)
      throw new UsageError(
        'loopclaw skills: expected search <term>, install <name>[@<version>] or publish <dir>',
      )
    const env = { ...io.env }
    loadConfiguration(env, io.homeDir)
    const registry = (env.LOOPCLAW_SKILLS_REGISTRY ?? '').trim()
    const token = (env.LOOPCLAW_SKILLS_TOKEN ?? '').trim()
    try {
      if (registry === '') throw new LoopClawConfigError('LOOPCLAW_SKILLS_REGISTRY is not set')
      if (token === '') throw new LoopClawConfigError('LOOPCLAW_SKILLS_TOKEN is not set')
      const pkg = await buildSkillPackage(resolve(io.cwd, dir))
      await publishSkill(registry, pkg, { token })
      io.stdout.write(`Published ${pkg.name}@${pkg.version}\n`)
      return 0
    } catch (error) {
      if (!(error instanceof SkillsRegistryError)) throw error
      io.stderr.write(`loopclaw: ${error.message}\n`)
      return 1
    }
  },
  worker: async (args, io) => (await import('./worker/worker.js')).workerCommand(args, io),
  devices: async (args, io) => (await import('./control-client/devices-command.js')).devicesCommand(args, io),
  browsers: async (args, io) => (await import('./control-client/browsers-command.js')).browsersCommand(args, io),
  open: async (args, io) => (await import('./control-client/open-command.js')).openCommand(args, io),
  observer: async (args, io) => (await import('./control-client/observer-command.js')).observerCommand(args, io),
  id: async (args, io) => (await import('./remote/id-command.js')).idCommand(args, io),
  portals: async (args, io) => (await import('./control-client/portals-command.js')).portalsCommand(args, io),
  infer: async (args, io) => (await import('./infer/infer-command.js')).inferCommand(args, io),
  path: (args, io) => pathCommand(args, io),
  qa: async (args, io) => (await import('./qa/qa-command.js')).qaCommand(args, io),
  whatsapp: whatsappCommand,
  login: async (args, io) => (await import('./agent/login-command.js')).loginCommand(args, io),
  logout: async (args, io) => (await import('./agent/login-command.js')).logoutCommand(args, io),
  tui: tuiCommand,
  'mcp-relay': (args, io) => mcpRelayCommand(args, io),
  mcp: async (args, io) => {
    if (args.length > 0) throw new UsageError('loopclaw mcp: expected no arguments')
    await serveMcpStdio({
      env: io.env,
      homeDir: io.homeDir,
      cwd: io.cwd,
      stdin: io.stdin as unknown as NodeJS.ReadableStream,
      stdout: io.stdout,
    })
    return 0
  },
  resume: (args, io) => Promise.resolve(resumeCommand(args, io)),
  attach: async (args, io) => {
    const print = args.includes('--print-config')
    const rest = args.filter((arg) => arg !== '--print-config')
    const [flag, id, ...extra] = rest
    if (
      rest.length > 0 &&
      (flag !== '--session' || id === undefined || id.startsWith('-') || extra.length > 0)
    )
      throw new UsageError('loopclaw attach: expected [--session <id>] [--print-config]')
    const launch = isSea()
      ? { command: process.execPath, args: [] }
      : { command: io.nodePath, args: [join(dirname(io.entry), 'cli.js')] }
    const grant = mintAttachGrant(launch, id ?? 'owner')
    if (print) {
      io.stdout.write(`${JSON.stringify(grant.config, null, 2)}\n`)
      return 0
    }
    const file = writeAttachConfig(grant)
    try {
      io.stderr.write(
        `loopclaw: attaching Claude Code to session ${grant.session} until ${grant.expiresAt}\n`,
      )
      return await new Promise<number>((settle) => {
        const child = spawn('claude', ['--strict-mcp-config', '--mcp-config', file.path], {
          stdio: 'inherit',
          env: io.env,
        })
        child.once('error', (error) => {
          io.stderr.write(`loopclaw: cannot start claude: ${describeError(error)}\n`)
          settle(1)
        })
        child.once('exit', (code) => settle(code ?? 1))
      })
    } finally {
      file.remove()
    }
  },
  import: (args, io) => {
    const [kind, ...rest] = args
    if (kind !== 'claude-code' && kind !== 'hermes')
      throw new UsageError('loopclaw import: expected claude-code or hermes')
    const env: NodeJS.ProcessEnv = { ...io.env }
    loadConfiguration(env, io.homeDir)
    return startChild(
      ['--from', kind, ...rest],
      { ...io, env },
      join(dirname(io.entry), 'import-main.js'),
    )
  },
  call: async (args, io) => {
    const { to, message } = parseCall(args)
    const env: NodeJS.ProcessEnv = { ...io.env }
    loadConfiguration(env, io.homeDir)
    try {
      const sid = await placeOutboundCall({ env, to, message, fetch: io.fetch })
      io.stdout.write(`${sid}\n`)
      return 0
    } catch (error) {
      if (error instanceof UsageError || error instanceof LoopClawConfigError) throw error
      io.stderr.write(`loopclaw call: ${describeError(error)}\n`)
      return 1
    }
  },
  backup: backupCommand('backup'),
  restore: backupCommand('restore'),
  storage: storageCommand,
  state: stateCommand,
  sandbox: (args, io) => sandboxCommand(args, io),
  '--version': (_args, io) => {
    io.stdout.write(`${loopclawVersion()}\n`)
    return Promise.resolve(0)
  },
  '--help': (_args, io) => {
    io.stdout.write(USAGE)
    return Promise.resolve(0)
  },
}

/**
 * `plugins install <dir>` (OC-75): copy a plugin folder into the plugin workspace and trust it, so
 * the agent loads its tools on the next start. Running it is the owner's act of trust.
 */
async function pluginsCommand(args: readonly string[], io: CliIo): Promise<number> {
  const [verb, source, ...extra] = args
  if (verb !== 'install' || source === undefined || source.startsWith('-') || extra.length > 0)
    throw new UsageError('loopclaw plugins: expected install <dir>')
  const env: NodeJS.ProcessEnv = { ...io.env }
  loadConfiguration(env, io.homeDir)
  const workspace = (env.LOOPCLAW_PLUGIN_WORKSPACE ?? '').trim()
  if (workspace === '')
    throw new LoopClawConfigError(
      'LOOPCLAW_PLUGIN_WORKSPACE is not set (the workspace whose .loopzero/plugins the agent loads)',
    )
  const target = resolve(io.cwd, workspace)
  try {
    const manifest = await installPlugin({ source: resolve(io.cwd, source), workspace: target })
    io.stdout.write(
      `Installed ${manifest.name}@${manifest.version} -> ${join(target, '.loopzero', 'plugins', manifest.name)}\n`,
    )
    return 0
  } catch (error) {
    if (!(error instanceof LoopZeroAgentError)) throw error
    io.stderr.write(`loopclaw: ${error.message}\n`)
    return 1
  }
}

/** Every command name `loopclaw` answers, so a text that tells someone to run one can be checked against it. */
export const COMMAND_NAMES: readonly string[] = Object.keys(COMMANDS)

/**
 * The entries of {@link USAGE} for one command: each line that starts `loopclaw <name>`, with the
 * indented lines under it. Read from the general usage so a command's help never drifts from it.
 */
export function usageOf(name: string): string | undefined {
  const lines = USAGE.split('\n')
  const picked: string[] = []
  let inside = false
  for (const line of lines) {
    const entry = /^ {2}loopclaw (\S+)/.exec(line)
    if (entry !== null) inside = entry[1] === name
    else if (!line.startsWith('   ')) inside = false
    if (inside) picked.push(line)
  }
  return picked.length === 0 ? undefined : `usage:\n\n${picked.join('\n')}\n`
}

const HELP_FLAGS = new Set(['--help', '-h'])

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  const [name, ...rest] = argv
  const command = name === undefined ? undefined : COMMANDS[name]
  if (command === undefined) {
    io.stderr.write(USAGE)
    return 2
  }
  if (name !== undefined && rest.some((arg) => HELP_FLAGS.has(arg))) {
    const own = usageOf(name)
    io.stdout.write(own ?? USAGE)
    return 0
  }
  try {
    return await command(rest, io)
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr.write(`${error.message}\n${USAGE}`)
      return 2
    }
    if (error instanceof LoopClawConfigError) {
      io.stderr.write(`loopclaw: ${error.message}\n`)
      return 1
    }
    throw error
  }
}


function isMain(): boolean {
  if (isSea()) return true
  const script = process.argv[1]
  if (script === undefined) return false
  try {
    return realpathSync(script) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMain()) {
  const io: CliIo = {
    env: process.env,
    homeDir: homedir(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    isTTY: process.stdin.isTTY === true && process.stdout.isTTY === true,
    entry: join(dirname(fileURLToPath(import.meta.url)), 'main.js'),
    signals: process,
    cwd: process.cwd(),
    platform: process.platform,
    nodePath: process.execPath,
    uid: process.getuid?.(),
    runner: runCommand,
  }
  runCli(process.argv.slice(2), io).then(
    (code) => exitAfterFlush(code),
    (error: unknown) => {
      process.stderr.write(`loopclaw: ${describeError(error)}\n`)
      return exitAfterFlush(1)
    },
  )
}
