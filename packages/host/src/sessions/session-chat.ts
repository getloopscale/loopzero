import { isNonBlankString, isRecord } from './json-records.js'

/** The chat a session lives in: one channel of one platform. */
export interface SessionChat {
  readonly platform: string
  readonly channelId: string
  readonly channelType: 'dm' | 'group' | 'thread'
}

const CHANNEL_TYPES: readonly SessionChat['channelType'][] = ['dm', 'group', 'thread']

/** Whether two chats are the same channel of the same platform. */
export function sameChat(a: SessionChat, b: SessionChat): boolean {
  return a.platform === b.platform && a.channelId === b.channelId
}

/** `platform:channelType:channelId`, the way the tools show a chat to the model. */
export function describeChat(chat: SessionChat): string {
  return `${chat.platform}:${chat.channelType}:${chat.channelId}`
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
  return {
    platform: raw.platform,
    channelId: raw.channelId,
    channelType: raw.channelType,
  }
}
