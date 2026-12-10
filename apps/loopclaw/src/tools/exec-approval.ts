import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync, realpathSync } from 'node:fs'

import { createApprovalGate, PermissionStore, type ApprovalLedger } from 'loopzero-agents/auth'

import { describeError } from '../control-plane/errors.js'
import type { GeneralPlugin } from './general-plugin.js'

/** The tools that start a command: `interactive_shell` is held to the same decision as `shell_exec`. */
const EXEC_TOOLS: readonly string[] = ['shell_exec', 'interactive_shell']
/** The one tool name a saved approval is keyed on, so it holds for every exec tool. */
const APPROVAL_TOOL = 'exec'

/** The commands the person approved to run again without being asked, kept in the state directory. */
export interface ExecApprovalStore {
  /** The framework's standing-grant store the gate reads and writes. */
  readonly permissions: PermissionStore
  /** The directory the grants are keyed on; the approval holds wherever the command runs. */
  readonly scope: string
  /** True only for a command spelled exactly as one the person saved. */
  has(command: string): boolean
  /** The saved commands, as the operator console lists them, oldest first. */
  list(): readonly {
    readonly command: string
    readonly grantedAt: string
    readonly expiresAt?: number
  }[]
  /** Drop the saved approval of `command`; false when none was saved. */
  revoke(command: string): boolean
}

/**
 * The store compares commands after collapsing whitespace; the key is percent-encoded so two commands
 * that differ only in spacing stay two approvals.
 */
const encodeCommand = (command: string): string => encodeURIComponent(command)
/** The command of a receipt's query; a receipt written before the framework ledger carries it plain. */
export function commandOfReceipt(record: {
  readonly query?: { readonly command: string }
  readonly command?: string
}): string {
  if (record.query === undefined) return record.command ?? ''
  try {
    return decodeURIComponent(record.query.command)
  } catch {
    return record.query.command
  }
}

/**
 * Standing approvals live in `<dir>/.loopzero/tool-permissions.json` (the framework store). An
 * unreadable file stops the start. Approvals saved by earlier releases in `exec-approvals.json` are
 * not read: they must be granted again (see the changelog).
 */
export function createExecApprovalStore(dir: string): ExecApprovalStore {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const permissions = new PermissionStore({ home: dir })
  permissions.list()
  if (permissions.lastReadError !== undefined) {
    throw new Error(
      `${permissions.path} cannot be read: ${describeError(permissions.lastReadError)}; fix or remove it`,
    )
  }
  const has = (command: string): boolean =>
    permissions.isGranted({ tool: APPROVAL_TOOL, scope: dir, command: encodeCommand(command) })
  // The store keys a grant on the directory's real path, so the listing compares against it too.
  const scope = realpathSync(dir)
  return {
    permissions,
    scope: dir,
    has,
    list: () =>
      permissions
        .list()
        .filter((grant) => grant.tool === APPROVAL_TOOL && grant.scope === scope)
        .map((grant) => ({
          command: commandOfReceipt({ query: { command: grant.command } }),
          grantedAt: grant.grantedAt,
          ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
        })),
    revoke: (command) => {
      if (!has(command)) return false
      permissions.revoke({ tool: APPROVAL_TOOL, scope: dir, command: encodeCommand(command) })
      return true
    },
  }
}

/** A model reviewer's verdict: `allow` skips the prompt, `deny` refuses, `ask` leaves it to the person. */
export type ReviewerVerdict = 'allow' | 'deny' | 'ask'
/** The person's answer: run once, run and remember, or refuse. */
export type PersonAnswer = 'once' | 'always' | 'deny'
/** An answer, optionally with who gave it (`telegram:42`), for the activity ledger. */
export type PersonReply = PersonAnswer | { readonly answer: PersonAnswer; readonly by: string }

/** Which agent ran the command, so a chat asker finds the session's chat. */
export interface ExecCall {
  readonly agentId?: string
}

export interface ExecApprovalOptions {
  readonly store: ExecApprovalStore
  /** Asked before the person; a throw or an unknown verdict counts as `ask`. */
  readonly reviewer?: (command: string) => Promise<ReviewerVerdict>
  /** Asks the person in the chat. Absent: a command nothing approved is refused. */
  readonly ask?: (command: string, call?: ExecCall) => Promise<PersonReply>
  /** True when the call's session waived the question (`/elevated on`): the command runs unasked. */
  readonly waived?: (call?: ExecCall) => boolean
  /** Where each decision is recorded (the framework's `createJsonlLedger`); absent: nothing is recorded. */
  readonly ledger?: ApprovalLedger
  /**
   * The reviewer that decides in place of the person for the chat that made the call (a chat in
   * auto review, getloopscale/loopzero#77), or `undefined` to ask the person. It replaces `reviewer`
   * for that call, and its reason reaches the agent with a deny.
   */
  readonly reviewFor?: (call?: ExecCall) => ((command: string) => Promise<ChatReview>) | undefined
}

/** A chat reviewer's verdict and the reason the agent is told. */
export interface ChatReview {
  readonly verdict: 'allow' | 'deny'
  readonly reason: string
}

/** The chat reviewer of the call being decided, and the reason it gave. */
interface ReviewSlot {
  readonly review: ((command: string) => Promise<ChatReview>) | undefined
  reason?: string
}

export interface ExecDecision {
  readonly allowed: boolean
  readonly reason: string
  /** Who or what decided: `person:<id>`, `saved approval`, `reviewer`, `elevated mode`, or `none`. */
  readonly by?: string
}

/** The framework's reason when no asker is wired: `/control`, whose turns have no chat to ask in. */
const NOBODY = 'nobody can approve it'

/**
 * What a refusal with no approver says (getloopscale/loopzero#54): the ways to make approval
 * possible, so the agent can relay them instead of guessing at a cause.
 */
function withHowToApprove(reason: string): string {
  if (!reason.endsWith(NOBODY)) return reason
  return `${reason}. Ask from where an owner can answer: an owner's direct chat on a channel (reply /approve), or the WebChat signed in as the owner with loopclaw open. Or set LOOPCLAW_EXEC_REVIEWER=on to let a model review commands`
}

/** Words for who decided, as the app has always shown them. */
const BY: Readonly<Record<string, string>> = { waiver: 'elevated mode', saved: 'saved approval' }

function buildGate(options: ExecApprovalOptions) {
  const { store, reviewer, ask, waived, reviewFor } = options
  // The framework's reviewer sees only the command; the call it belongs to travels in this slot.
  const reviewing = new AsyncLocalStorage<ReviewSlot>()
  const { ledger } = options
  const gate = createApprovalGate({
    // A chat reviewer's reason goes in the record too, so the approvals history says why.
    ledger:
      ledger === undefined
        ? undefined
        : {
            append: (record) => {
              const reason = reviewing.getStore()?.reason
              return ledger.append(reason === undefined ? record : { ...record, reason: `${record.reason}: ${reason}` })
            },
          },
    store: store.permissions,
    recordUngoverned: false,
    key: (ctx) => {
      if (!EXEC_TOOLS.includes(ctx.name)) return undefined
      const command = (ctx.args as { command?: unknown } | undefined)?.command
      if (typeof command !== 'string' || command === '') throw new Error('the command is missing')
      return { tool: APPROVAL_TOOL, scope: store.scope, command: encodeCommand(command) }
    },
    waived: waived === undefined ? undefined : (ctx) => waived({ agentId: ctx.agentId }),
    reviewer:
      reviewer === undefined && reviewFor === undefined
        ? undefined
        : async (query) => {
            const command = decodeURIComponent(query.command)
            const slot = reviewing.getStore()
            if (slot?.review !== undefined) {
              const review = await slot.review(command)
              slot.reason = review.reason
              return review.verdict
            }
            return reviewer === undefined ? 'ask' : reviewer(command)
          },
    ask:
      ask === undefined
        ? undefined
        : (query, ctx) => ask(decodeURIComponent(query.command), { agentId: ctx.agentId }),
  })
  type Context = Parameters<typeof gate.decide>[0]
  /** The gate's decision, with a chat reviewer's reason added to the gate's own words. */
  return async (ctx: Context) => {
    const slot: ReviewSlot = { review: reviewFor?.({ agentId: ctx.agentId }) }
    const decision = await reviewing.run(slot, () => gate.decide(ctx))
    const reason = withHowToApprove(decision.reason)
    return { ...decision, reason: slot.reason === undefined ? reason : `${reason}: ${slot.reason}` }
  }
}

/** Standing approval first, then the reviewer, then the person. Never throws. */
export function createExecApproval(
  options: ExecApprovalOptions,
): (
  command: string,
  call?: ExecCall & { readonly name?: string; readonly runId?: string },
) => Promise<ExecDecision> {
  const decide = buildGate(options)
  return async (command, call) => {
    const decision = await decide({
      name: call?.name ?? 'shell_exec',
      args: { command },
      agentId: call?.agentId ?? '',
      runId: call?.runId ?? 'unknown',
    } as Parameters<typeof decide>[0])
    return {
      allowed: decision.allowed,
      reason: decision.reason,
      by: BY[decision.by] ?? decision.by,
    }
  }
}

/** A `pre_tool_call` plugin that holds every `shell_exec` and `interactive_shell` call to the decision. */
export function execApprovalPlugin(options: ExecApprovalOptions): GeneralPlugin {
  const decide = buildGate(options)
  return {
    name: 'loopclaw-exec-approval',
    version: '1.0.0',
    kind: 'general',
    register(host) {
      host.on('pre_tool_call', async (context: Parameters<typeof decide>[0]) => {
        const decision = await decide(context)
        return decision.allowed
          ? undefined
          : { block: true, message: `loopclaw: exec refused: ${decision.reason}` }
      })
    },
  } as GeneralPlugin
}
