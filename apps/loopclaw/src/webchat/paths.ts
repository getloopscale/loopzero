/** The WebChat URL space: every path the routes serve and the dispatch sends to them, spelled once. */

export const WEBCHAT_ROUTE = '/webchat'
/** Where the page posts a chat message; `web/agent-options.ts` spells it for the browser, tied by a test. */
export const WEBCHAT_CHAT_PATH = `${WEBCHAT_ROUTE}/chat`
/** The sandboxed frame that runs an html widget; the page posts the markup to it. */
export const WEBCHAT_SANDBOX_PATH = `${WEBCHAT_ROUTE}/sandbox`
/** What the page shows beside the chat: the model, the connected platforms and the scheduled jobs. */
export const WEBCHAT_OVERVIEW_PATH = `${WEBCHAT_ROUTE}/overview`
/** Where the page moves a chat back before one of the owner's messages, to retry or edit it (#61). */
export const WEBCHAT_REWIND_PATH = `${WEBCHAT_ROUTE}/rewind`
/** Where the page writes the owner's mark on a reply to the LoopClaw log (#75). */
export const WEBCHAT_MARK_PATH = `${WEBCHAT_ROUTE}/reaction`
/** Where the page sends a recording to be transcribed into the composer (#76). */
export const WEBCHAT_DICTATION_PATH = `${WEBCHAT_ROUTE}/dictation`
/** Added in #54. `GET`: the shell commands waiting for the owner; `POST <path>/<id>`: answer one. */
export const WEBCHAT_APPROVALS_PATH = `${WEBCHAT_ROUTE}/approvals`
/** `GET ?chat=<id>`: what the jobs scheduled from that owner chat answered (#53). */
export const WEBCHAT_SCHEDULED_PATH = `${WEBCHAT_ROUTE}/scheduled`
export const WEBCHAT_ASSETS_PREFIX = `${WEBCHAT_ROUTE}/assets/`

/** `/webchat` itself or anything under `/webchat/`, and not `/webchatx` (EC-4). */
export function isWebchatPath(pathname: string): boolean {
  return pathname === WEBCHAT_ROUTE || pathname.startsWith(`${WEBCHAT_ROUTE}/`)
}
