import type { CustomTool } from 'loopzero-sdk'
import {
  type FilesystemOptionalOperation,
  type FilesystemProvider,
  supportsFilesystemOperation,
} from 'loopzero-sdk/filesystem'
import type { InteractiveBackend } from 'loopzero-sdk/interactive'
import { createSandboxBackend, type SandboxMode, type SandboxProvider } from 'loopzero-sdk/sandbox'
import {
  createApplyPatchTool,
  createEditFileTool,
  createGitDiffTool,
  createInteractiveShellTool,
  createListDirTool,
  createReadFileTool,
  createShellTool,
  createTodolistTool,
  createViewImageTool,
  createWebFetchTool,
  createWriteFileTool,
  createWriteStdinTool,
} from 'loopzero-sdk-tools'
import { createExtractDocumentTool } from 'loopzero-sdk-tools/extract-document'
import { createGithubLinkPreviewTool } from 'loopzero-sdk-tools/github-link-preview'
import { createReadPdfTool } from 'loopzero-sdk-tools/read-pdf'

import { bindToolScope, sandboxWritePolicy, type ToolScope } from '../tools/tool-scope.js'

import { WithheldBuiltinToolsCapability } from './agent-capabilities.js'
import { ToolsCapability } from './capabilities.js'
import { type OffTool, OffToolsCapability } from './capability.js'
import { CapabilityPreset } from './registry.js'
import { Toolset } from './toolset.js'

/** The named tiers of an assistant's tools: each one holds the tools of the one before it. */
export type AssistantAgentProfile = 'minimal' | 'messaging' | 'coding' | 'full'

export interface AssistantAgentPresetOptions {
  /** The root every tool reads from (and writes to, when the mode allows writes). */
  readonly toolRoot: string
  /** `read-only` registers no writer; the shell is registered only with `hostTools`. */
  readonly sandboxMode: SandboxMode
  /** Overrides the confinement; defaults to the sandbox backend of `sandboxMode` over `toolRoot`. */
  readonly sandbox?: SandboxProvider
  /** A scope the caller already bound (protected paths, another write root); replaces `toolRoot`, `sandbox` and the mode of the scope. */
  readonly scope?: ToolScope
  /** The shell and the writers are registered only when true. */
  readonly hostTools: boolean
  /** A `web_search` tool the caller built (only when a provider is configured). */
  readonly webSearch?: CustomTool
  /** The interactive backend (a PTY); without one no `interactive_shell` / `write_stdin`. */
  readonly interactive?: InteractiveBackend
  /** `when-enforced` registers `git_diff` when `gitRepository` and `sandboxEnforced` both hold; the default is `off`. */
  readonly gitDiff?: 'when-enforced' | 'off'
  /** The tool root is a git repository. */
  readonly gitRepository?: boolean
  /** The sandbox is a kernel sandbox, one that keeps repository-configured git helpers in the root. */
  readonly sandboxEnforced?: boolean
  /** Fetch for `web_fetch` and `github_link_preview`; defaults to the global one. */
  readonly fetchImpl?: typeof fetch
  /** The DNS lookup `web_fetch` screens a host with. */
  readonly lookup?: NonNullable<Parameters<typeof createWebFetchTool>[0]>['lookup']
  /** False leaves `view_image` out, for a wire that rejects an image in a tool result. */
  readonly imageResults?: boolean
  /** Tools appended after the preset's own. */
  readonly extra?: readonly CustomTool[]
  /**
   * Where the files live when they are not on this machine, such as the remote directory of an SSH
   * sandbox. `read_file`, `list_dir`, `write_file` and `edit_file` then read and write through it, so
   * they see what the shell sees. `view_image`, `read_pdf` and `extract_document` read through it when
   * it has `readFileBytes`, and `apply_patch` when it has `deleteFile` and `rename`; a backend without
   * those operations leaves the tool off with that reason rather than acting on a second, local copy.
   */
  readonly filesystem?: FilesystemProvider
  /** Narrows the registered tools to this tier; absent registers them all. */
  readonly profile?: AssistantAgentProfile
}

/** The tools {@link assistantAgentPreset} registers, the ones it leaves off with a reason, and the tiers. */
export interface AssistantAgentTools {
  readonly tools: CustomTool[]
  readonly off: OffTool[]
  readonly toolset: Toolset<CustomTool>
}

function scopeOf(
  o: Pick<AssistantAgentPresetOptions, 'toolRoot' | 'sandboxMode' | 'sandbox' | 'scope'>,
): ToolScope {
  return (
    o.scope ??
    bindToolScope({
      projectRoot: o.toolRoot,
      sandbox: o.sandbox ?? createSandboxBackend({ mode: o.sandboxMode, workDir: o.toolRoot }),
      mode: o.sandboxMode,
    })
  )
}

/** The overrides that route a file tool through `filesystem`, when one is given. */
function filesystemOf(o: Pick<AssistantAgentPresetOptions, 'filesystem'>): {
  filesystem?: FilesystemProvider
} {
  const given = o.filesystem
  if (given === undefined) return {}
  // As a provider function: the tools tell a backend from a provider by `instanceof`, and a backend
  // built against another installed copy of `loopzero-sdk` would be called as a function and throw.
  // A function is never mistaken for a backend (the same reason `tool-scope.ts` wraps the sandbox).
  return { filesystem: typeof given === 'function' ? given : () => given }
}

/**
 * The optional operations `filesystem` lacks among `needed`. A provider function is resolved per
 * request, so it cannot be checked here and is taken to have them; a missing one then fails the call
 * with the SDK's `FilesystemUnsupportedOperationError`, naming the operation.
 */
function missingOperations(
  given: FilesystemProvider,
  needed: readonly FilesystemOptionalOperation[],
): FilesystemOptionalOperation[] {
  if (typeof given === 'function') return []
  return needed.filter((op) => !supportsFilesystemOperation(given, op))
}

function lacksReason(missing: readonly FilesystemOptionalOperation[]): string {
  return `the configured filesystem has no ${missing.join(' or ')}, which it needs`
}

/**
 * `view_image` (unless the wire rejects images), `read_pdf` and `extract_document`. With a filesystem
 * backend they read through it, when it has `readFileBytes`; without that operation they are left off.
 */
function documentTools(
  scope: ToolScope,
  o: Pick<AssistantAgentPresetOptions, 'filesystem' | 'imageResults' | 'toolRoot'>,
  off: OffTool[],
): CustomTool[] {
  const missing =
    o.filesystem === undefined ? [] : missingOperations(o.filesystem, ['readFileBytes'])
  if (missing.length > 0) {
    for (const name of ['view_image', 'read_pdf', 'extract_document'])
      off.push({ name, reason: lacksReason(missing) })
    return []
  }
  const fs = filesystemOf(o)
  const image: CustomTool[] = []
  if (o.imageResults === false) {
    off.push({ name: 'view_image', reason: 'the model wire rejects an image in a tool result' })
  } else {
    image.push(scope.bind(createViewImageTool)(fs))
  }
  return [
    ...image,
    createReadPdfTool({ projectRoot: o.toolRoot, ...fs }),
    createExtractDocumentTool({ projectRoot: o.toolRoot, ...fs }),
  ]
}

/**
 * `write_file`, `edit_file` and `apply_patch` through the scope and the filesystem, when given.
 * `apply_patch` also deletes and moves files, so a filesystem without `deleteFile` and `rename` leaves it off.
 */
function writerTools(
  scope: ToolScope,
  o: Pick<AssistantAgentPresetOptions, 'filesystem'>,
  off: OffTool[],
): CustomTool[] {
  const fs = filesystemOf(o)
  // No `<file>.bak` beside an edited file in the user's tree (getloopscale/loopzero#162).
  const writers = [
    scope.bind(createWriteFileTool)(fs),
    scope.bind(createEditFileTool)({ ...fs, backup: false }),
  ]
  const missing =
    o.filesystem === undefined ? [] : missingOperations(o.filesystem, ['deleteFile', 'rename'])
  if (missing.length === 0) return [...writers, scope.bind(createApplyPatchTool)(fs)]
  off.push({ name: 'apply_patch', reason: lacksReason(missing) })
  return writers
}

function webFetchOf(o: Pick<AssistantAgentPresetOptions, 'fetchImpl' | 'lookup'>): CustomTool {
  return createWebFetchTool({
    ...(o.fetchImpl === undefined ? {} : { fetchImpl: o.fetchImpl }),
    ...(o.lookup === undefined ? {} : { lookup: o.lookup }),
  })
}

/** The read-only tools a script or a delegated worker may hold: read and list the root, fetch and search the web. */
export function assistantWorkerTools(
  o: Pick<AssistantAgentPresetOptions, 'toolRoot' | 'sandboxMode' | 'webSearch'> &
    Partial<
      Pick<AssistantAgentPresetOptions, 'sandbox' | 'scope' | 'fetchImpl' | 'lookup' | 'filesystem'>
    >,
): CustomTool[] {
  const scope = scopeOf(o)
  const fs = filesystemOf(o)
  const tools = [
    scope.bind(createReadFileTool)(fs),
    scope.bind(createListDirTool)(fs),
    webFetchOf(o),
  ]
  if (o.webSearch !== undefined) tools.push(o.webSearch)
  return tools
}

const WRITER_NAMES = ['write_file', 'edit_file', 'apply_patch']
const INTERACTIVE_NAMES = ['interactive_shell', 'write_stdin']

/**
 * The tools that act on the host: the writers (when the sandbox grants writes), the shell, and the
 * interactive pair (with a backend). Each one left out is reported in `off` with its reason.
 */
function hostToolsOf(
  scope: ToolScope,
  o: AssistantAgentPresetOptions,
  off: OffTool[],
): CustomTool[] {
  if (!o.hostTools) {
    const reason = 'host tools are off'
    for (const name of ['shell_exec', ...WRITER_NAMES, ...INTERACTIVE_NAMES])
      off.push({ name, reason })
    return []
  }
  const tools: CustomTool[] = []
  if (sandboxWritePolicy(o.sandboxMode, o.toolRoot).writes) {
    tools.push(...writerTools(scope, o, off))
  } else {
    for (const name of WRITER_NAMES)
      off.push({ name, reason: `the ${o.sandboxMode} sandbox grants no writes` })
  }
  // `sandbox` comes from the bound scope, so the shell cannot be assembled unconfined.
  tools.push(scope.bind(createShellTool)())
  if (o.interactive === undefined) {
    for (const name of INTERACTIVE_NAMES)
      off.push({ name, reason: 'no interactive backend was supplied' })
    return tools
  }
  const backend = o.interactive
  // A provider function, not the backend: the SDK tells the two apart by `instanceof`.
  const interactive = () => backend
  return [
    ...tools,
    createInteractiveShellTool({ interactive }),
    createWriteStdinTool({ interactive }),
  ]
}

/** The tool half of {@link assistantAgentPreset}, for a consumer that composes its own agent around the tools. */
export function assistantAgentTools(o: AssistantAgentPresetOptions): AssistantAgentTools {
  const scope = scopeOf(o)
  const fs = filesystemOf(o)
  const off: OffTool[] = []
  const tools: CustomTool[] = [
    scope.bind(createReadFileTool)(fs),
    scope.bind(createListDirTool)(fs),
    ...documentTools(scope, o, off),
    createGithubLinkPreviewTool({
      ...(o.fetchImpl === undefined ? {} : { fetchImpl: o.fetchImpl }),
    }),
    webFetchOf(o),
    // The todolist types its handler with the todo input union; the SDK validates the model's
    // arguments against the tool's own `inputSchema` first, so the wider type is safe.
    createTodolistTool(),
  ]
  if (o.webSearch === undefined) {
    off.push({ name: 'web_search', reason: 'no search provider is configured' })
  } else {
    tools.push(o.webSearch)
  }
  if (o.gitDiff === 'when-enforced' && o.gitRepository === true && o.sandboxEnforced === true) {
    tools.push(scope.bind(createGitDiffTool)())
  } else {
    off.push({
      name: 'git_diff',
      reason:
        o.gitDiff === 'when-enforced'
          ? 'it needs a git repository under an enforced sandbox'
          : 'it was not asked for',
    })
  }
  tools.push(...hostToolsOf(scope, o, off), ...(o.extra ?? []))

  const has = new Set(tools.map((tool) => tool.name))
  const only = (names: readonly string[]): string[] => names.filter((name) => has.has(name))
  const coding = tools.map((tool) => tool.name).filter((name) => !INTERACTIVE_NAMES.includes(name))
  const toolset = Toolset.from(tools, {
    minimal: only(['read_file', 'list_dir']),
    messaging: only(['read_file', 'list_dir', 'web_fetch', 'web_search']),
    coding,
    full: [...has],
  })
  return {
    tools: o.profile === undefined ? tools : [...toolset.narrow(o.profile).all()],
    off,
    toolset,
  }
}

/**
 * A chat assistant, as ONE capability: read, list, document, web and todolist tools always; the shell
 * and the writers only with host tools (the writers not in `read-only`); the SDK's built-in shell
 * withheld; every tool left out reported with its reason. Approval is left to the caller.
 */
export function assistantAgentPreset(o: AssistantAgentPresetOptions): CapabilityPreset {
  const { tools, off } = assistantAgentTools(o)
  return new CapabilityPreset('preset:assistant-agent', [
    new ToolsCapability(tools),
    new OffToolsCapability(off),
    new WithheldBuiltinToolsCapability(['shell']),
  ])
}
