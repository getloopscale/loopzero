import { randomUUID } from 'node:crypto'

import type { PersonAnswer, PersonReply } from '../tools/exec-approval.js'
import { WEBCHAT_OWNER_SENDER } from './chat-id.js'

/** How long a command waits for the owner's answer in the browser, as on a channel (B-572). */
const DEFAULT_TIMEOUT_MS = 120_000

/** A command waiting for the owner's answer. */
export interface PendingWebApproval {
  readonly id: string
  readonly command: string
  /** The session that ran it. */
  readonly sessionKey: string
  /** Epoch milliseconds; past it the command is refused. */
  readonly expiresAt: number
}

/**
 * The shell commands of the owner's WebChat sessions that wait for an answer (getloopscale/loopzero#54).
 * The exec gate asks here instead of in a channel's chat; the owner's browser lists them and answers
 * once, always or deny, the decisions `/approve`, `/approve always` and `/deny` make on a channel.
 * In memory: a restart refuses whatever was waiting, as the gate's timeout would.
 */
export interface WebApprovals {
  /** Hold `command` until the owner answers or `timeoutMs` passes, which refuses it. */
  ask(sessionKey: string, command: string): Promise<PersonReply>
  /** The commands waiting now, oldest first. */
  pending(): readonly PendingWebApproval[]
  /** Answer the command `id` names; `false` when nothing with that id is waiting. */
  decide(id: string, answer: PersonAnswer): boolean
  /** Called after each change of the list; returns the function that stops the calls. */
  onChange(listener: () => void): () => void
}

export function createWebApprovals(options: { readonly timeoutMs?: number } = {}): WebApprovals {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const waiting = new Map<
    string,
    { readonly entry: PendingWebApproval; readonly settle: (answer: PersonAnswer) => void }
  >()
  const listeners = new Set<() => void>()
  const changed = (): void => {
    for (const listener of listeners) listener()
  }
  return {
    ask(sessionKey, command) {
      const id = randomUUID()
      return new Promise<PersonReply>((resolve) => {
        const timer = setTimeout(() => settle('deny', false), timeoutMs)
        const settle = (answer: PersonAnswer, byOwner: boolean): void => {
          clearTimeout(timer)
          waiting.delete(id)
          changed()
          resolve(byOwner ? { answer, by: `webchat:${WEBCHAT_OWNER_SENDER}` } : answer)
        }
        waiting.set(id, {
          entry: { id, command, sessionKey, expiresAt: Date.now() + timeoutMs },
          settle: (answer) => settle(answer, true),
        })
        changed()
      })
    },
    pending: () => [...waiting.values()].map(({ entry }) => entry),
    decide(id, answer) {
      const held = waiting.get(id)
      if (held === undefined) return false
      held.settle(answer)
      return true
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}
