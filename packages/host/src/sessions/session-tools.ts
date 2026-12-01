import type { CustomTool } from 'loopzero-sdk'

import { DEFAULT_ACCOUNT, isAccountId } from '../channel-accounts/accounts.js'

import { isRecord } from './json-records.js'
import { readProgressCardInput, type ProgressCards } from './progress-card.js'
import { describeChat, isChannelType, type SessionChat } from './session-chat.js'
import { SessionError } from './session-error.js'
import type { SessionLauncher } from './session-launcher.js'
import type { SessionProjectBinding, SessionProjects } from './session-projects.js'
import { readSnoozeTime, type SessionSnoozes } from './session-snoozes.js'

/** A session a tool acts on: its key and the chat it lives in. */
export interface ToolSession {
  readonly sessionKey: string
  readonly chat: SessionChat
}

/**
 * How a session tool finds the session it acts on. `threadId` is the calling run's session identity
 * (the SDK's `ToolContext.threadId`); `sessionKey` is the key the model named, when the tool takes
 * one. Returns `undefined` when neither names a session the app knows.
 */
export type ToolSessionResolver = (call: {
  readonly threadId: string | undefined
  readonly sessionKey: string | undefined
}) => ToolSession | undefined

type ToolInput = Record<string, unknown>
type ToolContext = Parameters<CustomTool['handler']>[1]

const ok = (value: Record<string, unknown>): string => JSON.stringify({ ok: true, ...value })
const refused = (error: unknown): string =>
  JSON.stringify({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(error instanceof SessionError ? { code: error.code } : {}),
  })

/** A `SessionError` (and only one) is answered to the model as `{ ok: false, error, code }`; anything else propagates. */
async function answer(work: () => Promise<string>): Promise<string> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof SessionError) return refused(error)
    throw error
  }
}

function optionalString(input: ToolInput, key: string): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new SessionError('invalid_input', `${key} must be a string`)
  return value
}

const SESSION_KEY_PROPERTY = {
  type: 'string',
  description:
    "The key of another session to act on. Leave it out to act on this conversation's own session.",
} as const

function sessionOf(resolve: ToolSessionResolver, input: ToolInput, ctx: ToolContext): ToolSession {
  const sessionKey = optionalString(input, 'sessionKey')
  const found = resolve({ threadId: ctx?.threadId, sessionKey })
  if (found === undefined) {
    throw new SessionError(
      'unknown_session',
      sessionKey === undefined
        ? 'this run belongs to no chat session; name one with sessionKey'
        : `no chat session ${JSON.stringify(sessionKey)} is known`,
    )
  }
  return found
}

export interface SessionsCreateToolOptions {
  readonly launcher: SessionLauncher
  /** The calling run's own chat, from its `threadId`; `undefined` for a run that is in no chat. */
  readonly originOf: (threadId: string | undefined) => SessionChat | undefined
  /** The chats a session may be created in, as the description lists them. */
  readonly describeTargets?: string
}

/**
 * `sessions_create`: open a new conversation, with its own history, that the person returns to and
 * steers in its chat, optionally started on a first instruction. Not a supervised child: nothing it
 * answers comes back to the caller.
 */
export function sessionsCreateTool(options: SessionsCreateToolOptions): CustomTool {
  return {
    name: 'sessions_create',
    description:
      'Create a new, independent conversation (session) with its own history, in a chat the owner uses, and get back its id. ' +
      "With message, the session's first turn starts on it and the answer goes to that chat. " +
      'Use it only when the person asks to start or create a session or task. It is not a helper you wait for: ' +
      "you never get its answers, so do not wait for one. Creating a session in a chat starts that chat's next conversation; the earlier one is kept, as after /new. " +
      'Without platform and channelId the session is created in this chat, and the conversation you are in ends after this turn. ' +
      (options.describeTargets === undefined ? '' : `Chats allowed: ${options.describeTargets}. `) +
      'Returns JSON: { ok: true, sessionKey, sessionId, chat, runStarted, runError? } or { ok: false, error, code }.',
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description:
            'The instruction the first turn starts with. Leave it out for an idle session.',
        },
        platform: { type: 'string', description: 'The platform of the chat, such as telegram.' },
        channelType: {
          type: 'string',
          enum: ['dm', 'group', 'thread'],
          description: 'The kind of chat. Default: dm.',
        },
        channelId: { type: 'string', description: 'The chat id on that platform.' },
        account: {
          type: 'string',
          description:
            'The account (bot or number) of the platform that owns the chat, when there are several. Default: the default account.',
        },
      },
      additionalProperties: false,
    },
    handler: (input: ToolInput, ctx: ToolContext) =>
      answer(async () => {
        const platform = optionalString(input, 'platform')
        const channelId = optionalString(input, 'channelId')
        const channelType = input.channelType ?? 'dm'
        const account = optionalString(input, 'account')
        if ((platform === undefined) !== (channelId === undefined)) {
          throw new SessionError(
            'invalid_input',
            'name both platform and channelId, or neither for this chat',
          )
        }
        if (!isChannelType(channelType))
          throw new SessionError('invalid_input', 'channelType must be dm, group or thread')
        if (account !== undefined && (platform === undefined || !isAccountId(account)))
          throw new SessionError(
            'invalid_input',
            'account must be an account id, given with platform and channelId',
          )
        const message = optionalString(input, 'message')
        const created = await options.launcher.create(
          {
            ...(message === undefined ? {} : { message }),
            ...(platform === undefined || channelId === undefined
              ? {}
              : {
                  chat: {
                    platform,
                    channelId,
                    channelType,
                    ...(account === undefined || account === DEFAULT_ACCOUNT ? {} : { account }),
                  },
                }),
          },
          options.originOf(ctx?.threadId),
        )
        return ok({ ...created, chat: describeChat(created.chat) })
      }),
  }
}

export interface SessionSnoozeToolOptions {
  readonly snoozes: SessionSnoozes
  readonly resolve: ToolSessionResolver
  readonly clock?: () => number
}

/**
 * `session_snooze`: put a session aside until a time or for a duration (it comes back by itself,
 * with one reminder in its chat and no agent run), bring it back early, or read its snooze.
 */
export function sessionSnoozeTool(options: SessionSnoozeToolOptions): CustomTool {
  const clock = options.clock ?? Date.now
  return {
    name: 'session_snooze',
    description:
      'Snooze a conversation: put it aside until a time or for a duration. When the time comes, a reminder is posted in its chat; ' +
      'nothing runs before the person answers. A new message from the person cancels the snooze. ' +
      'action "snooze" needs exactly one of duration (30m, 2h, 1d, 1w) or until (an ISO 8601 time with a timezone); ' +
      '"wake" brings it back now; "status" reads it. It acts on this conversation unless sessionKey names another. ' +
      'Returns JSON: { ok: true, ... } or { ok: false, error, code }.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['snooze', 'wake', 'status'] },
        duration: { type: 'string', description: 'How long to snooze, such as 30m, 2h, 1d or 1w.' },
        until: {
          type: 'string',
          description: 'When the snooze ends, an ISO 8601 time with a timezone.',
        },
        note: {
          type: 'string',
          description: 'What the reminder says the conversation was put aside for.',
        },
        sessionKey: SESSION_KEY_PROPERTY,
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: (input: ToolInput, ctx: ToolContext) =>
      answer(async () => {
        const session = sessionOf(options.resolve, input, ctx)
        const action = input.action
        if (action === 'status') {
          const held = options.snoozes.get(session.sessionKey)
          return ok({
            sessionKey: session.sessionKey,
            snoozed: held !== undefined,
            ...(held === undefined
              ? {}
              : { until: new Date(held.until).toISOString(), note: held.note }),
          })
        }
        if (action === 'wake') {
          return ok({
            sessionKey: session.sessionKey,
            woken: await options.snoozes.wake(session.sessionKey),
          })
        }
        if (action !== 'snooze')
          throw new SessionError('invalid_input', 'action must be snooze, wake or status')
        const duration = optionalString(input, 'duration')
        const until = optionalString(input, 'until')
        const note = optionalString(input, 'note')
        const snooze = await options.snoozes.snooze({
          sessionKey: session.sessionKey,
          chat: session.chat,
          until: readSnoozeTime(
            {
              ...(duration === undefined ? {} : { duration }),
              ...(until === undefined ? {} : { until }),
            },
            clock(),
          ),
          ...(note === undefined ? {} : { note }),
        })
        return ok({
          sessionKey: snooze.sessionKey,
          until: new Date(snooze.until).toISOString(),
          chat: describeChat(snooze.chat),
        })
      }),
  }
}

export interface SessionProjectToolOptions {
  readonly projects: SessionProjects
  readonly resolve: ToolSessionResolver
  /** Called once a session moved, so the app reopens its agent on the project for the next turn. */
  readonly onMoved?: (binding: SessionProjectBinding) => void | Promise<void>
}

const bindingView = (binding: SessionProjectBinding): Record<string, unknown> => ({
  sessionKey: binding.sessionKey,
  projectId: binding.projectId,
  directory: binding.directory,
  ...(binding.branch === undefined ? {} : { branch: binding.branch }),
})

/**
 * `session_project`: list the registered projects, move a session into one (once; it then works in a
 * checkout of its own), or read which project a session works on.
 */
export function sessionProjectTool(options: SessionProjectToolOptions): CustomTool {
  return {
    name: 'session_project',
    description:
      'Work on a registered project. action "list" returns the projects; "move" moves this conversation into one (projectId): ' +
      'it keeps its history and from the next turn works in its own checkout of the project, on a branch of its own, with the project instructions; ' +
      'a conversation moves only once. "status" says which project it works on. sessionKey names another session. ' +
      'Returns JSON: { ok: true, ... } or { ok: false, error, code }.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'move', 'status'] },
        projectId: { type: 'string', description: 'The project to move into, for action "move".' },
        sessionKey: SESSION_KEY_PROPERTY,
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: (input: ToolInput, ctx: ToolContext) =>
      answer(async () => {
        if (input.action === 'list') {
          const projects = await options.projects.list()
          return ok({
            projects: projects.map(({ id, name, originUrl }) => ({
              id,
              name,
              ...(originUrl === undefined ? {} : { originUrl }),
            })),
          })
        }
        const session = sessionOf(options.resolve, input, ctx)
        if (input.action === 'status') {
          const binding = options.projects.bindingOf(session.sessionKey)
          return ok({
            sessionKey: session.sessionKey,
            project: binding === undefined ? null : bindingView(binding),
          })
        }
        if (input.action !== 'move')
          throw new SessionError('invalid_input', 'action must be list, move or status')
        const projectId = optionalString(input, 'projectId')
        if (projectId === undefined)
          throw new SessionError('invalid_input', 'action "move" needs projectId')
        const binding = await options.projects.move(session.sessionKey, projectId)
        await options.onMoved?.(binding)
        return ok({
          ...bindingView(binding),
          note: 'From the next turn this conversation works in that checkout.',
        })
      }),
  }
}

export interface ProgressCardToolOptions {
  readonly cards: ProgressCards
  readonly resolve: ToolSessionResolver
}

/**
 * `progress_card`: the session's one status card, a plan of steps and a short note. Each call
 * replaces the whole card; a call with no step and no note clears it.
 */
export function progressCardTool(options: ProgressCardToolOptions): CustomTool {
  return {
    name: 'progress_card',
    description:
      'Show the person your progress on long work: a plan of up to 50 ordered steps (pending, in_progress, completed; at most one in_progress) ' +
      'and a short markdown note for results, blockers or next steps (do not repeat the plan in it). Each call replaces the whole card, ' +
      'so always send the full plan. Call with no plan and no markdown to clear it. Never invent percentages. ' +
      'Returns JSON: { ok: true, steps, completed } or { ok: false, error, code }.',
    inputSchema: {
      type: 'object',
      properties: {
        plan: {
          type: 'array',
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              step: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['step', 'status'],
            additionalProperties: false,
          },
        },
        markdown: { type: 'string', description: 'A compact note, at most 8192 bytes.' },
      },
      additionalProperties: false,
    },
    handler: (input: ToolInput, ctx: ToolContext) =>
      answer(async () => {
        if (!isRecord(input)) throw new SessionError('invalid_input', 'the input must be an object')
        const session = sessionOf(options.resolve, {}, ctx)
        const card = await options.cards.write(session.sessionKey, readProgressCardInput(input))
        if (card === undefined) return ok({ cleared: true, message: 'Progress card cleared.' })
        return ok({
          steps: card.plan.length,
          completed: card.plan.filter((step) => step.status === 'completed').length,
        })
      }),
  }
}
