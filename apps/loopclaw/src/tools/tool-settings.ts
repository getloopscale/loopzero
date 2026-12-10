import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { dirname, join } from 'node:path'

import type { OffTool } from 'loopzero-agents'
import { createSandboxBackend, resolveSandboxPosture } from 'loopzero-agents/sandbox'
import type { BwrapDetection, SandboxBackend, SandboxMode } from 'loopzero-agents/sandbox'
import { assertHostToolsPosture, CrabboxSandbox, isSandboxEnforced, OpenShellSandbox, sandboxPostureReportLines, SshFilesystem } from 'loopzero-agents/sandbox-backends'
import type { SshTarget } from 'loopzero-agents/sandbox-backends'
import type { InteractiveBackend } from 'loopzero-agents/interactive'

import { isSubscriptionRoute } from 'loopzero-agents/auth'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { readCloudSshTarget } from '../routing/cloud-ssh.js'
import {
  checkLeasedBackendAvailable,
  checkPodmanAvailable,
  checkSshAvailable,
  createCrabboxBackend,
  createDockerBackend,
  createMxcBackend,
  createOpenShellBackend,
  createPodmanBackend,
  createSshBackend,
  readSandboxBackend,
  readSandboxMode,
  readSandboxSessions,
  readSshTarget,
  runsShellRemotely,
  SANDBOX_SETTING_NAMES,
  sandboxModeForSession,
  withLoopClawSandboxRefusals,
} from '../sandbox/sandbox-mode.js'
import type { DockerBackendDeps, LeasedBackendDeps, PodmanBackendDeps, SandboxBackendName, SshBackendDeps } from '../sandbox/sandbox-mode.js'
import { browserLine, readBrowser } from './browser-server.js'
import type { BrowserDeps, BrowserSettings } from './browser-server.js'
import { computerLine, readComputer } from './computer-settings.js'
import type { ComputerDeps, ComputerSettings } from './computer-settings.js'
import { externalToolPaths, resolveExternalTools } from './external-tools.js'
import type { ExternalTools } from './external-tools.js'
import { resolveWebSearchAdapter } from 'loopzero-sdk-tools'
import type { WebSearchCallback, WebSearchProvider } from 'loopzero-sdk-tools'

/** Where web search goes, chosen from the keys present at start. */
export interface SearchSettings {
  readonly kind: WebSearchProvider | 'off'
  readonly adapter?: WebSearchCallback
}

/** Everything the tool list is built from, resolved once at start. */
export interface ToolSettings {
  /** The real path of the process working directory, where the SDK keeps `.loopzero`. */
  readonly workspace: string
  /** `<workspace>/files`: the project root and write root of every file tool. */
  readonly toolRoot: string
  readonly hostTools: boolean
  readonly gitRepository: boolean
  /** True when the one backend built at start is a kernel-confined `LinuxSandbox`. */
  readonly sandboxEnforced: boolean
  /** Which backend `LOOPCLAW_SANDBOX_BACKEND` chose; absent means `bwrap`. */
  readonly backend?: SandboxBackendName
  /** Built once at start; every agent's tools share it (plan D3, revision 1.2). */
  readonly sandbox: SandboxBackend
  /** With `LOOPCLAW_SANDBOX_BACKEND=ssh`, `crabbox` or `openshell` in `remote` mode: the remote directory the shell runs in, as the file tools' filesystem. Absent: the local tool root (a mirrored openshell sandbox too). */
  readonly filesystem?: SshFilesystem
  /**
   * With `LOOPCLAW_SANDBOX_BACKEND=openshell` in `mirror` mode: the sandbox of a `LOOPCLAW_PROJECTS`
   * directory, one OpenShell sandbox per directory, made on first use and kept for the process, so a
   * project's mirror never writes into another's. Absent: a project gets a backend of the chosen kind.
   */
  readonly projectSandbox?: (directory: string) => SandboxBackend
  /** `LOOPCLAW_CLOUD_SSH_*`: the host a delegated `cloud` task's checkout is made on (OC-83). Absent: a local clone. */
  readonly cloudSsh?: SshTarget
  /** The backend's mode, which the tools are bound with: `sandboxMode` with host tools on, else `read-only`. */
  readonly mode: SandboxMode
  /** The mode the operator chose with `LOOPCLAW_SANDBOX` (default `workspace-write`). */
  readonly sandboxMode: SandboxMode
  /** The interactive shell confined to this mode's sandbox, present only once `withInteractiveShell` proved it on this host. */
  readonly interactive?: InteractiveBackend
  readonly fetchImpl: typeof fetch
  /** False when the model's wire carries tool results as text only (`openai-chatgpt/`), so `view_image` is not offered. Absent means true. */
  readonly imageResults?: boolean
  /** The DNS lookup `web_fetch` screens a host with; absent in the process, so the SDK's own runs. */
  readonly lookup?: WebFetchLookup
  readonly search: SearchSettings
  /** The browser server's CLI with `LOOPCLAW_BROWSER=on`; absent when the browser is off. */
  readonly browser?: BrowserSettings
  /** The X display the `computer` tool drives with `LOOPCLAW_COMPUTER=on`; absent when it is off. */
  readonly computer?: ComputerSettings
  /** The MCP servers and ACP agents of `LOOPCLAW_EXTERNAL_TOOLS`, for the `/control` agent only. */
  readonly external: ExternalTools
  /** Values the output mask must hide (the search keys, the external tools' header and env values). */
  readonly secrets: readonly string[]
  /** One line each for what is off, or what the start changed, written at start. */
  readonly offLines: readonly string[]
  /** The tools left off and why; `offLines` carries each one as its start line. */
  readonly offTools: readonly OffTool[]
}

/** The start line of a tool that is off: `tools: <name> is off (<reason>)`. */
export function offToolLine(tool: OffTool): string {
  return `tools: ${tool.name === 'web_search' ? 'web search' : tool.name} is off (${tool.reason})`
}

/** A DNS lookup shaped as `dns/promises.lookup` with `{ all: true }` (B-398 FR-003). */
type WebFetchLookup = (host: string, options: { readonly all: true }) => Promise<{ readonly address: string; readonly family: number }[]>

/** What the tests inject; the process passes nothing. */
export interface ToolDeps extends DockerBackendDeps, PodmanBackendDeps, SshBackendDeps, LeasedBackendDeps {
  readonly detect?: () => BwrapDetection
  readonly fetchImpl?: typeof fetch
  /** Lets a test serve a page to `web_fetch` offline: its SSRF screen resolves the host through it. */
  readonly lookup?: WebFetchLookup
  /** Where the sandbox fallback warning goes. Default: the SDK's (`console.warn`). */
  readonly warn?: (message: string) => void
  /** The browser CLI resolver and browsers directory. Default: the installed package and Playwright's own. */
  readonly browser?: BrowserDeps
  /** How `xdotool` is found. Default: the first executable on `PATH`. */
  readonly computer?: ComputerDeps
}

type Env = Readonly<Record<string, string | undefined>>

const TOOL_ROOT_MODE = 0o700

/** `LOOPCLAW_HOST_TOOLS`: `on`, or `off` or unset (onboard writes `off` when the owner declines). */
export function readHostTools(env: Env): boolean {
  const value = env.LOOPCLAW_HOST_TOOLS
  if (value === undefined || value === '' || value === 'off') return false
  if (value === 'on') return true
  throw new LoopClawConfigError(`LOOPCLAW_HOST_TOOLS must be "on", "off" or unset, not "${value}"`, {
    variable: 'LOOPCLAW_HOST_TOOLS',
  })
}

function lstatOrUndefined(path: string): Stats | undefined {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Create `<workspace>/files` with mode 0700, or check the one already there: a symlink, a
 * non-directory, or a directory whose real path is not directly under the workspace is refused;
 * a directory open to group or others is narrowed to 0700, and the returned line says so.
 */
function prepareToolRoot(workspace: string): { readonly toolRoot: string; readonly lines: string[] } {
  const toolRoot = join(workspace, 'files')
  const existing = lstatOrUndefined(toolRoot)
  if (existing === undefined) {
    mkdirSync(toolRoot, { mode: TOOL_ROOT_MODE })
    chmodSync(toolRoot, TOOL_ROOT_MODE)
    return { toolRoot, lines: [] }
  }
  if (existing.isSymbolicLink()) {
    throw new LoopClawConfigError(`the tool root ${toolRoot} is a symlink; it must be a directory inside the workspace`)
  }
  if (!existing.isDirectory()) {
    throw new LoopClawConfigError(`the tool root ${toolRoot} exists and is not a directory`)
  }
  // `workspace` is already a real path and a symlinked `files` was refused above, so this only
  // catches a parent swapped between the two checks.
  if (dirname(realpathSync(toolRoot)) !== workspace) {
    throw new LoopClawConfigError(`the tool root ${toolRoot} does not resolve to a directory directly under ${workspace}`)
  }
  if ((existing.mode & 0o077) === 0) return { toolRoot, lines: [] }
  try {
    chmodSync(toolRoot, TOOL_ROOT_MODE)
  } catch (error) {
    throw new LoopClawConfigError(
      `the tool root ${toolRoot} is open to other users and could not be narrowed to mode 0700: ${(error as Error).message}`,
    )
  }
  return { toolRoot, lines: [`tools: narrowed the tool root ${toolRoot} to mode 0700`] }
}

/** `.git/HEAD` a file, `.git/objects` and `.git/refs` directories, none of them a symlink. */
function isRepository(toolRoot: string): boolean {
  const git = join(toolRoot, '.git')
  return (
    lstatOrUndefined(git)?.isDirectory() === true &&
    lstatOrUndefined(join(git, 'HEAD'))?.isFile() === true &&
    lstatOrUndefined(join(git, 'objects'))?.isDirectory() === true &&
    lstatOrUndefined(join(git, 'refs'))?.isDirectory() === true
  )
}

function nonBlank(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === undefined || trimmed === '' ? undefined : trimmed
}

const SEARCH_OFF_REASON = 'no LOOPCLAW_SEARCH, BRAVE_API_KEY or LOOPZERO_SEARCH_API_URL'

/**
 * Web search over the SDK's `resolveWebSearchAdapter`, fed only the variables LoopClaw honours.
 * `LOOPCLAW_SEARCH=searxng:<url>` or `tavily` (key in `TAVILY_API_KEY`) wins; else Brave when
 * `BRAVE_API_KEY` is set, else the generic adapter when `LOOPZERO_SEARCH_API_URL` and
 * `LOOPZERO_SEARCH_API_KEY` both are. A Tavily key alone never turns search on here. A blank value
 * counts as unset.
 */
export function resolveSearch(env: Env, fetchImpl: typeof fetch): SearchSettings {
  const chosen = nonBlank(env.LOOPCLAW_SEARCH)
  if (chosen !== undefined && chosen !== 'tavily' && !chosen.startsWith('searxng:')) {
    throw new LoopClawConfigError(`LOOPCLAW_SEARCH must be searxng:<url> or tavily, got ${JSON.stringify(chosen)}`, { variable: 'LOOPCLAW_SEARCH' })
  }
  const input: Record<string, string | undefined> = {
    BRAVE_API_KEY: env.BRAVE_API_KEY,
    LOOPZERO_SEARCH_API_URL: env.LOOPZERO_SEARCH_API_URL,
    LOOPZERO_SEARCH_API_KEY: env.LOOPZERO_SEARCH_API_KEY,
    ...(chosen === undefined ? {} : { LOOPZERO_SEARCH: chosen, TAVILY_API_KEY: env.TAVILY_API_KEY }),
  }
  try {
    const { adapter, provider } = resolveWebSearchAdapter(input, { fetchImpl })
    return adapter === undefined || provider === undefined ? { kind: 'off' } : { kind: provider, adapter }
  } catch (error) {
    throw searchConfigError(error, env, chosen)
  }
}

/**
 * The SDK's `ConfigurationError` as a `LoopClawConfigError` naming the variable to fix. The SDK
 * sets only a `code`, so the variable is worked out from the environment, not from its message;
 * an error of any other code passes through unchanged.
 */
function searchConfigError(error: unknown, env: Env, chosen: string | undefined): unknown {
  const code = (error as { code?: unknown } | null)?.code
  if (code === 'web_search_invalid_url') {
    return new LoopClawConfigError('LOOPCLAW_SEARCH=searxng:<url> needs an http(s) URL, e.g. searxng:http://localhost:8888', { variable: 'LOOPCLAW_SEARCH' })
  }
  if (code !== 'web_search_missing_variable') return error
  if (chosen === 'tavily') return new LoopClawConfigError('LOOPCLAW_SEARCH=tavily needs TAVILY_API_KEY', { variable: 'TAVILY_API_KEY' })
  const missing = nonBlank(env.LOOPZERO_SEARCH_API_URL) === undefined ? 'LOOPZERO_SEARCH_API_URL' : 'LOOPZERO_SEARCH_API_KEY'
  const present = missing === 'LOOPZERO_SEARCH_API_URL' ? 'LOOPZERO_SEARCH_API_KEY' : 'LOOPZERO_SEARCH_API_URL'
  return new LoopClawConfigError(`${present} is set without ${missing}; set both or neither`, { variable: missing })
}

/**
 * `read-only` confines the shell and the file tools, and the browser server is the one built-in
 * server that runs outside the sandbox and writes: its screenshot, console and PDF tools write the
 * file they are given. MCP servers the operator names (`LOOPCLAW_EXTERNAL_TOOLS`, an import) run
 * outside the sandbox in every mode and are not refused here.
 */
function refuseBrowserUnderReadOnly(hostTools: boolean, sandboxMode: SandboxMode, browser: BrowserSettings | undefined): void {
  if (!hostTools || sandboxMode !== 'read-only' || browser === undefined) return
  throw new LoopClawConfigError(
    'LOOPCLAW_BROWSER=on is refused with LOOPCLAW_SANDBOX=read-only: the browser server runs unsandboxed and writes the screenshots, console logs and PDFs it is asked for; unset LOOPCLAW_BROWSER or choose workspace-write',
    { variable: 'LOOPCLAW_BROWSER' },
  )
}

/**
 * Read the tool settings from the environment and the working directory, before any runner
 * starts. Throws `LoopClawConfigError` for a bad `LOOPCLAW_HOST_TOOLS`, a bad `LOOPCLAW_SANDBOX` (with
 * host tools off too), a bad tool root, or a `LOOPCLAW_BROWSER=on` the host cannot run. Builds the
 * process's one sandbox backend: `read-only` with host tools off, the mode `LOOPCLAW_SANDBOX` chose
 * with them on.
 */
export function resolveToolSettings(env: Env, cwd: string, deps: ToolDeps = {}): ToolSettings {
  const hostTools = readHostTools(env)
  const sandboxMode = readSandboxMode(env)
  const backend = readSandboxBackend(env)
  const search = resolveSearch(env, deps.fetchImpl ?? globalThis.fetch)
  const browser = readBrowser(env, deps.browser)
  const computer = readComputer(env, { hostTools, sandboxMode }, deps.computer)
  const external = resolveExternalTools(env)
  if (hostTools && external.acpAgents.length > 0) {
    // An ACP agent runs unsandboxed in the tool root, one new process per call: with the shell able
    // to write there, a steered turn plants what the next call loads (a project settings file, a
    // relative argument, `node_modules/.bin`) outside the sandbox.
    throw new LoopClawConfigError(
      'LOOPCLAW_EXTERNAL_TOOLS names ACP agents, which LOOPCLAW_HOST_TOOLS=on refuses: the sandboxed shell can write files/, where each agent runs unsandboxed',
      { variable: 'LOOPCLAW_EXTERNAL_TOOLS' },
    )
  }
  refuseBrowserUnderReadOnly(hostTools, sandboxMode, browser)
  const workspace = realpathSync(cwd)
  const { toolRoot, lines } = prepareToolRoot(workspace)
  const mode: SandboxMode = hostTools ? sandboxMode : 'read-only'
  const sandbox = buildBackend(backend, mode, toolRoot, deps, env)
  checkBackendAvailable(backend, env, toolRoot, deps)
  const sandboxEnforced = isSandboxEnforced(sandbox)
  // Over ssh, openshell or crabbox the shell runs in the remote directory, which never holds the
  // local `.git` (openshell and crabbox seed or mirror it without one): `git_diff` runs in that shell,
  // and a coding worker's local worktree would be a second workspace.
  const gitRepository = !runsShellRemotely(backend) && isRepository(toolRoot)
  const filesystem = remoteFilesystem(backend, sandbox, env, deps)
  const projectSandbox = mirroredProjectSandboxes(sandbox, mode, env, deps)
  const cloudSsh = readCloudSshTarget(env, deps)
  const offTools: OffTool[] = []
  // The start lines keep their order: a tool's line sits where the tool's check is.
  const offLines = [...lines]
  const off = (tool: OffTool): void => {
    offTools.push(tool)
    offLines.push(offToolLine(tool))
  }
  if (gitRepository && !sandboxEnforced) {
    const { detail } = resolveSandboxPosture({ mode, ...(deps.detect === undefined ? {} : { detect: deps.detect }) })
    off({ name: 'git_diff', reason: `sandbox not enforced: ${detail}` })
  }
  if (search.kind === 'off') off({ name: 'web_search', reason: SEARCH_OFF_REASON })
  if (isSubscriptionRoute(nonBlank(env.LOOPCLAW_MODEL) ?? '')) {
    off({ name: 'view_image', reason: 'the openai-chatgpt/ route carries tool results as text only' })
  }
  offLines.push(...sandboxPostureReportLines(mode, sandbox))
  offLines.push(browserLine(browser), computerLine(computer))
  return {
    workspace,
    toolRoot,
    hostTools,
    gitRepository,
    sandboxEnforced,
    backend,
    sandbox,
    ...(filesystem === undefined ? {} : { filesystem }),
    ...(projectSandbox === undefined ? {} : { projectSandbox }),
    ...(cloudSsh === undefined ? {} : { cloudSsh }),
    mode,
    sandboxMode,
    fetchImpl: deps.fetchImpl ?? globalThis.fetch,
    ...(isSubscriptionRoute(nonBlank(env.LOOPCLAW_MODEL) ?? '') ? { imageResults: false } : {}),
    ...(deps.lookup === undefined ? {} : { lookup: deps.lookup }),
    search,
    browser,
    ...(computer === undefined ? {} : { computer }),
    external,
    // Every search key set, the unused one too: a key is a secret whether or not it is chosen.
    secrets: [
      ...[env.BRAVE_API_KEY, env.LOOPZERO_SEARCH_API_KEY, env.TAVILY_API_KEY].flatMap((value) => nonBlank(value) ?? []),
      ...external.secrets,
    ],
    offLines,
    offTools,
  }
}

/**
 * The settings of one session under `LOOPCLAW_SANDBOX_SESSIONS`: `settings` itself when the session
 * runs the chosen mode, else a copy with a backend of its own mode. With host tools off the mode is
 * already `read-only` for every session.
 */
export function toolSettingsForSession(settings: ToolSettings, env: Env, sessionKey: string, deps: ToolDeps = {}): ToolSettings {
  const sandboxMode = sandboxModeForSession(settings.sandboxMode, readSandboxSessions(env), sessionKey)
  if (sandboxMode === settings.sandboxMode || !settings.hostTools) return settings
  const sandbox = buildBackend(settings.backend ?? 'bwrap', sandboxMode, settings.toolRoot, deps, env, sessionKey)
  // The proven interactive shell belongs to the chosen mode; a session of another mode gets none.
  const { interactive: _chosenMode, ...rest } = settings
  return { ...rest, sandbox, mode: sandboxMode, sandboxMode, sandboxEnforced: isSandboxEnforced(sandbox) }
}

/**
 * The settings of a session bound to a project (`LOOPCLAW_PROJECTS`): the same backend and mode,
 * rooted at the session's project directory, so its file tools, its shell and the path veto act
 * there. The interactive shell was proven for the tool root, so a project session gets none. Over
 * ssh, crabbox or openshell in `remote` mode the tools see the remote directory, not this one: that
 * is refused when the settings are read. A mirrored openshell sandbox gets one sandbox per project.
 */
export function toolSettingsForProject(settings: ToolSettings, env: Env, directory: string, deps: ToolDeps = {}): ToolSettings {
  const sandbox = settings.projectSandbox?.(directory) ?? buildBackend(settings.backend ?? 'bwrap', settings.mode, directory, deps, env)
  const { interactive: _toolRootOnly, filesystem: _remoteOnly, ...rest } = settings
  const sandboxEnforced = isSandboxEnforced(sandbox)
  return {
    ...rest,
    toolRoot: directory,
    sandbox,
    sandboxEnforced,
    // A worktree's `.git` is a file; git_diff runs inside the sandbox, so only an enforced one gets it.
    gitRepository: sandboxEnforced && !runsShellRemotely(settings.backend ?? 'bwrap') && lstatOrUndefined(join(directory, '.git')) !== undefined,
  }
}

/**
 * The file tools' filesystem when the shell runs on another machine: the ssh target's remote
 * directory, or the remote directory of the OpenShell sandbox or Crabbox lease itself (seeded from
 * the tool root), so a file a tool writes is the file the shell reads. Absent: the local tool root,
 * which is also what a mirrored OpenShell sandbox copies in and back around each command.
 */
function remoteFilesystem(backend: SandboxBackendName, sandbox: SandboxBackend, env: Env, deps: ToolDeps): SshFilesystem | undefined {
  if (backend === 'ssh') return new SshFilesystem({ target: readSshTarget(env, deps), ...(deps.sshSpawn === undefined ? {} : { spawn: deps.sshSpawn }) })
  if (sandbox instanceof OpenShellSandbox && sandbox.mirrorDir !== undefined) return undefined
  if (sandbox instanceof OpenShellSandbox || sandbox instanceof CrabboxSandbox) return new SshFilesystem({ channel: sandbox })
  return undefined
}

/**
 * One mirrored OpenShell sandbox per project directory, named after the directory as a session
 * (`project:<directory>`), when the main sandbox is a mirrored OpenShell one. Each is built once.
 */
function mirroredProjectSandboxes(sandbox: SandboxBackend, mode: SandboxMode, env: Env, deps: ToolDeps): ((directory: string) => SandboxBackend) | undefined {
  if (!(sandbox instanceof OpenShellSandbox) || sandbox.mirrorDir === undefined) return undefined
  const built = new Map<string, SandboxBackend>()
  return (directory) => {
    const known = built.get(directory)
    if (known !== undefined) return known
    const made = createOpenShellBackend(mode, directory, env, deps, `project:${directory}`)
    built.set(directory, made)
    return made
  }
}

/** The one backend of a mode: the chosen `LOOPCLAW_SANDBOX_BACKEND` over the tool root. */
function buildBackend(backend: SandboxBackendName, mode: SandboxMode, toolRoot: string, deps: ToolDeps, env: Env, session?: string): SandboxBackend {
  if (backend === 'docker') return createDockerBackend(mode, toolRoot, deps, session)
  if (backend === 'podman') return createPodmanBackend(mode, toolRoot, deps, session)
  if (backend === 'ssh') return createSshBackend(mode, readSshTarget(env, deps), deps)
  if (backend === 'openshell') return createOpenShellBackend(mode, toolRoot, env, deps, session)
  if (backend === 'crabbox') return createCrabboxBackend(mode, toolRoot, env, deps, session)
  if (backend === 'mxc') return createMxcBackend(mode, toolRoot, env, deps)
  return createSandboxBackend({
    mode,
    workDir: toolRoot,
    ...(deps.detect === undefined ? {} : { detect: deps.detect }),
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
  })
}

/**
 * The start's fail-early check of a backend whose runtime lives outside this process: Podman must be
 * installed and rootless, and the ssh target must accept the key, pass host key checking and have
 * the remote directory. OpenShell, Crabbox and MXC must answer their probe (the CLI and its gateway,
 * the provider's capabilities, the Windows executor). Docker keeps its lazy check (the first command
 * reports a missing daemon).
 */
function checkBackendAvailable(backend: SandboxBackendName, env: Env, toolRoot: string, deps: ToolDeps): void {
  if (backend === 'podman') checkPodmanAvailable(deps)
  if (backend === 'ssh') checkSshAvailable(readSshTarget(env, deps), deps)
  if (backend === 'openshell' || backend === 'crabbox' || backend === 'mxc') checkLeasedBackendAvailable(backend, env, toolRoot, deps)
}

/** A directory whose contents the shell must not rewrite, named by the variable that set it. */
export interface ProtectedPath {
  readonly path: string
  readonly variable: string
}

/**
 * Every path `checkHostToolsPosture` must keep out of the shell's reach at start: the state
 * directory, where the pairing list lives (a shell that could write it could pair anyone), and the
 * external tools file with every process it names (`externalToolPaths`), and every process a
 * migration import starts (`imported`, from `importedMcpPaths`).
 */
export function hostToolsProtectedPaths(
  env: Env,
  stateDir: string | undefined,
  settings: ToolSettings,
  imported: readonly ProtectedPath[],
): ProtectedPath[] {
  const state = stateDir === undefined ? [] : [{ path: stateDir, variable: 'LOOPCLAW_STATE_DIR' }]
  return [...state, ...externalToolPaths(env, settings.external), ...imported]
}

/**
 * With host tools on, refuse a start the sandbox cannot make safe: a backend that is not a
 * `LinuxSandbox` (the shell would run unconfined); a workspace inside a root the `workspace-write`
 * sandbox also leaves writable (`/tmp`), where the shell could rewrite `.loopzero/settings.json`,
 * whose hooks the SDK runs outside the sandbox on the next agent; or any of `protectedPaths` inside
 * any root the shell can write, the tool root included. Under `danger-full-access` the shell is
 * unconfined by choice, so only the tool-root half of the last check holds: the file writers are
 * bound to the tool root whatever the mode. The caller names every protected path, an empty list
 * included, so none can be left out by omission.
 */
export function checkHostToolsPosture(
  settings: ToolSettings,
  protectedPaths: readonly ProtectedPath[],
  deps: ToolDeps = {},
): void {
  withLoopClawSandboxRefusals(() =>
    assertHostToolsPosture({
      hostTools: settings.hostTools,
      chosenMode: settings.sandboxMode,
      enforced: settings.sandboxEnforced,
      ...(settings.backend === undefined ? {} : { backendKind: settings.backend }),
      toolRoot: settings.toolRoot,
      workspace: settings.workspace,
      protectedPaths: protectedPaths.map(({ path, variable }) => ({ path, setting: variable })),
      names: SANDBOX_SETTING_NAMES,
      ...(deps.detect === undefined ? {} : { detect: deps.detect }),
    }),
  )
}
