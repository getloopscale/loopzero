import { listSandboxContainers as listDockerLabelled, removeSandboxContainers as removeDockerLabelled, type DockerRunner } from 'loopzero-agents/sandbox'
import type { SandboxContainer as LabelledContainer } from 'loopzero-agents/sandbox'
import { listPodmanSandboxContainers, removePodmanSandboxContainers } from 'loopzero-agents/sandbox-backends'

import { SANDBOX_LABEL, SESSION_LABEL } from './sandbox-mode.js'

/** One sandbox container loopclaw made. */
export interface SandboxContainer {
  readonly id: string
  readonly name: string
  readonly status: string
  readonly image: string
  readonly session: string
}

/** The container engine a backend runs on: how its labelled containers are listed and removed. */
export interface ContainerEngine {
  readonly name: 'docker' | 'podman'
  list(labels: Record<string, string>): Promise<LabelledContainer[]>
  remove(labels: Record<string, string>): Promise<unknown>
}

export function dockerEngine(runner: DockerRunner): ContainerEngine {
  return {
    name: 'docker',
    list: (labels) => listDockerLabelled(labels, { runner }),
    remove: (labels) => removeDockerLabelled(labels, { runner, includeRunning: true }),
  }
}

/** Podman renders labels as a Go map, so its listing comes from `podman ps --format json`. */
export function podmanEngine(runner: DockerRunner): ContainerEngine {
  return {
    name: 'podman',
    list: (labels) => listPodmanSandboxContainers(labels, { runner }),
    remove: (labels) => removePodmanSandboxContainers(labels, { runner, includeRunning: true }),
  }
}

/** The containers carrying loopclaw's label, running or not; containers without it are never returned. */
export async function listInstanceSandboxContainers(engine: ContainerEngine): Promise<SandboxContainer[]> {
  const found = await engine.list({ [SANDBOX_LABEL]: '1' })
  return found.map(({ id, name, state, image, labels }) => ({ id, name, status: state, image, session: labels[SESSION_LABEL] ?? '' }))
}

export interface RecreateOptions {
  /** Remove every container, or only those of this session. */
  readonly session?: string
  readonly force: boolean
  /** Asked before a running container is removed without `force`. */
  readonly confirm: (running: readonly SandboxContainer[]) => Promise<boolean>
}

export interface RecreateResult {
  readonly removed: readonly SandboxContainer[]
  /** True when a running container was left because the person said no. */
  readonly declined: boolean
}

/** Removes the matching containers; the next command of that session starts a fresh one. */
export async function recreateSandboxContainers(engine: ContainerEngine, options: RecreateOptions): Promise<RecreateResult> {
  const all = await listInstanceSandboxContainers(engine)
  const matching = options.session === undefined ? all : all.filter((container) => container.session === options.session)
  if (matching.length === 0) return { removed: [], declined: false }
  const running = matching.filter((container) => container.status === 'running')
  if (running.length > 0 && !options.force && !(await options.confirm(running))) return { removed: [], declined: true }
  const labels = { [SANDBOX_LABEL]: '1', ...(options.session === undefined ? {} : { [SESSION_LABEL]: options.session }) }
  await engine.remove(labels)
  return { removed: matching, declined: false }
}
