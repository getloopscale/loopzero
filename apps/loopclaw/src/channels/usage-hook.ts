import type { ChatCommand, MessageEvent } from 'loopzero-gateway'
import type { UsageFooterMode } from 'loopzero-agents/usage'
import { type ConversationModeHook, createConversationModeHook } from 'loopzero-host/reply-output'

import { sessionKeyFor } from '../sessions/session-key.js'

/** A conversation's `/usage` setting; `off`, the default, adds no footer. */
export type UsageMode = 'off' | UsageFooterMode

export interface UsageHookOptions {
  /** The conversation a message belongs to: the session key the router derives. Default: per channel and peer. */
  readonly keyOf?: (event: MessageEvent) => string
}

/** The `/usage` hook, and the mode of the event's conversation, read when its reply is sent (EC-7). */
export type UsageHook = ConversationModeHook<UsageMode>

/** What `/help` says about the command this hook answers. */
export const USAGE_DESCRIPTION: Pick<ChatCommand, 'name' | 'usage' | 'description'> = {
  name: 'usage',
  usage: '/usage off|tokens|cost|full',
  description: 'the usage footer of replies',
}

const defaultKey = (event: MessageEvent): string =>
  sessionKeyFor(event, { dmScope: 'per-channel-peer', peerLinks: new Map() })

/**
 * `/usage off|tokens|full|cost` (OC-97, FR-005, plan D2), on `loopzero-host/reply-output`'s
 * conversation mode hook. Runs after the owner policy, so only owners and paired senders reach it,
 * and a command never becomes a prompt (NFR-005). A restart resets every conversation to `off`.
 */
export function createUsageHook(options: UsageHookOptions = {}): UsageHook {
  return createConversationModeHook<UsageMode>({
    name: 'loopclaw-usage',
    command: 'usage',
    modes: ['off', 'tokens', 'cost', 'full'],
    defaultMode: 'off',
    keyOf: options.keyOf ?? defaultKey,
    usageReply: 'Use /usage off, /usage tokens, /usage cost or /usage full.',
    changedReply: (mode) => `Usage footer is now ${mode}.`,
  })
}
