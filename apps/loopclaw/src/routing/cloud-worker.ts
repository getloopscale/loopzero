/**
 * Cloud workers (OC-83, B-395): a delegated coding task runs on a provisioned, disposable machine,
 * its commit is brought back onto a task branch of the instance's repository, and the machine is
 * torn down. A `CloudMachineProvider` is the seam to a real provider; the default one provisions a
 * throwaway clone, so the protocol (provision, prepare, dispatch, result return, teardown) runs everywhere.
 * The checkout is prepared by the repository's environment recipe (OC-123) before the worker starts.
 * `sshMachineProvider` puts the checkout on a remote host instead, where the worker's tools act.
 */
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { openSshCheckout, type SshSpawn, type SshTarget } from 'loopzero-agents/sandbox-backends'

import { prepareEnvironment, SETUP_SCRIPTS, type RecipeExec } from './environment-recipe.js'

const run = promisify(execFile)

export interface CloudMachine {
  /** The checkout on the machine that the worker edits. */
  readonly path: string
  /** Where the instance fetches the worker's commits from (a git URL or path); unused when `bundle` is set. */
  readonly remote: string
  /** Dispose of the machine; must be safe to call once after success or failure. */
  teardown(): Promise<void>
  /** Runs git in the checkout on the machine; absent, git runs here on `path`. */
  readonly git?: (args: readonly string[]) => Promise<string>
  /** A git bundle of the checkout's HEAD, fetched here in place of `remote`. */
  readonly bundle?: () => Promise<Buffer>
  /** The ssh target whose working directory is the checkout: the worker's tools act there, not here. */
  readonly toolTarget?: SshTarget
  /** Runs the environment recipe on the machine; absent, it runs here on `path` (a local checkout only). */
  readonly prepareEnvironment?: () => Promise<{ readonly source: string } | undefined>
}

export interface CloudMachineProvider {
  provision(request: { id: string; repo: string }): Promise<CloudMachine>
}

/** The default provider: a clone of the repository in a fresh temporary directory. */
export function cloneMachineProvider(root: string): CloudMachineProvider {
  return {
    async provision({ id, repo }) {
      await mkdir(root, { recursive: true })
      const dir = await mkdtemp(join(root, `${id}-`))
      const path = join(dir, 'checkout')
      try {
        await run('git', ['clone', '-q', repo, path])
      } catch (error) {
        await rm(dir, { recursive: true, force: true })
        throw error
      }
      return { path, remote: path, teardown: () => rm(dir, { recursive: true, force: true }) }
    },
  }
}

/**
 * A provider of disposable checkouts on a remote host over ssh (OC-83): each task gets a fresh
 * directory there holding a clone of the repository's HEAD, sent as a git bundle; the worker's file
 * tools and shell act on that directory through the ssh backend, the commit comes back as a bundle,
 * and the directory is removed. The host needs git and a POSIX shell; its key is checked as the ssh
 * sandbox checks it. The environment recipe is detected and run there, on the host.
 */
export function sshMachineProvider(target: SshTarget, spawn?: SshSpawn): CloudMachineProvider {
  return {
    async provision({ id, repo }) {
      const staging = await mkdtemp(join(tmpdir(), 'loopclaw-cloud-bundle-'))
      try {
        const file = join(staging, 'source.bundle')
        await run('git', ['-C', repo, 'bundle', 'create', '-q', file, 'HEAD'])
        const checkout = await openSshCheckout(target, {
          id,
          bundle: await readFile(file),
          author: { name: 'loopclaw', email: 'loopclaw@localhost' },
          ...(spawn === undefined ? {} : { spawn }),
        })
        return {
          path: checkout.path,
          remote: `${target.user}@${target.host}:${checkout.path}`,
          git: checkout.git,
          bundle: checkout.exportBundle,
          toolTarget: checkout.target,
          prepareEnvironment: () => checkout.prepareEnvironment({ setupScripts: SETUP_SCRIPTS }),
          teardown: checkout.dispose,
        }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    },
  }
}

export interface CloudRunResult {
  readonly branch: string
  readonly committed: boolean
  /** The environment recipe that prepared the checkout, when the repository has one. */
  readonly recipe?: string
}

export function createCloudRunner(options: { repo: string; provider: CloudMachineProvider; exec?: RecipeExec }) {
  const git = (cwd: string, ...args: string[]) =>
    run('git', ['-C', cwd, '-c', 'user.name=loopclaw', '-c', 'user.email=loopclaw@localhost', ...args])
  return {
    /**
     * Provision a machine, let `work` edit its checkout, commit there, fetch the commit onto
     * `task/<id>` in the repository (only when something changed), and always tear the machine down.
     */
    async run(id: string, work: (machine: CloudMachine) => Promise<void>): Promise<CloudRunResult> {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || id.includes('..')) throw new Error(`unsafe task id: ${id}`)
      const machine = await options.provider.provision({ id, repo: options.repo })
      try {
        const onMachine = async (...args: string[]): Promise<string> =>
          machine.git === undefined ? (await git(machine.path, ...args)).stdout : machine.git(args)
        const original = (await onMachine('rev-parse', 'HEAD')).trim()
        // LOOPCLAW_CLOUD_ENV_RECIPE=off skips recipes (devcontainer, setup script, lockfile install).
        // A machine that runs its own recipe (a remote checkout) is asked to; otherwise it runs here.
        const recipe =
          process.env.LOOPCLAW_CLOUD_ENV_RECIPE === 'off'
            ? undefined
            : machine.prepareEnvironment !== undefined
              ? await machine.prepareEnvironment()
              : machine.git === undefined
                ? await prepareEnvironment(machine.path, options.exec)
                : undefined
        // What the recipe leaves behind is the baseline; only the agent's changes go on the branch.
        let baseline = original
        if (recipe) {
          await onMachine('add', '-A')
          await onMachine('commit', '-q', '--allow-empty', '-m', `loopclaw environment ${id}`)
          baseline = (await onMachine('rev-parse', 'HEAD')).trim()
        }
        await work(machine)
        await onMachine('add', '-A')
        const dirty = (await onMachine('status', '--porcelain')).trim() !== ''
        const branch = `task/${id}`
        if (!dirty) return { branch, committed: false, recipe: recipe?.source }
        await onMachine('commit', '-q', '-m', `loopclaw cloud worker ${id}`)
        if (baseline !== original) {
          // Replay only the agent's commit onto the original HEAD, on the machine, so the recipe's
          // output stays behind with it.
          const agentCommit = (await onMachine('rev-parse', 'HEAD')).trim()
          await onMachine('switch', '-q', '--detach', original)
          await onMachine('cherry-pick', '--allow-empty', agentCommit)
        }
        if (machine.bundle === undefined) {
          await git(options.repo, 'fetch', '-q', machine.remote, `HEAD:refs/heads/${branch}`)
        } else {
          const staging = await mkdtemp(join(tmpdir(), 'loopclaw-cloud-result-'))
          try {
            const file = join(staging, 'result.bundle')
            await writeFile(file, await machine.bundle())
            await git(options.repo, 'fetch', '-q', file, `HEAD:refs/heads/${branch}`)
          } finally {
            await rm(staging, { recursive: true, force: true })
          }
        }
        return { branch, committed: true, recipe: recipe?.source }
      } finally {
        await machine.teardown()
      }
    },
  }
}
