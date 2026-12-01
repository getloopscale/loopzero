import { spawn as nodeSpawn } from 'node:child_process'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { shellEscapePosix } from 'loopzero-sdk/sandbox'

import {
  prepareWorkspace,
  type RecipeExec,
  type WorkspaceFiles,
  type WorkspaceRecipe,
} from '../bridge/prepare-workspace.js'
import { buildSshArgs, validateSshTarget, type SshSpawn, type SshTarget } from './ssh-sandbox.js'

/** A remote command of an {@link SshCheckout} that exited non-zero, or an `ssh` that could not run. */
export class SshCheckoutError extends LoopZeroAgentError {
  override readonly name = 'SshCheckoutError'

  constructor(
    message: string,
    /** What the checkout was doing: `provision`, `git`, `export` or `dispose`. */
    readonly step: 'provision' | 'git' | 'export' | 'dispose',
    /** The exit code of the remote command; `null` when `ssh` itself did not run. */
    readonly exitCode: number | null,
  ) {
    super(message)
  }
}

/**
 * A disposable git checkout on a remote host, made from a bundle of the local repository. The
 * directory is the host's own, so the tools that act on it (an {@link SshSandbox} and an
 * `SshFilesystem` built from {@link SshCheckout.target}) run there, and only a git bundle crosses back.
 */
export interface SshCheckout {
  /** The checkout's absolute path on the remote host. */
  readonly path: string
  /** The connection target with `remoteWorkDir` set to the checkout, for the tools that act on it. */
  readonly target: SshTarget
  /** Runs `git <args>` in the checkout and returns its stdout. Throws {@link SshCheckoutError} on a non-zero exit. */
  git(args: readonly string[]): Promise<string>
  /** A git bundle of the checkout's `HEAD`, to fetch locally. */
  exportBundle(): Promise<Buffer>
  /**
   * Detects and runs the repository's environment recipe (a devcontainer's lifecycle commands, a
   * setup script, a lockfile install) in the checkout on the host: detection reads the host's files
   * and every command runs there. Resolves to the recipe, or `undefined` when there is none; a
   * failed command rejects with `WorkspaceRecipeError` naming the stage, its stderr in the message.
   */
  prepareEnvironment(options?: {
    readonly setupScripts?: readonly string[]
    readonly timeoutMs?: number
  }): Promise<WorkspaceRecipe | undefined>
  /** Removes the checkout's directory from the host. Safe to call once after success or failure. */
  dispose(): Promise<void>
}

export interface OpenSshCheckoutOptions {
  /** A name for the checkout's directory: letters, digits, `.`, `_` and `-`. */
  readonly id: string
  /** A git bundle (`git bundle create`) of the commit to check out. */
  readonly bundle: Buffer
  /** Author identity of the commits made in the checkout. Default `loopzero` at `loopzero@localhost`. */
  readonly author?: { readonly name: string; readonly email: string }
  /** Replaces `child_process.spawn` (tests). */
  readonly spawn?: SshSpawn
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

interface RemoteResult {
  readonly code: number | null
  readonly stdout: Buffer
  readonly stderr: string
}

function runRemote(
  target: SshTarget,
  spawn: SshSpawn,
  command: string,
  input?: Buffer,
  signal?: AbortSignal,
): Promise<RemoteResult> {
  return new Promise((resolve) => {
    const child = spawn(target.sshBin ?? 'ssh', buildSshArgs(target, command), {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // Closing the connection ends the command's channel; sshd then hangs up on its session.
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
    const out: Buffer[] = []
    let err = ''
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => (err += chunk.toString()))
    child.once('error', (error) => {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: error.message })
    })
    child.once('close', (code) => {
      resolve({ code, stdout: Buffer.concat(out), stderr: err })
    })
    child.stdin?.end(input)
  })
}

/** What a failed remote command said: its stderr, or its exit status when it printed nothing. */
function failureDetail(result: RemoteResult): string {
  return result.stderr.trim() || `exit ${String(result.code)}`
}

/**
 * Makes a fresh directory under `target.remoteWorkDir` on the host, uploads `bundle` over the same
 * ssh connection settings the sandbox uses (host key checking on, key only), and clones it there.
 * The host needs `git`, `mktemp` and a POSIX shell. A failure removes what was made and throws
 * {@link SshCheckoutError} with the remote stderr.
 */
export async function openSshCheckout(
  target: SshTarget,
  options: OpenSshCheckoutOptions,
): Promise<SshCheckout> {
  validateSshTarget(target)
  if (!SAFE_ID.test(options.id) || options.id.includes('..')) {
    throw new SshCheckoutError(
      `unsafe checkout id: ${JSON.stringify(options.id)}`,
      'provision',
      null,
    )
  }
  const spawn = options.spawn ?? nodeSpawn
  const author = options.author ?? { name: 'loopzero', email: 'loopzero@localhost' }
  const base = shellEscapePosix(target.remoteWorkDir)
  const made = await runRemote(
    target,
    spawn,
    // A failed upload or clone removes the directory it made before the command exits non-zero.
    `dir=$(mktemp -d ${base}/loopzero-checkout-${options.id}-XXXXXX) || exit 1; ` +
      `{ cat > "$dir/source.bundle" && git clone -q "$dir/source.bundle" "$dir/checkout" && rm "$dir/source.bundle"; } || { rm -rf "$dir"; exit 1; }; printf %s "$dir"`,
    options.bundle,
  )
  const dir = made.stdout.toString().trim()
  if (made.code !== 0 || !dir.startsWith('/')) {
    throw new SshCheckoutError(
      `could not make a checkout on ${target.host}: ${failureDetail(made)}`,
      'provision',
      made.code,
    )
  }
  const path = `${dir}/checkout`
  const inCheckout = (command: string) => `cd ${shellEscapePosix(path)} && ${command}`
  const git = async (args: readonly string[]): Promise<string> => {
    const identity = ['-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`]
    const result = await runRemote(
      target,
      spawn,
      inCheckout(['git', ...identity, ...args].map(shellEscapePosix).join(' ')),
    )
    if (result.code !== 0) {
      throw new SshCheckoutError(
        `git ${args.join(' ')} failed on ${target.host}: ${failureDetail(result)}`,
        'git',
        result.code,
      )
    }
    return result.stdout.toString()
  }
  // The recipe's view of the host: detection reads files there, and each command runs there.
  const files: WorkspaceFiles = {
    exists: async (file) =>
      (await runRemote(target, spawn, `test -e ${shellEscapePosix(file)}`)).code === 0,
    readText: async (file) => {
      const result = await runRemote(target, spawn, `cat ${shellEscapePosix(file)}`)
      if (result.code !== 0)
        throw new Error(`cannot read ${file} on ${target.host}: ${failureDetail(result)}`)
      return result.stdout.toString()
    },
  }
  const exec: RecipeExec = async (command, cwd, signal) => {
    const line = typeof command === 'string' ? command : command.map(shellEscapePosix).join(' ')
    const result = await runRemote(
      target,
      spawn,
      `cd ${shellEscapePosix(cwd)} && ${line}`,
      undefined,
      signal,
    )
    if (result.code !== 0)
      throw new Error(result.stderr.trim() || `exited ${String(result.code)} on ${target.host}`)
  }
  let disposed = false
  return {
    path,
    target: { ...target, remoteWorkDir: path },
    git,
    async exportBundle() {
      // A file first, then its bytes: `git bundle create -` is not in every git a host may have.
      const result = await runRemote(
        target,
        spawn,
        inCheckout(
          'git bundle create -q ../export.bundle HEAD && cat ../export.bundle && rm ../export.bundle',
        ),
      )
      if (result.code !== 0) {
        throw new SshCheckoutError(
          `could not bundle the checkout on ${target.host}: ${failureDetail(result)}`,
          'export',
          result.code,
        )
      }
      return result.stdout
    },
    prepareEnvironment: (prepare = {}) =>
      prepareWorkspace(path, {
        exec,
        files,
        ...(prepare.setupScripts === undefined ? {} : { setupScripts: prepare.setupScripts }),
        ...(prepare.timeoutMs === undefined ? {} : { timeoutMs: prepare.timeoutMs }),
      }),
    async dispose() {
      if (disposed) return
      disposed = true
      const result = await runRemote(target, spawn, `rm -rf ${shellEscapePosix(dir)}`)
      if (result.code !== 0) {
        throw new SshCheckoutError(
          `could not remove ${dir} on ${target.host}: ${failureDetail(result)}`,
          'dispose',
          result.code,
        )
      }
    },
  }
}
