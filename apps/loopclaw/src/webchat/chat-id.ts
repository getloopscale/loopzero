import { AsyncLocalStorage } from 'node:async_hooks'

import type { MessageEvent } from 'loopzero-gateway'

/**
 * The sender of a WebChat turn made by a browser that holds an owner's session (paired by an owner,
 * signed in by `loopclaw open`, or a Telegram Mini App of an owner; getloopscale/loopzero#52).
 * `isPolicyOwner` counts `webchat:owner` as an owner. No adapter delivers `webchat` events: only the
 * WebChat route builds them, after it checked the session.
 */
export const WEBCHAT_OWNER_SENDER = 'owner'

const ownerRequest = new AsyncLocalStorage<boolean>()

/** Run `work` for a request whose browser holds an owner's session, so the chat events it builds are the owner's. */
export function asWebchatOwner<T>(owner: boolean, work: () => T): T {
  return ownerRequest.run(owner, work)
}

/** True while a request of a browser holding an owner's session is answered. */
export function isWebchatOwner(): boolean {
  return ownerRequest.getStore() === true
}

/**
 * The session event of a chat. A tab holding the WebChat token, or a proxy-authenticated visitor,
 * gets a group channel of the chat's own, so its session key is `webchat-grp-<id>` whatever
 * `LOOPCLAW_DM_SCOPE` says, two chat ids never share one, and no tool is offered. Inside
 * `asWebchatOwner(true, ...)` the chat is the owner's direct chat, which gets the owner's tools.
 */
export function webchatEvent(chatId: string): MessageEvent {
  const owner = ownerRequest.getStore() === true
  return {
    platform: 'webchat',
    channel: { type: owner ? 'dm' : 'group', id: chatId },
    sender: { id: owner ? WEBCHAT_OWNER_SENDER : 'webchat' },
  } as unknown as MessageEvent
}
