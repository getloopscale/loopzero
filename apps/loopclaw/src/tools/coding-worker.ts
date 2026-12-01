import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { bindToolScope } from 'loopzero-agents/tool-scope'
import {
  createApplyPatchTool,
  createEditFileTool,
  createWriteFileTool,
} from 'loopzero-agents/tools'
import type { DelegationPort, DelegationResult } from 'loopzero-agents'
import type { CustomTool } from 'loopzero-sdk'
import type { SshTarget } from 'loopzero-agents/sandbox-backends'

import { LoopClawConfigError } from '../control-plane/errors.js'
import { cloneMachineProvider, createCloudRunner, sshMachineProvider, type CloudMachineProvider } from '../routing/cloud-worker.js'
import { createWorktreeRunner } from '../routing/task-worktree.js'
import type { TurnMessage } from '../agent-port.js'
import type { ToolSettings } from './tool-settings.js'

const exec = promisify(execFile)

/** Whether a `coder` worker can be offered: host tools on, writes allowed, the tool root a repository. */
export function codingWorkersAvailable(settings: ToolSettings): boolean {
  return settings.hostTools && settings.gitRepository && settings.sandboxMode !== 'read-only'
}

/** The tools of a coding worker: the read-only ones and the file writers, all bound to its worktree. */
export function coderTools(
  settings: ToolSettings,
  worktreePath: string,
  readOnlyTools: (settings: ToolSettings) => CustomTool[],
): CustomTool[] {
  const inTree: ToolSettings = { ...settings, toolRoot: worktreePath }
  const scope = bindToolScope({
    projectRoot: worktreePath,
    writeRoot: worktreePath,
    sandbox: settings.sandbox,
    mode: settings.mode,
  })
  return [
    ...readOnlyTools(inTree),
    scope.bind(createWriteFileTool)(),
    scope.bind(createEditFileTool)(),
    scope.bind(createApplyPatchTool)(),
  ]
}

/**
 * The `coder` roster entry (OC-83, B-395): each task gets its own git worktree and branch under
 * `<workspace>/.loopclaw/worktrees`, a worker whose file tools write only there, and a commit of
 * what it changed. The worktree and branch stay until removed (the result gives the commands; a failed task's are removed at once).
 */
export function codingWorkerPort(
  settings: ToolSettings,
  readOnlyTools: (settings: ToolSettings) => CustomTool[],
  runWorker: (
    tools: CustomTool[],
    task: TurnMessage,
    signal: AbortSignal | undefined,
  ) => Promise<DelegationResult>,
): DelegationPort {
  const runner = createWorktreeRunner({
    repo: settings.toolRoot,
    root: join(settings.workspace, '.loopclaw', 'worktrees'),
  })
  return {
    run: (task, options) => {
      const id = `coder-${randomBytes(4).toString('hex')}`
      return runner.run({
        id,
        keep: true,
        work: async (worktree) => {
          const result = await runWorker(
            coderTools(settings, worktree.path, readOnlyTools),
            task as TurnMessage,
            options?.signal,
          )
          const git = (...args: string[]) =>
            exec('git', [
              '-C',
              worktree.path,
              '-c',
              'user.name=loopclaw',
              '-c',
              'user.email=loopclaw@localhost',
              ...args,
            ])
          await git('add', '-A')
          const dirty = (await git('status', '--porcelain')).stdout.trim() !== ''
          if (dirty) await git('commit', '-q', '-m', `loopclaw coder ${id}`)
          const note = `\n\n[worktree ${worktree.path} on branch ${worktree.branch}${dirty ? '' : '; no changes to commit'}; clean up with: git worktree remove --force ${worktree.path} && git branch -D ${worktree.branch}]`
          return { ...result, response: result.response + note }
        },
      })
    },
  }
}

/**
 * The `cloud` roster entry (OC-83): the coding task runs against a checkout on a provisioned
 * machine, its commit lands on a task branch of the repository, and the machine is torn down.
 */
export function cloudWorkerPort(
  settings: ToolSettings,
  readOnlyTools: (settings: ToolSettings) => CustomTool[],
  runWorker: (
    tools: CustomTool[],
    task: TurnMessage,
    signal: AbortSignal | undefined,
  ) => Promise<DelegationResult>,
  provider: CloudMachineProvider = settings.cloudSsh === undefined
    ? cloneMachineProvider(join(settings.workspace, '.loopclaw', 'cloud-workers'))
    : sshMachineProvider(settings.cloudSsh),
  /** The worker's tools on a remote machine, acting in its checkout over ssh; required when a machine has a `toolTarget`. */
  remoteTools?: (target: SshTarget) => CustomTool[],
): DelegationPort {
  const runner = createCloudRunner({ repo: settings.toolRoot, provider })
  return {
    run: async (task, options) => {
      const id = `cloud-${randomBytes(4).toString('hex')}`
      let result: DelegationResult | undefined
      const outcome = await runner.run(id, async (machine) => {
        let tools: CustomTool[]
        if (machine.toolTarget === undefined) tools = coderTools(settings, machine.path, readOnlyTools)
        else if (remoteTools !== undefined) tools = remoteTools(machine.toolTarget)
        else {
          throw new LoopClawConfigError(`cloud worker ${id}: the checkout is on ${machine.toolTarget.host}, and this port was built without the tools that act there`, {
            variable: 'LOOPCLAW_CLOUD_SSH_HOST',
          })
        }
        result = await runWorker(tools, task as TurnMessage, options?.signal)
      })
      const note = `\n\n[cloud worker ${id}${settings.cloudSsh === undefined ? '' : ` on ${settings.cloudSsh.host}`}: ${outcome.committed ? `commit on branch ${outcome.branch}` : 'no changes to commit'}; ${outcome.recipe ? `environment ${outcome.recipe}; ` : ''}machine torn down]`
      return { ...(result as DelegationResult), response: (result as DelegationResult).response + note }
    },
  }
}
