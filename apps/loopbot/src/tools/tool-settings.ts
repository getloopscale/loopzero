import { chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { dirname, join } from 'node:path'

import { createSandboxBackend, DockerSandbox, LinuxSandbox, resolveSandboxPosture, writableRootsFor } from '@getloopscale/loopzero-agents/sandbox'
import type { BwrapDetection, SandboxBackend, SandboxMode } from '@getloopscale/loopzero-agents/sandbox'
import type { InteractiveBackend } from '@getloopscale/loopzero-agents/interactive'

import { isSubscriptionRoute } from '@getloopscale/loopzero-agents/auth'

import { LoopBotConfigError } from '../control-plane/errors.js'
import { createDockerBackend, readSandboxBackend } from '../sandbox/sandbox-backend.js'
import type { DockerBackendDeps, SandboxBackendName } from '../sandbox/sandbox-backend.js'
import { readSandboxMode, readSandboxSessions, sandboxModeForSession } from '../sandbox/sandbox-mode.js'
import { browserLine, readBrowser } from './browser-server.js'
import type { BrowserDeps, BrowserSettings } from './browser-server.js'
import { computerLine, readComputer } from './computer-settings.js'
import type { ComputerDeps, ComputerSettings } from './computer-settings.js'
import { externalToolPaths, resolveExternalTools } from './external-tools.js'
import type { ExternalTools } from './external-tools.js'
import { isWithin, resolveRealPath, SymlinkLoopError } from '@getloopscale/loopzero-agents/tool-scope'

/** Where web search goes, chosen from the keys present at start. */
export interface SearchSettings {
  readonly kind: 'brave' | 'generic' | 'searxng' | 'tavily' | 'off'
  readonly url?: string
  readonly key?: string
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
  /** Which backend `LOOPBOT_SANDBOX_BACKEND` chose; absent means `bwrap`. */
  readonly backend?: SandboxBackendName
  /** Built once at start; every agent's tools share it (plan D3, revision 1.2). */
  readonly sandbox: SandboxBackend
  /** The backend's mode, which the tools are bound with: `sandboxMode` with host tools on, else `read-only`. */
  readonly mode: SandboxMode
  /** The mode the operator chose with `LOOPBOT_SANDBOX` (default `workspace-write`). */
  readonly sandboxMode: SandboxMode
  /** The interactive shell confined to this mode's sandbox, present only once `withInteractiveShell` proved it on this host. */
  readonly interactive?: InteractiveBackend
  readonly fetchImpl: typeof fetch
  /** False when the model's wire carries tool results as text only (`openai-chatgpt/`), so `view_image` is not offered. Absent means true. */
  readonly imageResults?: boolean
  /** The DNS lookup `web_fetch` screens a host with; absent in the process, so the SDK's own runs. */
  readonly lookup?: WebFetchLookup
  readonly search: SearchSettings
  /** The browser server's CLI with `LOOPBOT_BROWSER=on`; absent when the browser is off. */
  readonly browser?: BrowserSettings
  /** The X display the `computer` tool drives with `LOOPBOT_COMPUTER=on`; absent when it is off. */
  readonly computer?: ComputerSettings
  /** The MCP servers and ACP agents of `LOOPBOT_EXTERNAL_TOOLS`, for the `/control` agent only. */
  readonly external: ExternalTools
  /** Values the output mask must hide (the search keys, the external tools' header and env values). */
  readonly secrets: readonly string[]
  /** One line each for what is off, or what the start changed, written at start. */
  readonly offLines: readonly string[]
}

/** A DNS lookup shaped as `dns/promises.lookup` with `{ all: true }` (B-398 FR-003). */
type WebFetchLookup = (host: string, options: { readonly all: true }) => Promise<{ readonly address: string; readonly family: number }[]>

/** What the tests inject; the process passes nothing. */
export interface ToolDeps extends DockerBackendDeps {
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

function readHostTools(env: Env): boolean {
  const value = env.LOOPBOT_HOST_TOOLS
  if (value === undefined || value === '') return false
  if (value === 'on') return true
  throw new LoopBotConfigError(`LOOPBOT_HOST_TOOLS must be "on" or unset, not "${value}"`, {
    variable: 'LOOPBOT_HOST_TOOLS',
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
    throw new LoopBotConfigError(`the tool root ${toolRoot} is a symlink; it must be a directory inside the workspace`)
  }
  if (!existing.isDirectory()) {
    throw new LoopBotConfigError(`the tool root ${toolRoot} exists and is not a directory`)
  }
  // `workspace` is already a real path and a symlinked `files` was refused above, so this only
  // catches a parent swapped between the two checks.
  if (dirname(realpathSync(toolRoot)) !== workspace) {
    throw new LoopBotConfigError(`the tool root ${toolRoot} does not resolve to a directory directly under ${workspace}`)
  }
  if ((existing.mode & 0o077) === 0) return { toolRoot, lines: [] }
  try {
    chmodSync(toolRoot, TOOL_ROOT_MODE)
  } catch (error) {
    throw new LoopBotConfigError(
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

const SEARCH_OFF_LINE = 'tools: web search is off (no LOOPBOT_SEARCH, BRAVE_API_KEY or LOOPZERO_SEARCH_API_URL)'
const SANDBOX_OFF_LINE = 'sandbox: off (danger-full-access), shell_exec runs unconfined'

/** `LOOPBOT_SEARCH=searxng:<url>` or `tavily` (key in `TAVILY_API_KEY`); it wins over every other search variable. */
function readChosenSearch(chosen: string, env: Env): SearchSettings {
  const bad = (message: string): LoopBotConfigError => new LoopBotConfigError(message, { variable: 'LOOPBOT_SEARCH' })
  if (chosen === 'tavily') {
    const key = nonBlank(env.TAVILY_API_KEY)
    if (key === undefined) throw bad('LOOPBOT_SEARCH=tavily needs TAVILY_API_KEY')
    return { kind: 'tavily', key }
  }
  if (chosen.startsWith('searxng:')) {
    const url = chosen.slice('searxng:'.length).trim()
    let valid = false
    try {
      valid = ['http:', 'https:'].includes(new URL(url).protocol)
    } catch {
      valid = false
    }
    if (!valid) throw bad('LOOPBOT_SEARCH=searxng:<url> needs an http(s) URL, e.g. searxng:http://localhost:8888')
    return { kind: 'searxng', url }
  }
  throw bad(`LOOPBOT_SEARCH must be searxng:<url> or tavily, got ${JSON.stringify(chosen)}`)
}

/**
 * Brave when `BRAVE_API_KEY` is set (it wins over the generic adapter); the generic adapter when
 * both `LOOPZERO_SEARCH_API_URL` and `LOOPZERO_SEARCH_API_KEY` are; one of those two alone is refused
 * naming the other; neither is off. A blank value counts as unset.
 */
function readSearch(env: Env): SearchSettings {
  const chosen = nonBlank(env.LOOPBOT_SEARCH)
  if (chosen !== undefined) return readChosenSearch(chosen, env)
  const brave = nonBlank(env.BRAVE_API_KEY)
  if (brave !== undefined) return { kind: 'brave', key: brave }
  const url = nonBlank(env.LOOPZERO_SEARCH_API_URL)
  const key = nonBlank(env.LOOPZERO_SEARCH_API_KEY)
  if (url !== undefined && key !== undefined) return { kind: 'generic', url, key }
  if (url !== undefined || key !== undefined) {
    const missing = url === undefined ? 'LOOPZERO_SEARCH_API_URL' : 'LOOPZERO_SEARCH_API_KEY'
    const present = url === undefined ? 'LOOPZERO_SEARCH_API_KEY' : 'LOOPZERO_SEARCH_API_URL'
    throw new LoopBotConfigError(`${present} is set without ${missing}; set both or neither`, { variable: missing })
  }
  return { kind: 'off' }
}

/**
 * `read-only` confines the shell and the file tools, and the browser server is the one built-in
 * server that runs outside the sandbox and writes: its screenshot, console and PDF tools write the
 * file they are given. MCP servers the operator names (`LOOPBOT_EXTERNAL_TOOLS`, an import) run
 * outside the sandbox in every mode and are not refused here.
 */
function refuseBrowserUnderReadOnly(hostTools: boolean, sandboxMode: SandboxMode, browser: BrowserSettings | undefined): void {
  if (!hostTools || sandboxMode !== 'read-only' || browser === undefined) return
  throw new LoopBotConfigError(
    'LOOPBOT_BROWSER=on is refused with LOOPBOT_SANDBOX=read-only: the browser server runs unsandboxed and writes the screenshots, console logs and PDFs it is asked for; unset LOOPBOT_BROWSER or choose workspace-write',
    { variable: 'LOOPBOT_BROWSER' },
  )
}

/**
 * Read the tool settings from the environment and the working directory, before any runner
 * starts. Throws `LoopBotConfigError` for a bad `LOOPBOT_HOST_TOOLS`, a bad `LOOPBOT_SANDBOX` (with
 * host tools off too), a bad tool root, or a `LOOPBOT_BROWSER=on` the host cannot run. Builds the
 * process's one sandbox backend: `read-only` with host tools off, the mode `LOOPBOT_SANDBOX` chose
 * with them on.
 */
export function resolveToolSettings(env: Env, cwd: string, deps: ToolDeps = {}): ToolSettings {
  const hostTools = readHostTools(env)
  const sandboxMode = readSandboxMode(env)
  const backend = readSandboxBackend(env)
  const search = readSearch(env)
  const browser = readBrowser(env, deps.browser)
  const computer = readComputer(env, { hostTools, sandboxMode }, deps.computer)
  const external = resolveExternalTools(env)
  if (hostTools && external.acpAgents.length > 0) {
    // An ACP agent runs unsandboxed in the tool root, one new process per call: with the shell able
    // to write there, a steered turn plants what the next call loads (a project settings file, a
    // relative argument, `node_modules/.bin`) outside the sandbox.
    throw new LoopBotConfigError(
      'LOOPBOT_EXTERNAL_TOOLS names ACP agents, which LOOPBOT_HOST_TOOLS=on refuses: the sandboxed shell can write files/, where each agent runs unsandboxed',
      { variable: 'LOOPBOT_EXTERNAL_TOOLS' },
    )
  }
  refuseBrowserUnderReadOnly(hostTools, sandboxMode, browser)
  const workspace = realpathSync(cwd)
  const { toolRoot, lines } = prepareToolRoot(workspace)
  const mode: SandboxMode = hostTools ? sandboxMode : 'read-only'
  const sandbox = buildBackend(backend, mode, toolRoot, deps)
  const sandboxEnforced = isEnforced(sandbox)
  const gitRepository = isRepository(toolRoot)
  const offLines = [...lines]
  if (gitRepository && !sandboxEnforced) {
    const { detail } = resolveSandboxPosture({ mode, ...(deps.detect === undefined ? {} : { detect: deps.detect }) })
    offLines.push(`tools: git_diff is off (sandbox not enforced: ${detail})`)
  }
  if (search.kind === 'off') offLines.push(SEARCH_OFF_LINE)
  if (isSubscriptionRoute(nonBlank(env.LOOPBOT_MODEL) ?? '')) {
    offLines.push('tools: view_image is off (the openai-chatgpt/ route carries tool results as text only)')
  }
  if (mode === 'danger-full-access') offLines.push(SANDBOX_OFF_LINE)
  offLines.push(browserLine(browser), computerLine(computer))
  return {
    workspace,
    toolRoot,
    hostTools,
    gitRepository,
    sandboxEnforced,
    backend,
    sandbox,
    mode,
    sandboxMode,
    fetchImpl: deps.fetchImpl ?? globalThis.fetch,
    ...(isSubscriptionRoute(nonBlank(env.LOOPBOT_MODEL) ?? '') ? { imageResults: false } : {}),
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
  }
}

/**
 * The settings of one session under `LOOPBOT_SANDBOX_SESSIONS`: `settings` itself when the session
 * runs the chosen mode, else a copy with a backend of its own mode. With host tools off the mode is
 * already `read-only` for every session.
 */
export function toolSettingsForSession(settings: ToolSettings, env: Env, sessionKey: string, deps: ToolDeps = {}): ToolSettings {
  const sandboxMode = sandboxModeForSession(settings.sandboxMode, readSandboxSessions(env), sessionKey)
  if (sandboxMode === settings.sandboxMode || !settings.hostTools) return settings
  const sandbox = buildBackend(settings.backend ?? 'bwrap', sandboxMode, settings.toolRoot, deps, sessionKey)
  // The proven interactive shell belongs to the chosen mode; a session of another mode gets none.
  const { interactive: _chosenMode, ...rest } = settings
  return { ...rest, sandbox, mode: sandboxMode, sandboxMode, sandboxEnforced: isEnforced(sandbox) }
}

/** The one backend of a mode: the chosen `LOOPBOT_SANDBOX_BACKEND` over the tool root. */
function buildBackend(backend: SandboxBackendName, mode: SandboxMode, toolRoot: string, deps: ToolDeps, session?: string): SandboxBackend {
  if (backend === 'docker') return createDockerBackend(mode, toolRoot, deps, session)
  return createSandboxBackend({
    mode,
    workDir: toolRoot,
    ...(deps.detect === undefined ? {} : { detect: deps.detect }),
    ...(deps.warn === undefined ? {} : { warn: deps.warn }),
  })
}

function isEnforced(sandbox: SandboxBackend): boolean {
  return sandbox instanceof LinuxSandbox || sandbox instanceof DockerSandbox
}

function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return path
    throw error
  }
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
  const state = stateDir === undefined ? [] : [{ path: stateDir, variable: 'LOOPBOT_STATE_DIR' }]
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
  if (!settings.hostTools) return
  if (settings.sandboxMode === 'danger-full-access') {
    for (const target of protectedPaths) refuseWritableProtectedPath(target, [settings.toolRoot])
    return
  }
  if (!settings.sandboxEnforced) {
    const { sandboxMode } = settings
    const { detail } = resolveSandboxPosture({ mode: sandboxMode, ...(deps.detect === undefined ? {} : { detect: deps.detect }) })
    throw new LoopBotConfigError(
      `LOOPBOT_HOST_TOOLS=on needs an enforced sandbox (LOOPBOT_SANDBOX=${sandboxMode}): ${detail}; install bubblewrap and allow unprivileged user namespaces, or set LOOPBOT_SANDBOX=danger-full-access to run the shell unconfined on purpose`,
      { variable: 'LOOPBOT_SANDBOX' },
    )
  }
  // The `workspace-write` roots under `read-only` too: `read-only`'s are none, which would make the
  // refusals below vacuous; `danger-full-access` returned above, its roots being every path.
  const roots = settings.backend === 'docker' ? [settings.toolRoot] : (writableRootsFor('workspace-write', settings.toolRoot) ?? [])
  refuseWorkspaceUnderWritableRoot(settings, roots)
  for (const target of protectedPaths) refuseWritableProtectedPath(target, roots)
}

/** Refuse a workspace inside a writable root other than the tool root (`/tmp`). */
function refuseWorkspaceUnderWritableRoot(settings: ToolSettings, roots: readonly string[]): void {
  for (const root of roots) {
    // The workspace is a real path, so the root is compared as one too: bwrap binds what a
    // symlinked `/tmp` points at.
    if (root === settings.toolRoot || !isWithin(settings.workspace, realPathOrSelf(root))) continue
    throw new LoopBotConfigError(
      `LOOPBOT_HOST_TOOLS=on refuses the workspace ${settings.workspace}: it lies under ${root}, which the sandboxed shell can write`,
      { variable: 'LOOPBOT_HOST_TOOLS' },
    )
  }
}

/** Refuse a protected path whose real path (symlinks followed) lies inside any of `roots`. */
function refuseWritableProtectedPath({ path, variable }: ProtectedPath, roots: readonly string[]): void {
  let real: string
  try {
    real = resolveRealPath(path)
  } catch (error) {
    if (!(error instanceof SymlinkLoopError)) throw error
    throw new LoopBotConfigError(`LOOPBOT_HOST_TOOLS=on refuses ${variable} ${path}: ${error.message}`, { variable })
  }
  const root = roots.find((candidate) => isWithin(real, realPathOrSelf(candidate)))
  if (root === undefined) return
  throw new LoopBotConfigError(
    `LOOPBOT_HOST_TOOLS=on refuses ${variable} ${path}: it lies under ${root}, which the host tools can write`,
    { variable },
  )
}
