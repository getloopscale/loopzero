import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

import type { DockerRunner } from 'loopzero-agents/sandbox'
import { assertGuestSandbox, type GuestSandboxReport } from 'loopzero-host/remote-access'

import { checkPodmanAvailable, createDockerBackend, createPodmanBackend, type DockerBackendDeps, type PodmanBackendDeps } from '../sandbox/sandbox-mode.js'
import { type AgentToolOptions, agentToolOptions } from '../tools/tool-registry.js'
import type { ToolSettings } from '../tools/tool-settings.js'

const PROBE_TIMEOUT_MS = 10_000

/** What a test replaces: the container runtimes and how the docker daemon is asked whether it answers. */
export interface GuestToolDeps extends DockerBackendDeps, PodmanBackendDeps {
  readonly dockerProbe?: () => Promise<{ readonly ok: boolean; readonly detail: string }>
}

function askDocker(runner: DockerRunner | undefined): Promise<{ ok: boolean; detail: string }> {
  const args = ['version', '--format', '{{.Server.Version}}']
  if (runner !== undefined)
    return runner(args, { timeoutMs: PROBE_TIMEOUT_MS, maxOutputBytes: 4096 }).then((result) => ({
      ok: result.code === 0 && !result.timedOut,
      detail: result.stderr.trim() || `docker exited ${String(result.code)}`,
    }))
  return new Promise((resolve) => {
    execFile('docker', args, { timeout: PROBE_TIMEOUT_MS }, (error, _stdout, stderr) =>
      resolve({ ok: error === null, detail: error === null ? '' : stderr.trim() || error.message }),
    )
  })
}

/** The sandbox a guest's tools would run in, and whether it answers now. */
export async function probeGuestSandbox(tools: ToolSettings, deps: GuestToolDeps = {}): Promise<GuestSandboxReport> {
  const backend = tools.backend ?? 'bwrap'
  if (backend === 'docker') {
    const answer = await (deps.dockerProbe ?? (() => askDocker(deps.dockerRunner)))()
    return { backend, ready: answer.ok, ...(answer.ok ? {} : { detail: `the docker daemon did not answer: ${answer.detail}` }) }
  }
  if (backend === 'podman') {
    try {
      checkPodmanAvailable(deps)
      return { backend, ready: true }
    } catch (error) {
      return { backend, ready: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }
  return { backend, ready: false }
}

/**
 * A guest member's tools: the file tools and the shell, all inside a container of the app's
 * container backend, over a directory of the guest's own (`<state dir>/remote-guests/<member id>`),
 * never the owner's files. No browser, computer, external tools, workers or memory. Throws
 * `RemoteGuestSandboxUnavailableError` when no container sandbox is ready: there is no host fallback.
 */
export async function guestToolOptions(tools: ToolSettings, stateDir: string, memberId: string, deps: GuestToolDeps = {}): Promise<AgentToolOptions> {
  assertGuestSandbox(await probeGuestSandbox(tools, deps))
  const root = join(stateDir, 'remote-guests', memberId)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const session = `remote-${memberId}`
  const sandbox = tools.backend === 'podman' ? createPodmanBackend('workspace-write', root, deps, session) : createDockerBackend('workspace-write', root, deps, session)
  const { interactive: _owner, browser: _browser, computer: _computer, filesystem: _filesystem, cloudSsh: _cloud, ...rest } = tools
  const guest: ToolSettings = {
    ...rest,
    toolRoot: root,
    hostTools: true,
    gitRepository: false,
    sandboxEnforced: false,
    sandbox,
    mode: 'workspace-write',
    sandboxMode: 'workspace-write',
    external: { mcpServers: {}, acpAgents: [], secrets: [], startLine: undefined },
  }
  return agentToolOptions(guest)
}
