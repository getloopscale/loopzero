import { execFile } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'

import { isNonBlankString, isRecord, openJsonRecords } from './json-records.js'
import { SessionError } from './session-error.js'

/** A project an app registers: an id the agent names it by, and the directory it lives in. */
export interface ProjectDefinition {
  readonly id: string
  /** Shown to the agent and the owner; the id when absent. */
  readonly name?: string
  /** Absolute path of the project's directory, usually a git repository. */
  readonly directory: string
}

/** A registered project as the agent and the owner see it. */
export interface RegisteredProject {
  readonly id: string
  readonly name: string
  readonly directory: string
  /** Whether the directory is a git repository, so a session gets a checkout of its own. */
  readonly repository: boolean
  /** `git remote get-url origin`, when the repository has one. */
  readonly originUrl?: string
}

/** A session moved into a project, and where it now works. */
export interface SessionProjectBinding {
  readonly sessionKey: string
  readonly projectId: string
  /** The session's working directory: its own checkout of a repository, or the project's directory. */
  readonly directory: string
  /** The session's own branch, for a repository. */
  readonly branch?: string
  /** The commit or ref the branch started from. */
  readonly base?: string
  readonly boundAt: number
}

/** Runs `git` with `args` in `cwd`; resolves its stdout, rejects on a non-zero exit. */
export type GitRunner = (args: readonly string[], cwd: string) => Promise<string>

export interface SessionProjectsOptions {
  readonly projects: readonly ProjectDefinition[]
  /** Where the bindings are kept, so a session stays in its project across a restart. */
  readonly file: string
  /** Under which the managed checkouts are made: `<worktreesDir>/<projectId>/<session>`. */
  readonly worktreesDir: string
  readonly clock?: () => number
  /** Default: the `git` on the PATH, with a 60 s timeout per call. */
  readonly git?: GitRunner
  /** The files read as the project's instructions, first found wins. Default: AGENTS.md, CLAUDE.md. */
  readonly instructionFiles?: readonly string[]
  /** The most instruction text carried into a session's context. Default: 16 000. */
  readonly maxInstructionChars?: number
}

export interface SessionProjects {
  /** The registered projects, in the order they were given. */
  list(): Promise<RegisteredProject[]>
  bindingOf(sessionKey: string): SessionProjectBinding | undefined
  /**
   * Move a session into a project, once: a repository gets a managed checkout on a branch of the
   * session's own, started from the project's default branch; a plain directory is used as it is.
   * `unknown_project` for an id not registered, `already_bound` for a session already moved,
   * `git_failed` when the checkout could not be made.
   */
  move(sessionKey: string, projectId: string): Promise<SessionProjectBinding>
  /**
   * What a bound session's agent is told: the project, where it works, and the project's instruction
   * file. `undefined` for a session in no project.
   */
  contextFor(sessionKey: string): string | undefined
}

const DEFAULT_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const
const DEFAULT_INSTRUCTION_CHARS = 16_000
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

const execFileAsync = promisify(execFile)

/** The `git` on the PATH, 60 s per call, its stderr carried in the error. */
const systemGit: GitRunner = async (args, cwd) => {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    timeout: 60_000,
    maxBuffer: 1 << 20,
  })
  return stdout
}

function readBinding(raw: unknown, fail: (detail: string) => never): SessionProjectBinding {
  if (!isRecord(raw)) return fail('is not an object')
  for (const key of ['sessionKey', 'projectId', 'directory'] as const) {
    if (!isNonBlankString(raw[key])) fail(`has no ${key}`)
  }
  if (typeof raw.boundAt !== 'number') fail('has no boundAt')
  for (const key of ['branch', 'base'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'string')
      fail(`has a ${key} that is not a string`)
  }
  return raw as unknown as SessionProjectBinding
}

/** Check the definitions once: a bad one is `invalid_input` naming it, before anything is opened. */
function checkDefinitions(projects: readonly ProjectDefinition[]): void {
  const seen = new Set<string>()
  for (const project of projects) {
    if (!PROJECT_ID.test(project.id)) {
      throw new SessionError(
        'invalid_input',
        `project id ${JSON.stringify(project.id)} must be letters, digits, dot, dash or underscore, 1 to 64 long`,
      )
    }
    if (seen.has(project.id))
      throw new SessionError('invalid_input', `project id ${project.id} is registered twice`)
    seen.add(project.id)
    if (!isAbsolute(project.directory)) {
      throw new SessionError(
        'invalid_input',
        `project ${project.id}: ${project.directory} is not an absolute path`,
      )
    }
    let directory = false
    try {
      directory = statSync(project.directory).isDirectory()
    } catch {
      directory = false
    }
    if (!directory)
      throw new SessionError(
        'invalid_input',
        `project ${project.id}: ${project.directory} is not a directory`,
      )
  }
}

/** A session key as one path and branch segment: what git and the file system both accept. */
function slugOf(sessionKey: string): string {
  const replaced = sessionKey.replace(/[^A-Za-z0-9._-]+/g, '-')
  // No leading or trailing dash or dot: git refuses a branch segment that starts with one.
  let start = 0
  let end = replaced.length
  while (start < end && '-.'.includes(replaced[start] ?? '')) start += 1
  while (end > start && '-.'.includes(replaced[end - 1] ?? '')) end -= 1
  const slug = replaced.slice(start, end)
  return (slug === '' ? 'session' : slug).slice(0, 80)
}

const gitMessage = (error: unknown): string => {
  const stderr = (error as { stderr?: unknown }).stderr
  const detail =
    typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : (error as Error).message
  return detail.split('\n').slice(0, 5).join(' ')
}

/**
 * The projects an app registers and the sessions bound to them. A session moves into a project at
 * most once, as OpenClaw's `session_project` does: the binding is kept in `file`, and a repository
 * gives the session a managed git worktree on its own branch, so two sessions never edit one
 * checkout. The app reads `bindingOf` to point the session's tools at `directory`, and puts
 * `contextFor` into the session's prompt.
 */
export function openSessionProjects(options: SessionProjectsOptions): SessionProjects {
  checkDefinitions(options.projects)
  const byId = new Map(options.projects.map((project) => [project.id, project]))
  const records = openJsonRecords(
    options.file,
    'bindings',
    readBinding,
    (binding) => binding.sessionKey,
  )
  const git = options.git ?? systemGit
  const clock = options.clock ?? Date.now
  const instructionFiles = options.instructionFiles ?? DEFAULT_INSTRUCTION_FILES
  const maxInstructionChars = options.maxInstructionChars ?? DEFAULT_INSTRUCTION_CHARS
  const isRepository = (directory: string): boolean => existsSync(join(directory, '.git'))
  const nameOf = (projectId: string): string => byId.get(projectId)?.name ?? projectId
  const moving = new Set<string>()

  const defaultBase = async (directory: string): Promise<string> => {
    try {
      const remote = (
        await git(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], directory)
      ).trim()
      if (remote !== '') return remote
    } catch {
      // No remote default branch: the repository's own HEAD is its default.
    }
    return 'HEAD'
  }

  const instructionsOf = (directory: string): { file: string; text: string } | undefined => {
    for (const file of instructionFiles) {
      const path = join(directory, file)
      if (!existsSync(path)) continue
      const text = readFileSync(path, 'utf8')
      return {
        file,
        text:
          text.length > maxInstructionChars
            ? `${text.slice(0, maxInstructionChars)}\n[... cut at ${String(maxInstructionChars)} characters]`
            : text,
      }
    }
    return undefined
  }

  return {
    async list() {
      return Promise.all(
        options.projects.map(async (project) => {
          const repository = isRepository(project.directory)
          let originUrl: string | undefined
          if (repository) {
            try {
              originUrl =
                (await git(['remote', 'get-url', 'origin'], project.directory)).trim() || undefined
            } catch {
              originUrl = undefined
            }
          }
          return {
            id: project.id,
            name: project.name ?? project.id,
            directory: project.directory,
            repository,
            ...(originUrl === undefined ? {} : { originUrl }),
          }
        }),
      )
    },
    bindingOf: (key) => records.get(key),
    async move(sessionKey, projectId) {
      const project = byId.get(projectId)
      if (project === undefined) {
        const known = options.projects.map((entry) => entry.id).join(', ')
        const hint = known === '' ? '' : '; registered: ' + known
        throw new SessionError(
          'unknown_project',
          `no project ${JSON.stringify(projectId)} is registered${hint}`,
        )
      }
      const held = records.get(sessionKey)
      if (held !== undefined || moving.has(sessionKey)) {
        throw new SessionError(
          'already_bound',
          `this session already works in project ${held?.projectId ?? projectId}; a session moves only once, so start a new session for another project`,
        )
      }
      moving.add(sessionKey)
      try {
        if (!isRepository(project.directory)) {
          const binding: SessionProjectBinding = {
            sessionKey,
            projectId,
            directory: project.directory,
            boundAt: clock(),
          }
          await records.set(sessionKey, binding)
          return binding
        }
        const base = await defaultBase(project.directory)
        const suffix = clock().toString(36)
        const slug = slugOf(sessionKey)
        const branch = `session/${slug}-${suffix}`
        const parent = join(options.worktreesDir, projectId)
        const directory = join(parent, `${slug}-${suffix}`)
        await mkdir(parent, { recursive: true, mode: 0o700 })
        try {
          await git(['worktree', 'add', '-b', branch, directory, base], project.directory)
        } catch (error) {
          throw new SessionError(
            'git_failed',
            `could not make a checkout of project ${projectId} on branch ${branch} from ${base}: ${gitMessage(error)}`,
            { cause: error },
          )
        }
        const binding: SessionProjectBinding = {
          sessionKey,
          projectId,
          directory,
          branch,
          base,
          boundAt: clock(),
        }
        await records.set(sessionKey, binding)
        return binding
      } finally {
        moving.delete(sessionKey)
      }
    },
    contextFor(sessionKey) {
      const binding = records.get(sessionKey)
      if (binding === undefined) return undefined
      const where =
        binding.branch === undefined
          ? `in the directory ${binding.directory}`
          : `in its own checkout ${binding.directory}, on the branch ${binding.branch} (started from ${binding.base ?? 'the default branch'})`
      const lines = [
        `This conversation works on the project "${nameOf(binding.projectId)}" (id ${binding.projectId}), ${where}.`,
        'Your file and shell tools act on that directory; paths you give them are relative to it.',
      ]
      const found = existsSync(binding.directory) ? instructionsOf(binding.directory) : undefined
      if (found !== undefined) {
        lines.push(
          '',
          `The project's instructions, from its ${found.file}, follow inside the project-instructions tags.`,
          '<project-instructions>',
          found.text.split('</project-instructions>').join('<\\/project-instructions>'),
          '</project-instructions>',
        )
      }
      return lines.join('\n')
    },
  }
}
