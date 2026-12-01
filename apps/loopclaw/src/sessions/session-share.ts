// OC-148 and OC-149 — sharing a chat session as a read-only public link, and receiving sanitized
// session snapshots from other instances into a catalog. The capability is `loopzero-host/session-share`;
// this module reads LoopClaw's settings, words the `/share` replies and mounts the routes.
import { join } from 'node:path'

import { type CommandDefinition, defineCommand } from 'loopzero-agents/commands'
import { type MessageEvent, senderKey } from 'loopzero-gateway'
import {
  buildSessionSnapshot,
  createSessionShareRoutes,
  openSessionShareStore,
  SessionShareError,
  type SessionShareRoutes,
  type SessionShareStore,
} from 'loopzero-host/session-share'
import type { SessionMessage } from 'loopzero-sdk'

import { LoopClawConfigError } from '../control-plane/errors.js'
import type { PartialHandler } from '../control-plane/http-dispatch.js'
import { OWNER_ONLY_REPLY } from '../channels/owner-commands.js'

type Env = Readonly<Record<string, string | undefined>>

const DAY_MS = 86_400_000
const MIN_TOKEN_LENGTH = 16

export interface SessionShareSettings {
  /** `LOOPCLAW_PUBLIC_URL`: the address people reach this instance at, the base of every link. */
  readonly publicUrl: string
  /** `LOOPCLAW_SESSION_SHARE_DAYS`: how long a link and a received snapshot live. Default 7. */
  readonly days: number
  /** `LOOPCLAW_SESSION_SHARE_TOOL_OUTPUT`: `drop` (default) or `keep`. */
  readonly toolOutput: 'drop' | 'keep'
  /** `LOOPCLAW_SESSION_SHARE_TOKEN`: turns on `/api/v1/shared-sessions` (receive, list, revoke). */
  readonly apiToken?: string
}

export const SHARE_USAGE_REPLY = 'Usage: /share (a read-only link to this conversation) | /share revoke (end its links)'
export const SHARE_EMPTY_REPLY = 'This conversation has no message to share yet.'
export const SHARE_FAILED_REPLY = 'I could not share this conversation.'

/** `/share` as `/help` lists it. */
export const SHARE_COMMAND_DESCRIPTION = {
  name: 'share',
  usage: '/share [revoke]',
  description: 'a read-only public link to this conversation, or end its links (owner only)',
} as const

/** `LOOPCLAW_SESSION_SHARE=on` and what it needs; `undefined` when off (the default). */
export function readSessionShareSettings(env: Env): SessionShareSettings | undefined {
  const variable = 'LOOPCLAW_SESSION_SHARE'
  const value = env[variable]?.trim().toLowerCase() ?? ''
  if (value === '' || value === 'off') return undefined
  if (value !== 'on') throw new LoopClawConfigError(`${variable} must be "on" or "off"`, { variable })
  const publicUrl = env.LOOPCLAW_PUBLIC_URL?.trim() ?? ''
  if (!/^https?:\/\/[^\s/]+/.test(publicUrl)) {
    throw new LoopClawConfigError(`${variable}=on needs LOOPCLAW_PUBLIC_URL, the http(s) address links point at`, {
      variable: 'LOOPCLAW_PUBLIC_URL',
    })
  }
  const daysText = env.LOOPCLAW_SESSION_SHARE_DAYS?.trim() || '7'
  const days = Number(daysText)
  if (!/^\d+$/.test(daysText) || days < 1 || days > 365) {
    throw new LoopClawConfigError('LOOPCLAW_SESSION_SHARE_DAYS must be a whole number of days, 1 to 365', {
      variable: 'LOOPCLAW_SESSION_SHARE_DAYS',
    })
  }
  const toolOutput = env.LOOPCLAW_SESSION_SHARE_TOOL_OUTPUT?.trim().toLowerCase() || 'drop'
  if (toolOutput !== 'drop' && toolOutput !== 'keep') {
    throw new LoopClawConfigError('LOOPCLAW_SESSION_SHARE_TOOL_OUTPUT must be "drop" or "keep"', {
      variable: 'LOOPCLAW_SESSION_SHARE_TOOL_OUTPUT',
    })
  }
  const apiToken = env.LOOPCLAW_SESSION_SHARE_TOKEN?.trim() || undefined
  if (apiToken !== undefined && apiToken.length < MIN_TOKEN_LENGTH) {
    throw new LoopClawConfigError(`LOOPCLAW_SESSION_SHARE_TOKEN must hold at least ${String(MIN_TOKEN_LENGTH)} characters`, {
      variable: 'LOOPCLAW_SESSION_SHARE_TOKEN',
    })
  }
  return { publicUrl, days, toolOutput, ...(apiToken === undefined ? {} : { apiToken }) }
}

/** The running share: its store, its routes, and what `/share` needs. */
export interface LoopClawSessionShare {
  readonly settings: SessionShareSettings
  readonly store: SessionShareStore
  readonly routes: SessionShareRoutes
  /** The values no shared text may carry (`processSecrets`). */
  readonly secrets: readonly string[]
}

/** Open the store under `<stateDir>/shared-sessions.json` and build the routes. */
export function openLoopClawSessionShare(
  settings: SessionShareSettings,
  options: { readonly stateDir: string; readonly secrets: readonly string[]; readonly write: (line: string) => void },
): LoopClawSessionShare {
  const store = openSessionShareStore({ file: join(options.stateDir, 'shared-sessions.json') })
  const routes = createSessionShareRoutes({
    store,
    receiveTtlMs: settings.days * DAY_MS,
    assistantLabel: 'LoopClaw',
    onError: (error) => options.write(`loopclaw: session share: ${error instanceof Error ? error.message : String(error)}`),
    ...(settings.apiToken === undefined ? {} : { apiToken: settings.apiToken }),
  })
  return { settings, store, routes, secrets: options.secrets }
}

/** The share routes ahead of `next`, on the one listener. */
export function sessionShareFirst(share: LoopClawSessionShare | undefined, next: PartialHandler | undefined): PartialHandler | undefined {
  if (share === undefined) return next
  return async (request) => (await share.routes.handle(request)) ?? (await next?.(request))
}

/** What `/share` reads of the chat: its conversation, its session key, and who is an owner. */
export interface ShareCommandAccess {
  readonly share: LoopClawSessionShare
  readonly read: (event: MessageEvent, options: { readonly waitForWrites: boolean }) => Promise<readonly SessionMessage[]>
  readonly keyOf: (event: MessageEvent) => string
  readonly isOwner: (event: MessageEvent) => boolean
  readonly now?: () => Date
}

/** Create a link for the event's conversation and word the reply. */
export async function answerShare(access: ShareCommandAccess, event: MessageEvent, arg: string): Promise<string> {
  const { share } = access
  const verb = arg.trim().toLowerCase()
  const sessionKey = access.keyOf(event)
  if (verb === 'revoke') {
    const ended = await share.store.revokeSession(sessionKey)
    return ended === 0 ? 'This conversation has no live link.' : `Ended ${String(ended)} link${ended === 1 ? '' : 's'} to this conversation.`
  }
  if (verb !== '') return SHARE_USAGE_REPLY
  const messages = await access.read(event, { waitForWrites: true })
  let snapshot
  try {
    snapshot = buildSessionSnapshot(messages, {
      title: `Conversation on ${event.platform}`,
      source: 'loopclaw',
      owner: senderKey(event.platform, event.sender.id),
      secrets: share.secrets,
      toolOutput: share.settings.toolOutput,
      ...(access.now === undefined ? {} : { now: access.now }),
    })
  } catch (error) {
    if (error instanceof SessionShareError && error.code === 'empty_session') return SHARE_EMPTY_REPLY
    throw error
  }
  const created = await share.store.publish(snapshot, { ttlMs: share.settings.days * DAY_MS, sessionKey })
  const url = share.routes.pageUrl(share.settings.publicUrl, created.id)
  return [
    `Read-only link to this conversation (${String(snapshot.messages.length)} messages), live until ${created.expiresAt.slice(0, 10)}:`,
    url,
    'Anyone with the link can read it. Secrets I know of were masked; end it with /share revoke.',
  ].join('\n')
}

/** `/share` and `/share revoke`: an owner's command, answered without a model turn. */
export function sessionShareCommand<Ctx extends { readonly event: MessageEvent }>(
  say: (ctx: Ctx, text: string) => Promise<void>,
  fail: (ctx: Ctx, text: string, error: unknown) => Promise<never>,
  access: ShareCommandAccess,
): CommandDefinition<Ctx> {
  return defineCommand<Ctx>({
    name: SHARE_COMMAND_DESCRIPTION.name,
    description: SHARE_COMMAND_DESCRIPTION.description,
    arg: 'optional',
    run: async (arg, ctx) => {
      if (!access.isOwner(ctx.event)) return say(ctx, OWNER_ONLY_REPLY)
      let reply: string
      try {
        reply = await answerShare(access, ctx.event, arg)
      } catch (error) {
        return fail(ctx, SHARE_FAILED_REPLY, error)
      }
      return say(ctx, reply)
    },
  })
}
