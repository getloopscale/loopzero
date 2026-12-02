import { dockerLabelledEngine, listLabelledSandboxContainers, podmanLabelledEngine, recreateLabelledSandboxContainers } from 'loopzero-agents/sandbox-backends'
import type { LabelledContainerEngine, LabelledSandboxContainer, RecreateLabelledOptions, RecreateLabelledResult } from 'loopzero-agents/sandbox-backends'

import { SANDBOX_LABEL, SESSION_LABEL } from './sandbox-mode.js'

/** One sandbox container loopclaw made. */
export type SandboxContainer = LabelledSandboxContainer

/** The container engine a backend runs on: how its labelled containers are listed and removed. */
export type ContainerEngine = LabelledContainerEngine

export const dockerEngine = dockerLabelledEngine
export const podmanEngine = podmanLabelledEngine

const LABEL_KEYS = { sandbox: SANDBOX_LABEL, session: SESSION_LABEL } as const

/** The containers carrying loopclaw's label, running or not; containers without it are never returned. */
export async function listInstanceSandboxContainers(engine: ContainerEngine): Promise<SandboxContainer[]> {
  return listLabelledSandboxContainers(engine, LABEL_KEYS)
}

export type RecreateOptions = RecreateLabelledOptions
export type RecreateResult = RecreateLabelledResult

/** Removes the matching loopclaw containers; the next command of that session starts a fresh one. */
export async function recreateSandboxContainers(engine: ContainerEngine, options: RecreateOptions): Promise<RecreateResult> {
  return recreateLabelledSandboxContainers(engine, LABEL_KEYS, options)
}
