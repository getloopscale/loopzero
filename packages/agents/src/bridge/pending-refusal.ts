/** Says who refused a tool call the run reported as denied: a framework veto, a plugin or a hook. */
import type { ToolRefusal } from 'loopzero-presenter'

import { takeRefusal } from './refusal-ledger.js'

/** SDK `permission_denied` `source` → who refused. `file_hook` is a hook; the rest are plugin vetoes. */
export function refusalFromRunEvent(ev: unknown): PendingRefusal | undefined {
  if (typeof ev !== 'object' || ev === null) return undefined
  const e = ev as {
    type?: unknown
    toolCallId?: unknown
    toolName?: unknown
    runId?: unknown
    source?: unknown
    message?: unknown
  }
  if (e.type !== 'permission_denied' || typeof e.toolCallId !== 'string' || e.toolCallId === '') {
    return undefined
  }
  const by = e.source === 'file_hook' ? 'hook' : 'plugin'
  return {
    callId: e.toolCallId,
    toolName: typeof e.toolName === 'string' ? e.toolName : '',
    ...(typeof e.runId === 'string' ? { runId: e.runId } : {}),
    ...(typeof e.message === 'string' ? { message: e.message } : {}),
    ...(typeof e.source === 'string' ? { source: e.source } : {}),
    fallback: { by, ...(typeof e.message === 'string' ? { reason: e.message } : {}) },
  }
}

/**
 * A `permission_denied` the run reported. `fallback` is source-derived; a framework veto recorded in
 * the refusal ledger for the same run and tool replaces it (see `resolveRefusal`).
 */
export interface PendingRefusal {
  callId: string
  toolName: string
  runId?: string
  fallback: ToolRefusal
  message?: string
  /** The SDK's denial source: only a `plugin` denial can be a framework veto. */
  source?: string
  resolved?: ToolRefusal
}

/** Ledger entry for this denial when the framework made the veto, else the source-derived guess. */
export function resolveRefusal(p: PendingRefusal, handleRunId: string | undefined): ToolRefusal {
  if (p.resolved !== undefined) return p.resolved
  const runId = p.runId ?? handleRunId
  p.resolved =
    (runId !== undefined && p.message !== undefined && p.source === 'plugin'
      ? takeRefusal(runId, p.toolName, p.message)
      : undefined) ?? p.fallback
  return p.resolved
}
