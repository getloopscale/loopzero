import { join } from 'node:path'

import { createJsonlLedger, type ApprovalRecord } from 'loopzero-agents/auth'
import type { Dreaming } from 'loopzero-agents/dreaming'
import { listSessions } from 'loopzero-agents/session'
import {
  createLogTail,
  createUsageTally,
  type LogTail,
  type OperatorApprovalDecision,
  type OperatorConsoleSources,
  type OperatorSessionThinking,
  type UsageTally,
} from 'loopzero-host/operator-console'
import { openSessionLabels } from 'loopzero-host/sessions'

import { THINKING_LEVELS } from '../agent/create-agent.js'
import { extensionSwitchesOf } from '../agent/extension-switches.js'
import type { LoginCodes } from '../channels/whatsapp-qr.js'
import type { MemoryWiring } from '../memory/wiring.js'
import type { ChatTurns } from '../sessions/chat-sessions.js'
import { commandOfReceipt, createExecApprovalStore } from '../tools/exec-approval.js'
import { parseUsageLine } from '../usage/turn-usage.js'
import {
  operatorConfig,
  operatorExtensions,
  operatorMemory,
  operatorModels,
  operatorUpdate,
  type OperatorSettingsDeps,
} from './operator-settings.js'

/** What the operator console reads of the process's own lines: the log tail and the usage totals. */
export interface OperatorFeed {
  readonly logs: LogTail
  readonly usage: UsageTally
  /** Take one masked log line: kept in the tail, and counted when it is a turn's usage line. */
  write(line: string): void
}

/** The tail and the tally, fed from the instance's masked stderr lines. */
export function createOperatorFeed(): OperatorFeed {
  const logs = createLogTail()
  const usage = createUsageTally()
  return {
    logs,
    usage,
    write(line) {
      logs.write(line)
      const turn = parseUsageLine(line)
      if (turn !== undefined) usage.record(turn)
    },
  }
}

/** The routing key of a stored session id (`loopclaw-<key>-g<generation>`), or undefined for another shape. */
export function sessionKeyOf(sessionId: string): string | undefined {
  const match = /^loopclaw-(.+)-g\d+$/.exec(sessionId)
  return match?.[1]
}

/** A conversation's `/think` level, read and set through the turn control the chat surfaces share. */
function sessionThinking(turns: ChatTurns): OperatorSessionThinking {
  return {
    levels: [...THINKING_LEVELS],
    get: (sessionId) => {
      const key = sessionKeyOf(sessionId)
      return key === undefined ? undefined : turns.control.effort(key)
    },
    set: (sessionId, level) => {
      const key = sessionKeyOf(sessionId)
      if (key !== undefined) turns.control.setEffort(key, level)
    },
  }
}

/** A receipt of the exec gate as the console lists it, the command decoded. */
function decisionOf(record: ApprovalRecord): OperatorApprovalDecision {
  return {
    at: record.at,
    tool: record.tool,
    ...(record.query === undefined ? {} : { command: commandOfReceipt(record) }),
    allowed: record.allowed,
    decidedBy: record.decidedBy,
    reason: record.reason,
  }
}

/** The dreaming methods' source (OC-153), when the instance dreams. */
function dreamingSource(dreaming: Dreaming | undefined): Pick<OperatorConsoleSources, 'dreaming'> {
  return dreaming === undefined ? {} : { dreaming }
}

/** What the console reads of the running instance besides the feed. */
export interface OperatorConsoleDeps extends OperatorSettingsDeps {
  readonly workspace: string
  readonly stateDir: string | undefined
  readonly turns: () => ChatTurns | undefined
  readonly memory: () => MemoryWiring | undefined
  /** Read once, when the sources are built: the app exists by then. Absent: no dreaming methods. */
  readonly dreaming?: () => Dreaming | undefined
  readonly loginCodes: () => LoginCodes | undefined
  /** Where the exec gate's receipts are read: PostgreSQL under `LOOPCLAW_DATABASE`, else the state directory's ledger. */
  readonly receipts?: { read(): Promise<ApprovalRecord[]> }
}

/**
 * The sources of the operator console's admin RPC methods (OC-153): the feed, the chat sessions
 * stored under the workspace, and, with a state directory, the standing shell approvals.
 */
export function operatorConsoleSources(feed: OperatorFeed, deps: OperatorConsoleDeps): OperatorConsoleSources {
  const { workspace, stateDir, env } = deps
  const approvals = stateDir === undefined ? undefined : createExecApprovalStore(stateDir)
  const receipts = deps.receipts ?? (stateDir === undefined ? undefined : createJsonlLedger(stateDir))
  const turns = deps.turns
  const whatsapp = deps.platforms.includes('whatsapp')
  // The file the agent factories read on every turn, so a switch flipped here reaches the next one (OC-153).
  const extensionSwitches = extensionSwitchesOf(env)
  return {
    sessionLabels: openSessionLabels(join(stateDir ?? join(workspace, '.loopclaw'), 'session-labels.json')),
    sessionThinking: {
      levels: [...THINKING_LEVELS],
      get: (id) => {
        const control = turns()
        return control === undefined ? undefined : sessionThinking(control).get(id)
      },
      set: (id, level) => {
        const control = turns()
        if (control !== undefined) sessionThinking(control).set(id, level)
      },
    },
    config: operatorConfig(deps),
    models: () => operatorModels(deps),
    extensions: () => operatorExtensions(env, workspace),
    ...(extensionSwitches === undefined ? {} : { extensionSwitches }),
    update: () => operatorUpdate(env),
    memory: () => operatorMemory(env, deps.memory()),
    ...dreamingSource(deps.dreaming?.()),
    ...(whatsapp ? { loginCodes: { channels: ['whatsapp'], latest: () => deps.loginCodes()?.latest() } } : {}),
    ...(receipts === undefined ? {} : { approvalHistory: async () => (await receipts.read()).map(decisionOf).reverse() }),
    logs: feed.logs,
    usage: feed.usage,
    sessions: async () =>
      (await listSessions(workspace, join(workspace, '.loopclaw'))).flatMap((entry) =>
        entry.id === undefined ? [] : [{ id: entry.id, modifiedAt: entry.modifiedAt.getTime() }],
      ),
    ...(approvals === undefined ? {} : { approvals }),
  }
}
