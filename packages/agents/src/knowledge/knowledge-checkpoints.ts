/**
 * Versioned checkpoints of the knowledge file: a Git repository of its own in the directory that
 * holds the file, one commit per change, listed and restored by commit.
 *
 * Every command names the repository with `--git-dir` and `--work-tree`, so Git never walks up to a
 * repository that encloses the directory (the user's project): that one is neither read nor
 * written. Only the knowledge file and the `vault/` directory of its Markdown pages are ever staged. Hooks, signing and the user's identity are
 * switched off per command; no configuration file is changed and no remote is used.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   the only paths are the knowledge file the caller chose and the `.git` directory beside it */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

import { KnowledgeError } from './knowledge-types.js'
import { KNOWLEDGE_VAULT_DIRECTORY } from './knowledge-vault.js'

/** One commit of the knowledge file. */
export interface KnowledgeCheckpoint {
  /** The full commit hash. */
  readonly commit: string
  /** Epoch milliseconds: when the commit was made. */
  readonly at: number
  readonly message: string
}

/** The history of one knowledge file. */
export interface KnowledgeCheckpoints {
  /** The file the history is of. */
  readonly file: string
  /**
   * Commit the file as it is now, creating the repository on first use. Resolves `undefined` when
   * the file is absent or equal to the last checkpoint, so nothing was committed.
   */
  commit(message: string): Promise<KnowledgeCheckpoint | undefined>
  /** The checkpoints, newest first; `[]` before the first one. */
  list(limit?: number): Promise<KnowledgeCheckpoint[]>
  /** The file's text at `commit` (a full or abbreviated hash, at least 7 hex characters). */
  read(commit: string): Promise<string>
}

export interface CreateKnowledgeCheckpointsOptions {
  /** The Git executable. Default `git`, looked up on `PATH`. */
  readonly gitBinary?: string
  /** Each Git command is killed after this long. Default 20 000 ms. */
  readonly timeoutMs?: number
}

/**
 * A Git step failed. `code` is `KNOWLEDGE_GIT_MISSING` when the executable cannot be run (install
 * Git or pass `gitBinary`), `KNOWLEDGE_CHECKPOINT_NOT_FOUND` for a commit the history does not
 * hold, and `KNOWLEDGE_CHECKPOINT_FAILED` for any other failure, with Git's own message.
 */
export class KnowledgeCheckpointError extends KnowledgeError {
  override readonly name = 'KnowledgeCheckpointError'
  readonly directory: string

  constructor(
    directory: string,
    detail: string,
    code:
      | 'KNOWLEDGE_GIT_MISSING'
      | 'KNOWLEDGE_CHECKPOINT_FAILED'
      | 'KNOWLEDGE_CHECKPOINT_NOT_FOUND',
    options: { cause?: unknown } = {},
  ) {
    super(`knowledge checkpoints in ${directory}: ${detail}`, {
      code,
      isRetryable: code === 'KNOWLEDGE_CHECKPOINT_FAILED',
      ...options,
    })
    this.directory = directory
  }
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_LIST_LIMIT = 50
const COMMIT_PATTERN = /^[0-9a-f]{7,64}$/i
const FIELD = '\u001f'
const RECORD = '\u001e'
/** Per command: no hooks, no signing, a fixed identity, so the user's configuration plays no part. */
const SETTINGS = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'user.name=LoopZero knowledge',
  '-c',
  'user.email=knowledge@loopzero.invalid',
  '-c',
  'core.autocrlf=false',
]

/**
 * The checkpoints of `file`, kept in `<directory of file>/.git`. Nothing runs until the first call;
 * an existing repository at exactly that directory is reused, and one above it is never used.
 */
export function createKnowledgeCheckpoints(
  file: string,
  options: CreateKnowledgeCheckpointsOptions = {},
): KnowledgeCheckpoints {
  const directory = dirname(file)
  const name = basename(file)
  const gitDir = join(directory, '.git')
  const binary = options.gitBinary ?? 'git'
  const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const git = (args: readonly string[]): Promise<GitResult> =>
    runGit(
      binary,
      directory,
      [`--git-dir=${gitDir}`, `--work-tree=${directory}`, ...SETTINGS, ...args],
      timeout,
    )
  const ok = async (args: readonly string[]): Promise<string> => {
    const result = await git(args)
    if (result.code !== 0) {
      throw new KnowledgeCheckpointError(
        directory,
        `git ${args[0] ?? ''} exited ${String(result.code)}: ${result.stderr.trim() || result.stdout.trim()}`,
        'KNOWLEDGE_CHECKPOINT_FAILED',
      )
    }
    return result.stdout
  }
  const hasHead = async (): Promise<boolean> =>
    (await git(['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0

  // One Git command sequence at a time: two commits would race for the index lock.
  let chain: Promise<unknown> = Promise.resolve()
  const serialized = <T>(work: () => Promise<T>): Promise<T> => {
    const done = chain.then(work)
    chain = done.catch(() => undefined)
    return done
  }

  const list = async (limit: number): Promise<KnowledgeCheckpoint[]> => {
    if (!existsSync(gitDir) || !(await hasHead())) return []
    const out = await ok([
      'log',
      `--max-count=${String(limit)}`,
      `--format=%H${FIELD}%ct${FIELD}%s${RECORD}`,
      '--',
      name,
    ])
    return out
      .split(RECORD)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => {
        const [commit = '', seconds = '0', message = ''] = line.split(FIELD)
        return { commit, at: Number(seconds) * 1000, message }
      })
  }

  return {
    file,
    commit: (message) =>
      serialized(async () => {
        if (!existsSync(file)) return undefined
        if (!existsSync(gitDir)) await ok(['init', '--quiet'])
        // The vault's pages, when the store writes them, go in the same commit as the file;
        // `--all` stages a page a restore removed.
        const paths = existsSync(join(directory, KNOWLEDGE_VAULT_DIRECTORY))
          ? [name, KNOWLEDGE_VAULT_DIRECTORY]
          : [name]
        await ok(['add', '--all', '--force', '--', ...paths])
        const staged = await git(['diff', '--cached', '--quiet', '--', ...paths])
        if (staged.code === 0) return undefined
        if (staged.code !== 1) {
          throw new KnowledgeCheckpointError(
            directory,
            `git diff exited ${String(staged.code)}: ${staged.stderr.trim()}`,
            'KNOWLEDGE_CHECKPOINT_FAILED',
          )
        }
        await ok(['commit', '--quiet', '--no-verify', '-m', oneLine(message), '--', ...paths])
        const head = (await list(1)).at(0)
        if (head === undefined) {
          throw new KnowledgeCheckpointError(
            directory,
            'the commit is not in the log',
            'KNOWLEDGE_CHECKPOINT_FAILED',
          )
        }
        return head
      }),
    list: (limit = DEFAULT_LIST_LIMIT) => {
      if (!Number.isInteger(limit) || limit < 1) {
        return Promise.reject(
          new KnowledgeCheckpointError(
            directory,
            `limit must be a positive integer, got ${String(limit)}`,
            'KNOWLEDGE_CHECKPOINT_FAILED',
          ),
        )
      }
      return serialized(() => list(limit))
    },
    read: (commit) =>
      serialized(async () => {
        if (!COMMIT_PATTERN.test(commit)) {
          throw new KnowledgeCheckpointError(
            directory,
            `${JSON.stringify(commit)} is not a commit hash`,
            'KNOWLEDGE_CHECKPOINT_NOT_FOUND',
          )
        }
        const result = existsSync(gitDir) ? await git(['show', `${commit}:${name}`]) : undefined
        if (result?.code !== 0) {
          throw new KnowledgeCheckpointError(
            directory,
            `no checkpoint ${commit} of ${name}`,
            'KNOWLEDGE_CHECKPOINT_NOT_FOUND',
          )
        }
        return result.stdout
      }),
  }
}

interface GitResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

function runGit(
  binary: string,
  directory: string,
  args: readonly string[],
  timeout: number,
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      [...args],
      { cwd: directory, timeout, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr })
          return
        }
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOENT' || code === 'EACCES') {
          reject(
            new KnowledgeCheckpointError(
              directory,
              `the git executable ${JSON.stringify(binary)} cannot be run (${code}); install Git or pass gitBinary`,
              'KNOWLEDGE_GIT_MISSING',
              { cause: error },
            ),
          )
          return
        }
        if (typeof error.code === 'number') {
          resolve({ code: error.code, stdout, stderr })
          return
        }
        reject(
          new KnowledgeCheckpointError(
            directory,
            `git failed: ${error.message}`,
            'KNOWLEDGE_CHECKPOINT_FAILED',
            {
              cause: error,
            },
          ),
        )
      },
    )
  })
}

function oneLine(message: string): string {
  const line = message.replace(/\s+/g, ' ').trim()
  return line.length === 0 ? 'knowledge change' : line.slice(0, 200)
}
