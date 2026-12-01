/* eslint-disable security/detect-non-literal-fs-filename --
   every path read here is `directory` joined with a file name that passed `FILE_NAME` (relative,
   no traversal); the operator chose `directory`, and no path comes from a prompt or a model answer */
import { lstatSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize, parse, sep } from 'node:path'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/**
 * Shared instruction files for a chosen set of agents, added to their system prompt without
 * editing any agent's own files (`AGENTS.md`, `SOUL.md`, ...). Each agent keeps its own
 * instructions; the guidance goes before (`prepend`) or after (`append`) them.
 *
 * The files are read once, by `loadAgentGuidance`: the returned snapshot never reads the disk again,
 * so an edited file takes effect when the product loads the guidance again (a restart or a reload),
 * never in the middle of a conversation.
 */
export interface AgentGuidanceConfig {
  /** Absolute, operator-controlled directory outside any agent-writable workspace. */
  readonly directory: string
  /** 1 to 64 distinct, exact, case-sensitive agent ids that receive the guidance. */
  readonly agents: readonly string[]
  /** Relative file names placed before the agent's own instructions, in this order. */
  readonly prepend?: readonly string[]
  /** Relative file names placed after the agent's own instructions, in this order. */
  readonly append?: readonly string[]
}

/** What one agent receives: the joined text of each placement, absent when it has no file. */
export interface AgentGuidanceContribution {
  readonly prepend?: string
  readonly append?: string
}

/** The snapshot `loadAgentGuidance` read. */
export interface AgentGuidance {
  /** The agents the guidance is for, as configured. */
  readonly agents: readonly string[]
  /** The contribution for `agentId`, or `undefined` for an agent that is not listed (or no id). */
  contributionFor(agentId: string | undefined): AgentGuidanceContribution | undefined
  /** `systemPrompt` with the contribution for `agentId` around it; unchanged for an unlisted agent. */
  apply(systemPrompt: string, agentId: string | undefined): string
}

/** Most files across both placements. */
export const AGENT_GUIDANCE_MAX_FILES = 8
/** Largest single file, in bytes. */
export const AGENT_GUIDANCE_MAX_FILE_BYTES = 16 * 1024
/** Largest combined contribution in bytes, the two newlines between files of a placement included. */
export const AGENT_GUIDANCE_MAX_TOTAL_BYTES = 64 * 1024
const MAX_AGENTS = 64
const MAX_AGENT_ID = 128
const MAX_FILE_NAME = 256
const FILE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/

/**
 * A configuration or a file the guidance refuses. The message never carries a path or a file's
 * content: a file is named by its position in the configuration (1 is the first `prepend` file),
 * because the directory and the instructions are the operator's, and an error can reach a log or a
 * chat.
 */
export class AgentGuidanceError extends LoopZeroAgentError {
  override readonly name = 'AgentGuidanceError'

  constructor(detail: string) {
    super(`agent guidance: ${detail}`, { code: 'AGENT_GUIDANCE_INVALID', isRetryable: false })
  }
}

type Placement = 'prepend' | 'append'

interface GuidanceFile {
  readonly name: string
  readonly placement: Placement
}

function validAgentId(id: unknown): id is string {
  return typeof id === 'string' && id.trim() !== '' && id === id.trim() && id.length <= MAX_AGENT_ID
}

function validFileName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length <= MAX_FILE_NAME &&
    FILE_NAME.test(name) &&
    name.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  )
}

function parseConfig(config: AgentGuidanceConfig): {
  directory: string
  agents: readonly string[]
  files: GuidanceFile[]
} {
  const { directory, agents } = config as Partial<AgentGuidanceConfig>
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')) {
    throw new AgentGuidanceError('directory must be an absolute operator-controlled path')
  }
  if (
    !Array.isArray(agents) ||
    agents.length === 0 ||
    agents.length > MAX_AGENTS ||
    !agents.every(validAgentId) ||
    new Set(agents).size !== agents.length
  ) {
    throw new AgentGuidanceError(
      `agents must contain 1 to ${String(MAX_AGENTS)} distinct explicit agent ids`,
    )
  }
  const files: GuidanceFile[] = []
  for (const placement of ['prepend', 'append'] as const) {
    const names: unknown = config[placement] ?? []
    if (!Array.isArray(names) || !names.every(validFileName)) {
      throw new AgentGuidanceError(
        `${placement} must contain relative file names without traversal`,
      )
    }
    for (const name of names) files.push({ name, placement })
  }
  if (files.length === 0 || files.length > AGENT_GUIDANCE_MAX_FILES) {
    throw new AgentGuidanceError(
      `configure 1 to ${String(AGENT_GUIDANCE_MAX_FILES)} instruction files in total`,
    )
  }
  if (new Set(files.map(({ name }) => name)).size !== files.length) {
    throw new AgentGuidanceError('instruction file names must not repeat across either placement')
  }
  return { directory: normalize(directory), agents: [...agents], files }
}

/** Throws when any directory from the filesystem root down to `dir` is a link or not a directory. */
function assertPlainAncestry(dir: string): void {
  const { root } = parse(dir)
  let current = root
  for (const part of dir
    .slice(root.length)
    .split(sep)
    .filter((segment) => segment !== '')) {
    current = join(current, part)
    const stat = lstatSync(current)
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error('linked or non-directory ancestor')
  }
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/** The text of one instruction file, or a throw for anything but a small plain UTF-8 file. */
function readInstructionFile(path: string): string {
  assertPlainAncestry(dirname(path))
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > AGENT_GUIDANCE_MAX_FILE_BYTES) {
    throw new Error('not a single-linked regular file within the size limit')
  }
  const bytes = readFileSync(path)
  if (bytes.byteLength > AGENT_GUIDANCE_MAX_FILE_BYTES) throw new Error('file grew past the limit')
  const text = decoder.decode(bytes)
  if (text.trim() === '' || text.includes('\0')) throw new Error('empty or NUL text')
  return text
}

/**
 * Reads every configured file now and returns the snapshot. The whole contribution is refused when
 * one file fails, so an agent never receives part of the guidance: a missing, empty, oversized,
 * non-UTF-8 or NUL-holding file, a symbolic or hard link, a linked ancestor directory, a name with
 * traversal, or a combined size over `AGENT_GUIDANCE_MAX_TOTAL_BYTES` throws `AgentGuidanceError`.
 *
 * These checks are not a filesystem sandbox: keep the directory where agents cannot write.
 * Guidance shapes what the model is told; it is not a policy gate and does not grant or deny tools.
 *
 * @example
 * ```ts
 * const guidance = loadAgentGuidance({ directory: '/srv/agent-guidance', agents: ['main', 'research'], append: ['instructions.md'] })
 * const systemPrompt = guidance.apply(ownPrompt, 'research')
 * ```
 */
export function loadAgentGuidance(config: AgentGuidanceConfig): AgentGuidance {
  const { directory, agents, files } = parseConfig(config)
  const chunks: Record<Placement, string[]> = { prepend: [], append: [] }
  let bytes = 0
  for (const [index, file] of files.entries()) {
    let text: string
    try {
      text = readInstructionFile(join(directory, file.name))
    } catch {
      // The native error names the path, and a decoding error can quote the bytes.
      throw new AgentGuidanceError(
        `instruction file ${String(index + 1)} could not be loaded; it must be a readable, nonempty UTF-8 regular file of at most ${String(AGENT_GUIDANCE_MAX_FILE_BYTES)} bytes with no symbolic or hard links`,
      )
    }
    bytes += Buffer.byteLength(text) + (chunks[file.placement].length > 0 ? 2 : 0)
    if (bytes > AGENT_GUIDANCE_MAX_TOTAL_BYTES) {
      throw new AgentGuidanceError(
        `combined instructions exceed ${String(AGENT_GUIDANCE_MAX_TOTAL_BYTES)} bytes`,
      )
    }
    chunks[file.placement].push(text)
  }
  const contribution: AgentGuidanceContribution = {
    ...(chunks.prepend.length > 0 ? { prepend: chunks.prepend.join('\n\n') } : {}),
    ...(chunks.append.length > 0 ? { append: chunks.append.join('\n\n') } : {}),
  }
  const selected = new Set(agents)
  const contributionFor = (agentId: string | undefined): AgentGuidanceContribution | undefined =>
    agentId !== undefined && selected.has(agentId) ? contribution : undefined
  return {
    agents,
    contributionFor,
    apply(systemPrompt, agentId) {
      const given = contributionFor(agentId)
      if (given === undefined) return systemPrompt
      return [given.prepend, systemPrompt, given.append]
        .filter((part): part is string => part !== undefined && part !== '')
        .join('\n\n')
    },
  }
}
