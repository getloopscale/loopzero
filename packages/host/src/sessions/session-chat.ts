import { DEFAULT_ACCOUNT, channelKey, isAccountId } from '../channel-accounts/accounts.js'

import { isNonBlankString, isRecord } from './json-records.js'

/** The chat a session lives in: one channel of one platform, reached through one of its accounts. */
export interface SessionChat {
  readonly platform: string
  readonly channelId: string
  readonly channelType: 'dm' | 'group' | 'thread'
  /**
   * The account that owns the chat when the app runs several of the platform
   * (`loopzero-host/channel-accounts`). Absent: the default account, as every record written
   * before accounts existed.
   */
  readonly account?: string
}

const accountOfChat = (chat: SessionChat): string => chat.account ?? DEFAULT_ACCOUNT

const CHANNEL_TYPES: readonly SessionChat['channelType'][] = ['dm', 'group', 'thread']

/** Whether two chats are the same channel of the same platform, reached through the same account. */
export function sameChat(a: SessionChat, b: SessionChat): boolean {
  return (
    a.platform === b.platform &&
    a.channelId === b.channelId &&
    accountOfChat(a) === accountOfChat(b)
  )
}

/** `platform[@account]:channelType:channelId`, the way the tools show a chat to the model. */
export function describeChat(chat: SessionChat): string {
  return `${channelKey(chat.platform, accountOfChat(chat))}:${chat.channelType}:${chat.channelId}`
}

export function isChannelType(value: unknown): value is SessionChat['channelType'] {
  return CHANNEL_TYPES.includes(value as SessionChat['channelType'])
}

/** A chat read from a state file; `fail` names what is wrong. */
export function readSessionChat(raw: unknown, fail: (detail: string) => never): SessionChat {
  if (!isRecord(raw)) return fail('has no chat object')
  if (!isNonBlankString(raw.platform)) fail('has no chat platform')
  if (!isNonBlankString(raw.channelId)) fail('has no chat channelId')
  if (!isChannelType(raw.channelType)) fail('has no chat channelType (dm, group or thread)')
  // A record from before accounts existed has none: it is the default account's chat.
  if (raw.account !== undefined && (typeof raw.account !== 'string' || !isAccountId(raw.account)))
    fail('has a chat account that is no account id')
  return {
    platform: raw.platform,
    channelId: raw.channelId,
    channelType: raw.channelType,
    ...(typeof raw.account === 'string' && raw.account !== DEFAULT_ACCOUNT
      ? { account: raw.account }
      : {}),
  }
}
