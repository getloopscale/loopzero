import { describeChat, sameChat, type SessionChat } from './session-chat.js'
import { SessionError } from './session-error.js'

/** A session opened afresh in a chat: its key and the id of the agent that holds its history. */
export interface OpenedSession {
  readonly sessionKey: string
  readonly sessionId: string
}

/** What `create` returns: OpenClaw's `sessions_create` result, for a chat. */
export interface CreatedSession extends OpenedSession {
  readonly chat: SessionChat
  /** Whether the first turn started; `false` with no message, or when it failed to start. */
  readonly runStarted: boolean
  /** Why the first turn did not start. The session still exists: look before creating another. */
  readonly runError?: string
}

export interface CreateSessionRequest {
  /** The instruction the first turn starts with; absent, the session is created idle. */
  readonly message?: string
  /** The chat the session lives in; absent, the requesting session's own chat. */
  readonly chat?: SessionChat
}

export interface SessionLauncherOptions {
  /**
   * The chats a session may be created in, for a request from `origin` (the requesting session's
   * chat, when there is one). Typically the origin and the chats the owner declared.
   */
  readonly allowedChats: (origin: SessionChat | undefined) => readonly SessionChat[]
  /**
   * Open a fresh session in `chat`, with an empty history: the chat's next conversation. The one it
   * held before is kept, as after a `/new`.
   */
  readonly open: (chat: SessionChat) => Promise<OpenedSession>
  /**
   * Start the first turn of `session` on `message`. Resolves once the run has started; the app
   * delivers its answer to the chat when it ends. A rejection is the run's start failure.
   */
  readonly start: (chat: SessionChat, session: OpenedSession, message: string) => Promise<void>
  /** The longest first message accepted. Default: 16 000. */
  readonly maxMessageChars?: number
}

export interface SessionLauncher {
  /**
   * Create a session the person can return to and steer in its chat. It is not a supervised child:
   * its answers go to its chat, never back to the requester. `target_required` with no chat and no
   * origin, `target_not_allowed` for a chat outside `allowedChats`, `invalid_input` for a blank or
   * oversized message.
   */
  create(request: CreateSessionRequest, origin?: SessionChat): Promise<CreatedSession>
}

const DEFAULT_MESSAGE_CHARS = 16_000

/**
 * `sessions_create` for a chat app: a new, independent conversation with its own history in a chat
 * the owner may use, optionally started on a first instruction, answered in that chat.
 */
export function createSessionLauncher(options: SessionLauncherOptions): SessionLauncher {
  const maxMessageChars = options.maxMessageChars ?? DEFAULT_MESSAGE_CHARS
  return {
    async create(request, origin) {
      const message = request.message
      if (message?.trim() === '') {
        throw new SessionError(
          'invalid_input',
          'the first message is blank; leave it out to create an idle session',
        )
      }
      if (message !== undefined && message.length > maxMessageChars) {
        throw new SessionError(
          'invalid_input',
          `the first message holds at most ${String(maxMessageChars)} characters`,
        )
      }
      const chat = request.chat ?? origin
      if (chat === undefined) {
        throw new SessionError(
          'target_required',
          'name the chat the session is created in (platform, channelType, channelId)',
        )
      }
      const allowed = options.allowedChats(origin)
      const match = allowed.find((candidate) => sameChat(candidate, chat))
      if (match === undefined) {
        const listed = allowed.map(describeChat).join(', ')
        throw new SessionError(
          'target_not_allowed',
          `a session cannot be created in ${describeChat(chat)}; allowed: ${listed === '' ? 'none' : listed}`,
        )
      }
      const opened = await options.open(match)
      if (message === undefined) return { ...opened, chat: match, runStarted: false }
      try {
        await options.start(match, opened, message.trim())
        return { ...opened, chat: match, runStarted: true }
      } catch (error) {
        return {
          ...opened,
          chat: match,
          runStarted: false,
          runError: error instanceof Error ? error.message : String(error),
        }
      }
    },
  }
}
