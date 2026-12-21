/**
 * The approve route from a request to its answer: which agent the path names, that agent's policy,
 * and the turn that resumes a durable approval. `loopzero dev`, `loopzero start` and
 * `createLoopZeroHandler` all answer it through here.
 */
import type { AgentNode } from '../scan/agent-scan.js'
import type { CsrfMode } from '../security/csrf.js'

import { readAgentPolicy, type AgentSubjectResolver } from './agent-access.js'
import { durableTurnsFor, type DurableTurns } from './agent-run-recovery.js'
import { getApprovalRegistry } from './approval-registry.js'
import { handleAgentApproval, parseApprovalAgentName } from './approve-agent.js'
import { makeApprovalResume } from './mount-agent.js'
import { resolveModelApiKey } from './provider-resolver.js'

export interface ServeApprovalDeps {
  readonly agents: readonly AgentNode[]
  readonly loadModule: (filePath: string) => Promise<unknown>
  readonly csrfMode: CsrfMode
  readonly projectRoot: string
  readonly resolveSubject: AgentSubjectResolver
  /** Durable turns: the continuation turn holds the session's lease like any other turn. */
  readonly durableTurns?: DurableTurns
}

export async function serveApproval(
  request: Request,
  urlPath: string,
  deps: ServeApprovalDeps,
): Promise<Response> {
  const { csrfMode, projectRoot, resolveSubject } = deps
  const name = parseApprovalAgentName(urlPath)
  const agent = deps.agents.find((a) => a.name === name)
  if (agent === undefined) {
    return handleAgentApproval(request, urlPath, getApprovalRegistry(), csrfMode, {
      resolveSubject,
    })
  }
  const mod = await deps.loadModule(agent.filePath)
  return handleAgentApproval(request, urlPath, getApprovalRegistry(), csrfMode, {
    policy: readAgentPolicy(mod, agent.filePath),
    resolveSubject,
    // A durable approval is answered by a continuation turn of the agent (#1960).
    resume: makeApprovalResume(mod, request, resolveModelApiKey, {
      source: agent.filePath,
      csrfMode,
      projectRoot,
      agentName: agent.name,
      resolveSubject,
      ...durableTurnsFor(deps.durableTurns, agent.name),
    }),
  })
}
