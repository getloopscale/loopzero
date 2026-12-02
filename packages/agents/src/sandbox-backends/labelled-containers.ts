/**
 * The containers a product's docker or podman sandbox made, found by the labels it gave them, and
 * removed so that a session's next command starts a fresh one. Containers without the product's
 * label are never listed and never removed.
 *
 * @public
 */

import { listSandboxContainers, removeSandboxContainers } from 'loopzero-sdk/sandbox'
import type { DockerRunner, SandboxContainer } from 'loopzero-sdk/sandbox'

import { listPodmanSandboxContainers, removePodmanSandboxContainers } from './podman-sandbox.js'

/** The container engine a backend runs on: how its labelled containers are listed and removed. */
export interface LabelledContainerEngine {
  readonly name: 'docker' | 'podman'
  /** The containers, running or not, carrying every one of `labels`. */
  list(labels: Record<string, string>): Promise<SandboxContainer[]>
  /** Removes the containers carrying every one of `labels`, running ones included. */
  remove(labels: Record<string, string>): Promise<unknown>
}

/** The docker engine over `runner`. */
export function dockerLabelledEngine(runner: DockerRunner): LabelledContainerEngine {
  return {
    name: 'docker',
    list: (labels) => listSandboxContainers(labels, { runner }),
    remove: (labels) => removeSandboxContainers(labels, { runner, includeRunning: true }),
  }
}

/** The podman engine over `runner`. Podman renders labels as a Go map, so its listing reads `podman ps --format json`. */
export function podmanLabelledEngine(runner: DockerRunner): LabelledContainerEngine {
  return {
    name: 'podman',
    list: (labels) => listPodmanSandboxContainers(labels, { runner }),
    remove: (labels) => removePodmanSandboxContainers(labels, { runner, includeRunning: true }),
  }
}

/** The label keys a product marks its sandbox containers with: `<sandbox>=1` and `<session>=<session key>`. */
export interface SandboxContainerLabelKeys {
  readonly sandbox: string
  readonly session: string
}

/** One sandbox container the product made. */
export interface LabelledSandboxContainer {
  readonly id: string
  readonly name: string
  readonly status: string
  readonly image: string
  /** The session label's value; empty when the container has none. */
  readonly session: string
}

/** The containers carrying `<keys.sandbox>=1`, running or not. */
export async function listLabelledSandboxContainers(
  engine: LabelledContainerEngine,
  keys: SandboxContainerLabelKeys,
): Promise<LabelledSandboxContainer[]> {
  const found = await engine.list({ [keys.sandbox]: '1' })
  return found.map(({ id, name, state, image, labels }) => ({
    id,
    name,
    status: state,
    image,
    session: labels[keys.session] ?? '',
  }))
}

/** What {@link recreateLabelledSandboxContainers} removes, and how it asks. */
export interface RecreateLabelledOptions {
  /** Remove every container, or only those of this session. */
  readonly session?: string
  /** Remove running containers without asking. */
  readonly force: boolean
  /** Asked before a running container is removed without `force`. */
  readonly confirm: (running: readonly LabelledSandboxContainer[]) => Promise<boolean>
}

/** What {@link recreateLabelledSandboxContainers} did. */
export interface RecreateLabelledResult {
  readonly removed: readonly LabelledSandboxContainer[]
  /** True when a running container was left because `confirm` said no. */
  readonly declined: boolean
}

/**
 * Removes the matching containers, so the next command of that session starts a fresh one. A running
 * container is removed only with `force` or after `confirm` agrees; when it declines, nothing is removed.
 */
export async function recreateLabelledSandboxContainers(
  engine: LabelledContainerEngine,
  keys: SandboxContainerLabelKeys,
  options: RecreateLabelledOptions,
): Promise<RecreateLabelledResult> {
  const all = await listLabelledSandboxContainers(engine, keys)
  const matching =
    options.session === undefined
      ? all
      : all.filter((container) => container.session === options.session)
  if (matching.length === 0) return { removed: [], declined: false }
  const running = matching.filter((container) => container.status === 'running')
  if (running.length > 0 && !options.force && !(await options.confirm(running)))
    return { removed: [], declined: true }
  const labels = {
    [keys.sandbox]: '1',
    ...(options.session === undefined ? {} : { [keys.session]: options.session }),
  }
  await engine.remove(labels)
  return { removed: matching, declined: false }
}
