import type { UseAgentOptions } from 'loopzero-agents/client/react'

/**
 * The page's transport configuration (plan glossary): where the page posts a chat message and the
 * headers it sends. The page passes both to `useAgent`, and the live check passes the same two to an
 * `HttpTransport`, so the live run exercises what the browser sends.
 */
export const WEBCHAT_API = '/webchat/chat'

/** Where the page moves a chat back before one of the owner's messages (`WEBCHAT_REWIND_PATH`, #61). */
export const WEBCHAT_REWIND = '/webchat/rewind'

/** Where the page writes the owner's mark on a reply to the LoopClaw log (`WEBCHAT_MARK_PATH`, #75). */
export const WEBCHAT_MARK = '/webchat/reaction'

/** Where the page sends a recording to be transcribed into the composer (`WEBCHAT_DICTATION_PATH`, #76). */
export const WEBCHAT_DICTATION = '/webchat/dictation'

/**
 * The token travels in the `Authorization` header only, never in a URL (FR-009). Without one the
 * browser holds a session cookie (OC-129, OC-153), which it sends by itself on a same-origin post.
 */
export function webchatAgentOptions(token: string | undefined): { readonly headers: Record<string, string> } {
  const headers: Record<string, string> = token === undefined ? {} : { Authorization: `Bearer ${token}` }
  const options = { headers } satisfies UseAgentOptions
  return options
}
