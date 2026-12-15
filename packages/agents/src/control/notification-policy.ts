// When and how a notification reaches the agent.
import type { NotificationRecord } from './notification-store.js'

/** What a policy decides for one notification. */
export type NotificationDecision =
  /** Whole, into the running turn or in a new one. */
  | { readonly action: 'deliver' }
  /** Wait until the session is idle. */
  | { readonly action: 'queue' }
  /** Wait until a date. */
  | { readonly action: 'defer'; readonly until: Date }
  /** One line of it, in one message with the other notifications being summarized. */
  | { readonly action: 'summarize' }
  /** Keep it in the store, never in front of the agent. */
  | { readonly action: 'persist' }
  | { readonly action: 'discard' }

export interface NotificationPolicyInput {
  readonly record: NotificationRecord
  readonly session: 'idle' | 'busy'
  readonly now: Date
}

/** Runs at every delivery, so a notification held back is decided anew. Keep it free of effects. */
export type NotificationPolicy = (
  input: NotificationPolicyInput,
) => NotificationDecision | Promise<NotificationDecision>

/**
 * `urgent` and `high` are delivered at once, and so is anything on an idle session. While a turn is
 * running, `medium` is summarized into it and `low` waits for the session to be idle.
 */
export const defaultNotificationPolicy: NotificationPolicy = ({ record, session }) => {
  if (session === 'idle' || record.priority === 'urgent' || record.priority === 'high') {
    return { action: 'deliver' }
  }
  return { action: record.priority === 'medium' ? 'summarize' : 'queue' }
}
