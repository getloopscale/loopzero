import type { BasePlatformAdapter, GatewayContext, GatewayHandler, MessageEvent, OutboundAttachment, SendResult } from 'loopzero-gateway'
import { createCommandRegistry, defineCommand, sessionCommands } from 'loopzero-agents/commands'

import { learnPrompt } from 'loopzero-agents/tools'
import type { ChatMessage } from 'loopzero-presenter'

import type { TurnAgent, TurnModel, TurnRun } from '../agent-port.js'
import { ownerCommands, type OwnerInspection, type ReasoningSwitch } from './owner-commands.js'
import { type ConversationAccess, conversationCommands, type ConversationCommandOptions } from './conversation-commands.js'
import { maskSecrets } from 'loopzero-gateway'
import { type BroadcastOptions, createMaskedBroadcast } from './broadcast-groups.js'
import { type DisplayConfig, resolveDisplay } from './display-config.js'
import { createProgressGate } from './progress.js'
import { AgentTurnError, createAgentHandler } from 'loopzero-gateway-agent'
import type { AgentLease, BroadcastGroups, RunningTurn } from 'loopzero-gateway-agent'
import { type GoalSettings, GOAL_USAGE_REPLY, runGoal } from './goal-command.js'
import { sessionShareCommand, type ShareCommandAccess } from '../sessions/session-share.js'
import type { SessionLease } from '../sessions/session-agents.js'
import type { TurnProgress } from '../sessions/session-features.js'
import { formatUsageFooter, formatUsageLine, usageOf } from '../usage/turn-usage.js'
import type { UsageMode } from './usage-hook.js'
import { THINKING_LEVELS, type ThinkingLevel } from '../agent/create-agent.js'
import { type CompactSettings, compactIfNeeded, runCompact } from './compact-command.js'
import { AdvisorHistory, reviewQuietly, steerNote, type AdvisorSettings } from './advisor.js'

/** The reply to a turn that produced no visible answer (D8): reasoning only, tools only, nothing. */
export const NO_ANSWER_REPLY = 'I could not come up with an answer to that.'

/** The one line `/new` and `/reset` answer with. */
export const NEW_CONVERSATION_REPLY = 'Started a new conversation.'

/** The one line a `/new` or `/reset` that could not be saved answers with. */
export const RESET_FAILED_REPLY = 'I could not start a new conversation; this one goes on.'

export const STEER_USAGE_REPLY = 'Usage: /steer <text> (redirects the turn that is running)'
export const STEER_IDLE_REPLY = 'Nothing is running to steer; send your message as usual.'
export const STEERED_REPLY = 'Steering the running turn.'
export const STOPPED_REPLY = 'Stopped the running turn.'
export const STOP_IDLE_REPLY = 'Nothing is running to stop.'

/** One running turn: `stop` exists once the run has started and ends it. */
interface ActiveTurn {
  stop?: () => Promise<void>
  /** Set by `/stop`: the turn ended because the person asked, which is not a failure. */
  stopped?: boolean
}

/** The turns each session agent is running now, so `/steer` and `/stop` find the one to act on. */
const activeTurns = new WeakMap<object, Set<ActiveTurn>>()

/** Note a running turn of `agent`; the returned function removes exactly that entry. */
function trackTurn(agent: object, turn: ActiveTurn): () => void {
  const turns = activeTurns.get(agent) ?? new Set<ActiveTurn>()
  turns.add(turn)
  activeTurns.set(agent, turns)
  return () => void turns.delete(turn)
}

function answerThink(think: (event: MessageEvent, level: ThinkingLevel) => void, event: MessageEvent, arg: string): string {
  const level = arg.toLowerCase()
  if ( !(THINKING_LEVELS as readonly string[]).includes(level)) return `Usage: /think ${THINKING_LEVELS.join('|')} (only these levels)`
  think(event, level as ThinkingLevel)
  return `Thinking level set to ${level}.`
}

export type { TurnAgent, TurnRun } from '../agent-port.js'
export type { BroadcastOptions } from './broadcast-groups.js'

export interface ReplyHandlerOptions {
  /**
   * One request boundary per message, holding a lease on the agent of the message's session; the
   * composition root's chat `withAgent`.
   */
  readonly withAgent: <R>(event: MessageEvent, work: (lease: SessionLease) => R | Promise<R>) => Promise<R>
  /** Start the event's session afresh; `ChatSessionPool.reset`. */
  readonly reset: (event: MessageEvent) => Promise<void>
  /** `/think <level>`: set the session's thinking level; without it, `/think` is an ordinary message. */
  readonly think?: (event: MessageEvent, level: ThinkingLevel) => void
  /** `/learn` (OC-73): whether this message's session can write a skill. Absent, `/learn` is an ordinary message. */
  readonly learn?: (event: MessageEvent) => boolean
  /** Without it, every channel is its own conversation. */
  readonly broadcast?: BroadcastOptions
  /**
   * Values no reply may carry (`processSecrets`, B-398 FR-006): masked in the origin's reply and in
   * the answer a broadcast group's other members and thread receive. Default: none.
   */
  readonly secrets?: readonly string[]
  /** What `/goal` runs with (B-397 FR-008); without it, `/goal` is an ordinary message. */
  readonly goal?: GoalSettings
  /** Per-platform display overrides (B-370); without them each platform keeps its tier's defaults. */
  readonly display?: DisplayConfig
  /** `LOOPCLAW_INCOGNITO=on`: progress lines carry no tool input, status detail or reasoning. */
  readonly incognito?: boolean
  /** A finished turn's usage: its line, and the footer its conversation's `/usage` asks for (FR-005). */
  readonly usage?: ReplyUsageOptions
  /** `/compact` and the `LOOPCLAW_COMPACT_AT` threshold (OC-53); without it, `/compact` is an ordinary message. */
  readonly compact?: CompactSettings
  /**
   * `LOOPCLAW_ACK_REACTION`: the emoji that reacts to an inbound message when its turn starts, and
   * the started adapters that send it. Typing while a turn runs is the runner's, not this handler's.
   */
  readonly ack?: {
    /** One emoji for every platform, or what each platform reacts with (`undefined`: no reaction there). */
    readonly emoji: string | ((platform: string) => string | undefined)
    readonly adapters: () => readonly BasePlatformAdapter[]
  }
  /** `LOOPCLAW_ADVISOR=on` (OC-118): a reviewer that steers the running turn; without it, none. */
  readonly advisor?: AdvisorSettings
  /**
   * The images the message's session made and has not sent yet (OC-64); taking them empties the
   * list. They go out with the turn's next reply, and without this option no reply carries any.
   */
  readonly images?: (event: MessageEvent) => readonly OutboundAttachment[]
  /** `/skills`, `/plugins`, `/mcp` and `/config` (OC-105); without it those are ordinary messages. */
  readonly inspect?: OwnerInspection
  /** `/reasoning on|off` (OC-105); without it, `/reasoning` is an ordinary message. */
  readonly reasoning?: ReasoningSwitch
  /**
   * `/fork`, `/btw`, `/export`, `/loop`, `/allowlist` and `/fast`; each without its member is an
   * ordinary message. With `fast`, a session that turned it on runs its turns on the fast model.
   */
  /**
   * `LOOPCLAW_PROGRESS_CARD=on`: the turn's progress card, one message edited as tools and plan
   * steps move, which replaces the tool progress lines; `undefined` where the chat cannot edit.
   */
  readonly progressCard?: (event: MessageEvent) => TurnProgress | undefined
  readonly conversationCommands?: Omit<ConversationCommandOptions, 'secrets' | 'conversation'> & {
    readonly conversation?: Omit<ConversationAccess, 'busy'>
  }
  /** `/share` (OC-149) with `LOOPCLAW_SESSION_SHARE=on`; without it, `/share` is an ordinary message. */
  readonly sessionShare?: ShareCommandAccess
}

export interface ReplyUsageOptions {
  /** The conversation's `/usage` mode, read when the reply is sent (EC-7). */
  readonly modeFor: (event: MessageEvent) => UsageMode
  /** The model the chat agents run (`LOOPCLAW_MODEL`). */
  readonly model: string
  /** Where the usage line goes; the masked write. */
  readonly write: (line: string) => void
}

export { AgentTurnError }

/** A reply the platform refused. Carries the code, never the message text. */
export class ReplyDeliveryError extends Error {
  constructor(
    readonly platform: string,
    readonly code: string,
    options?: { readonly cause?: unknown },
  ) {
    super(`${platform}: reply was not delivered (${code})`, options)
    this.name = 'ReplyDeliveryError'
  }
}

/** The one line a turn that failed answers with. */
const ERROR_REPLY = 'Something went wrong on my side and I could not finish that.'

/**
 * Send the turn's one reply. When the turn already failed, a reply that also fails keeps the turn's
 * error as its cause, so the runner's `on_error` sees why the person was answered at all.
 */
async function send(
  ctx: GatewayContext,
  reply: Pick<ChatMessage, 'text' | 'format'>,
  turnFailure: TurnOutcome,
): Promise<void> {
  const cause = turnFailure.failed ? { cause: turnFailure.error } : undefined
  let result: SendResult
  try {
    result = await ctx.reply(reply.text, { ...(reply.format ? { format: reply.format } : {}) })
  } catch (error) {
    if (cause === undefined) throw error
    throw new AggregateError(
      [cause.cause, error],
      `${ctx.event.platform}: the turn failed and its reply could not be sent`,
    )
  }
  if (!result.ok) throw new ReplyDeliveryError(ctx.event.platform, result.error?.code ?? 'unknown', cause)
}

type TurnOutcome =
  | { readonly failed: false; readonly answer: string }
  | { readonly failed: true; readonly error: unknown }

/** The advisor's review of one running turn: its advice steers the turn while it runs, never after. */
interface AdvisorWatch {
  start(agent: TurnAgent, prompt: string): void
  stop(): void
  record(answer: string): void
}

function watchTurn(settings: AdvisorSettings, history: AdvisorHistory, key: string): AdvisorWatch {
  let running = true
  let prompt = ''
  return {
    start(agent, text) {
      prompt = text
      void reviewQuietly(settings, history.of(key), text).then(async (advice) => {
        if (advice === undefined) {
          settings.write(`advisor: no correction for session ${key}`)
          return
        }
        if (!running) return
        try {
          await agent.send(steerNote(advice), { queueMode: 'steer' })
          settings.write(`advisor: steered session ${key}: ${advice}`)
        } catch {
          settings.write(`advisor: could not steer session ${key}`)
        }
      })
    },
    stop() {
      running = false
    },
    record(answer) {
      history.record(key, { user: prompt, answer })
    },
  }
}

const advisorHistories = new WeakMap<AdvisorSettings, AdvisorHistory>()

function advisorHistoryOf(settings: AdvisorSettings): AdvisorHistory {
  const found = advisorHistories.get(settings) ?? new AdvisorHistory()
  advisorHistories.set(settings, found)
  return found
}

/**
 * One agent turn on the event's prompt, and exactly one reply to the origin (FR-004, D8), by the
 * package's `createAgentHandler`. A failed turn still replies, then throws so the runner fires
 * `on_error`. The agent is the session's, owned by the chat session pool: the request boundary of
 * `withAgent` stays open until the handler releases the lease, after the reply. The package's
 * hooks carry the rest: `onTurnStart` (steering, advisor), `decorateReply` (the `/usage` footer)
 * and `onTurnEnd` (advisor history, compaction, a broadcast group's thread and fan-out).
 */
async function answerTurn(options: ReplyHandlerOptions, broadcast: BroadcastGroups | undefined, event: MessageEvent, ctx: GatewayContext): Promise<void> {
  const secrets = options.secrets ?? []
  const display = resolveDisplay(event.platform, options.display)
  const reasoningShown = options.reasoning?.shown(event)
  const gate = createProgressGate(reasoningShown === undefined ? display : { ...display, show_reasoning: reasoningShown }, options.incognito === true)
  const card = options.progressCard?.(event)
  let boundary: Promise<void> = Promise.resolve()
  let agentId: string | undefined
  let sessionAgent: TurnAgent | undefined
  let advisor: AdvisorWatch | undefined
  let prompt = ''
  let result: Promise<Awaited<ReturnType<TurnRun['wait']>> | undefined> | undefined
  let answer = ''
  let streamFailed = false
  const active: ActiveTurn = {}
  const stopSignal = new AbortController()
  // `/fast`: the session's second model, or its own one back, chosen once the lease names the agent.
  const fast = options.conversationCommands?.fast
  const fastOn = fast?.models?.isOn(fast.keyOf(event)) === true
  const presented = presentable(event)
  const original = (forEvent: MessageEvent): MessageEvent => (forEvent === presented ? event : forEvent)
  const agentFor = (forEvent: MessageEvent): Promise<AgentLease> =>
    new Promise<AgentLease>((resolve, reject) => {
      boundary = options.withAgent(original(forEvent), (lease) =>
        new Promise<void>((released) => {
          agentId = lease.agentId
          sessionAgent = lease.agent
          // Counted from the lease, as before, so a `/steer` finds the turn until it is released.
          const untrack = trackTurn(lease.agent, active)
          resolve({
            // The turn's own signal rides on its send: `run.cancel()` alone moves the run's status
            // and leaves the model request open, so `/stop` aborts the signal as well.
            agent: withTurnSignal(lease.agent, stopSignal.signal, fast?.models?.modelFor(fast.keyOf(event), lease.agent)),
            // The package releases before `onTurnEnd`, so compaction runs here, while the lease is held.
            release: async () => {
              try {
                const run = await result
                if (options.compact !== undefined && lease.agentId !== undefined && run !== undefined && run.status !== 'error' && run.status !== 'cancelled' && !streamFailed) {
                  await compactIfNeeded(options.compact, lease.agentId, run)
                }
              } finally {
                untrack()
                try {
                  lease.release()
                } finally {
                  released()
                }
              }
            },
          })
        }),
      )
      boundary.catch(reject)
    })
  const ackEmoji = typeof options.ack?.emoji === 'function' ? options.ack.emoji(event.platform) : options.ack?.emoji
  const handler = createAgentHandler({
    agentFor,
    prompt: (forEvent) => {
      prompt = broadcast === undefined ? forEvent.text : broadcast.prompt(forEvent)
      return prompt
    },
    noAnswerText: NO_ANSWER_REPLY,
    errorText: ERROR_REPLY,
    secrets,
    progress: (output) => {
      if (output.type === 'error') streamFailed = true
      if (card?.onOutput(output) === true) return undefined
      const lines = gate.lines(output)
      return lines.length === 0 ? undefined : lines.join('\n')
    },
    onTurnStart: (_forEvent, turn: RunningTurn) => {
      result = turn.run.wait().catch(() => undefined)
      active.stop = async () => {
        active.stopped = true
        stopSignal.abort()
        await turn.run.cancel?.()
      }
      if (options.advisor !== undefined) {
        advisor = watchTurn(options.advisor, advisorHistoryOf(options.advisor), agentId ?? event.channel.id)
        if (sessionAgent !== undefined) advisor.start(sessionAgent, prompt)
      }
      return () => advisor?.stop()
    },
    decorateReply: async (reply) => {
      answer = reply
      const usage = options.usage
      const run = await result
      if (usage === undefined || run === undefined || run.status === 'error') return reply
      const turn = usageOf(run, fastOn ? fast!.models!.model : usage.model)
      usage.write(formatUsageLine('channel', turn))
      const mode = usage.modeFor(event)
      return mode === 'off' ? reply : `${reply}\n\n${formatUsageFooter(mode, turn)}`
    },
    onTurnEnd: async (forEvent, outcome) => {
      if (!outcome.failed) {
        advisor?.record(answer)
      }
      // The thread and the other members get the answer without the usage footer.
      await broadcast?.onTurnEnd(original(forEvent), { ...outcome, text: answer === '' ? outcome.text : answer })
    },
    // The ack reaction finds its adapter by the event's platform, which a presented event does not carry.
    ...(ackEmoji === undefined || options.ack === undefined || presented !== event ? {} : { ackEmoji, adapters: [...options.ack.adapters()] }),
  })
  let failure: { readonly error: unknown } | undefined
  // `createAgentHandler` reports a cancelled run as a failed turn: it sends `errorText` and throws.
  // A turn the person stopped is neither, so its error reply is dropped and its throw is not passed
  // on. This goes away once the handler can tell a cancelled run apart (getloopscale/loopzero-gateways#2).
  const quietWhenStopped: GatewayContext = {
    ...ctx,
    reply: async (...args: Parameters<GatewayContext['reply']>) => {
      if (active.stopped === true) return { ok: true, messageId: '' }
      // Reasoning is held until the next progress event shares its message. The SDK's stream ends
      // on the answer with no event after it, so what is still held goes out ahead of this reply.
      // The card becomes the turn's summary above the answer.
      await card?.finish({ failed: streamFailed })
      const held = gate.flush()
      if (held.length > 0) await ctx.reply(held.join('\n'), { format: 'plain' })
      return replyWithImages(ctx, options.images?.(event) ?? [], args)
    },
  }
  try {
    await (broadcast === undefined ? handler : broadcast.wrap(handler))(presented, quietWhenStopped)
  } catch (error) {
    if (!(active.stopped === true && error instanceof AgentTurnError)) failure = { error }
  }
  // The boundary's own failure (a disposal that threw) surfaces when the turn itself did not fail.
  // A turn stopped or failed before its reply still ends its card (a second finish does nothing).
  await card?.finish({ failed: failure !== undefined || streamFailed })
  const disposal = await boundary.then(() => undefined, (error: unknown) => ({ error }))
  const thrown = failure ?? disposal
  if (thrown !== undefined) throw thrown.error
}

/**
 * The synthetic platform (OC-161) as `loopzero-gateway-agent` can answer it: that package renders a
 * reply with `channelRendering(event.platform)`, which knows only the built-in platforms and throws
 * for any other. A synthetic event is handed to it as `discord`, whose rendering leaves Markdown
 * as written; the reply still goes to the synthetic adapter, since the runner's `ctx.reply` is bound
 * to the original event, and the session lease and broadcast hooks get the original event back.
 *
 * Temporary: `loopzero-gateway-agent` gained a `renderings` option for platforms it does not know
 * (loopzero-gateways b5eb6d0), unreleased while this was written. Once LoopClaw depends on a
 * release with it, pass `renderings: { synthetic: ... }` to `createAgentHandler` and delete this.
 */
function presentable(event: MessageEvent): MessageEvent {
  return (event.platform as string) === 'synthetic' ? ({ ...event, platform: 'discord' } as MessageEvent) : event
}

/** What a reply says under its text when the platform's adapter cannot send the images made for it. */
export const IMAGES_NOT_SENT_NOTE = '(This chat cannot receive images. The picture is saved in the workspace, under images/.)'

/**
 * One reply, carrying `images` when there are any. An adapter that cannot send attachments refuses
 * the whole message, so the text goes again alone with a line saying where the picture is.
 */
async function replyWithImages(
  ctx: GatewayContext,
  images: readonly OutboundAttachment[],
  [text, opts]: Parameters<GatewayContext['reply']>,
): Promise<SendResult> {
  if (images.length === 0) return ctx.reply(text, opts)
  const sent = await ctx.reply(text, { ...opts, attachments: images })
  if (sent.ok || sent.error?.code !== 'attachments_unsupported') return sent
  return ctx.reply(`${text}\n\n${IMAGES_NOT_SENT_NOTE}`, opts)
}

/** `agent` with every `send` carrying `signal`, and `model` when one is given; everything else is the agent's own. */
function withTurnSignal<A extends TurnAgent>(agent: A, signal: AbortSignal, model?: TurnModel): A {
  return new Proxy(agent, {
    get(target, key) {
      if (key === 'send') {
        return (message: Parameters<TurnAgent['send']>[0], sendOptions?: Parameters<TurnAgent['send']>[1]) =>
          target.send(message, { ...sendOptions, signal, ...(model === undefined ? {} : { model }) })
      }
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === 'function' ? (value.bind(target) as unknown) : value
    },
  })
}

/** What `/learn` answers a sender whose session has no skill workshop. */
export const LEARN_OWNER_ONLY_REPLY = 'Only an owner can teach me a skill, in a direct message.'

/** End every turn the session is running; with none running, the person is told and no model turn starts. */
async function answerStop(options: ReplyHandlerOptions, event: MessageEvent): Promise<string> {
  return options.withAgent(event, async (lease) => {
    try {
      const stoppable = [...(activeTurns.get(lease.agent) ?? [])].flatMap((turn) => (turn.stop === undefined ? [] : [turn.stop]))
      if (stoppable.length === 0) return STOP_IDLE_REPLY
      await Promise.all(stoppable.map((stop) => stop()))
      return STOPPED_REPLY
    } finally {
      lease.release()
    }
  })
}

/** Whether the session of `event` is running a turn now; takes and releases a lease, and starts none. */
async function turnRunning(options: ReplyHandlerOptions, event: MessageEvent): Promise<boolean> {
  return options.withAgent(event, (lease) => {
    try {
      return (activeTurns.get(lease.agent)?.size ?? 0) > 0
    } finally {
      lease.release()
    }
  })
}

/** Inject `note` into the session's running turn; with none running, nothing is sent and the person is told. */
async function answerSteer(options: ReplyHandlerOptions, event: MessageEvent, note: string): Promise<string> {
  return options.withAgent(event, async (lease) => {
    try {
      if ((activeTurns.get(lease.agent)?.size ?? 0) === 0) return STEER_IDLE_REPLY
      await lease.agent.send(note, { queueMode: 'steer' })
      return STEERED_REPLY
    } finally {
      lease.release()
    }
  })
}

/**
 * One `/goal`: a bare one gets the usage line and takes no lease; otherwise the session's agent runs
 * the goal loop and the person gets one reply, `<status>: <final text>`. A loop that threw is
 * rethrown after that reply, so the runner fires `on_error`. In a broadcast group it is the
 * session's own goal, with no fan-out.
 */
async function answerGoal(settings: GoalSettings, options: ReplyHandlerOptions, event: MessageEvent, ctx: GatewayContext, goal: string): Promise<void> {
  if (goal === '') {
    await send(ctx, { text: GOAL_USAGE_REPLY, format: 'plain' }, { failed: false, answer: GOAL_USAGE_REPLY })
    return
  }
  const outcome = await options.withAgent(event, async (lease) => {
    const untrack = trackTurn(lease.agent, {})
    try {
      return await runGoal(lease.agent, goal, settings)
    } finally {
      untrack()
      lease.release()
    }
  })
  // B-398 FR-006 holds for a goal's reply too: no configured value reaches the chat.
  const reply = maskSecrets(outcome.reply, options.secrets ?? [])
  const failure: TurnOutcome = outcome.error === undefined ? { failed: false, answer: reply } : { failed: true, error: outcome.error }
  await send(ctx, { text: reply, format: 'plain' }, failure)
  if (outcome.error !== undefined) throw outcome.error
}

/** What a channel command acts on: the message and the reply path it arrived on. */
interface ChannelCommandContext {
  readonly event: MessageEvent
  readonly ctx: GatewayContext
}

/**
 * The commands this handler answers itself, in one registry. `/new` and `/reset` are `exact`, so
 * `/new chat` is no command and goes to the model (FR-008); `/think`, `/compact` and `/goal` exist
 * only when their option does, and without it they are ordinary messages.
 */
function channelCommands(options: ReplyHandlerOptions, broadcast: BroadcastGroups | undefined) {
  const say = async ({ ctx }: ChannelCommandContext, text: string): Promise<void> =>
    send(ctx, { text, format: 'plain' }, { failed: false, answer: text })
  const { think, compact, goal } = options
  const shared = sessionCommands<ChannelCommandContext>({
    // No lease and no model turn: a session whose agent cannot be resolved can still be reset.
    // A reset that could not be saved moved nothing; the person is told, and the runner too.
    reset: async (c) => {
      try {
        await options.reset(c.event)
      } catch (error) {
        await send(c.ctx, { text: RESET_FAILED_REPLY, format: 'plain' }, { failed: true, error })
        throw error
      }
      await say(c, NEW_CONVERSATION_REPLY)
    },
    steer: async (arg, c) =>
      say(c, arg === '' ? STEER_USAGE_REPLY : await answerSteer(options, c.event, arg)),
    stop: async (c) => say(c, await answerStop(options, c.event)),
    ...(think === undefined ? {} : { setEffort: (arg: string, c: ChannelCommandContext) => say(c, answerThink(think, c.event, arg)) }),
    ...(compact === undefined
      ? {}
      : {
          compact: async (c: ChannelCommandContext) =>
            say(
              c,
              await options.withAgent(c.event, (lease) =>
                runCompact(compact, lease.agentId).finally(() => lease.release()),
              ),
            ),
        }),
    ...(goal === undefined ? {} : { goal: (arg: string, c: ChannelCommandContext) => answerGoal(goal, options, c.event, c.ctx, arg) }),
  })
  // `/new` and `/reset` stay `exact`; every other verb takes its argument (or none) as typed and
  // answers an empty one with its own usage reply, so the shared "required"/"exact" shapes are relaxed.
  const definitions = shared.map((def) => (def.name === 'new' ? def : { ...def, arg: 'optional' as const, exact: false }))
  const { learn } = options
  if (learn !== undefined) {
    definitions.push(
      defineCommand<ChannelCommandContext>({
        name: 'learn',
        description: 'Write a skill for what was just done, or for what you name',
        arg: 'optional',
        // An ordinary turn on the session's agent, with the command replaced by the request to write the skill.
        run: (arg, c) =>
          learn(c.event) ? answerTurn(options, broadcast, { ...c.event, text: learnPrompt(arg.trim()) }, c.ctx) : say(c, LEARN_OWNER_ONLY_REPLY),
      }),
    )
  }
  definitions.push(...ownerCommands<ChannelCommandContext>(say, options.inspect, options.reasoning))
  const extra = options.conversationCommands
  if (extra !== undefined) {
    const fail = async (c: ChannelCommandContext, text: string, error: unknown): Promise<never> => {
      await send(c.ctx, { text, format: 'plain' }, { failed: true, error })
      throw error
    }
    const { conversation, ...rest } = extra
    definitions.push(
      ...conversationCommands<ChannelCommandContext>(say, fail, {
        ...rest,
        ...(conversation === undefined ? {} : { conversation: { ...conversation, busy: (event) => turnRunning(options, event) } }),
        secrets: options.secrets ?? [],
      }),
    )
  }
  if (options.sessionShare !== undefined) {
    const failShare = async (c: ChannelCommandContext, text: string, error: unknown): Promise<never> => {
      await send(c.ctx, { text, format: 'plain' }, { failed: true, error })
      throw error
    }
    definitions.push(sessionShareCommand<ChannelCommandContext>(say, failShare, options.sessionShare))
  }
  return createCommandRegistry<ChannelCommandContext>(definitions, CHANNEL_ROUTING)
}

/** Channel text is matched without regard to case, and a Telegram `/cmd@bot` suffix and a newline after the name are accepted. */
const CHANNEL_ROUTING = { caseInsensitive: true, stripBotSuffix: true, anyWhitespace: true } as const

/**
 * The handler every runner uses: one agent turn per message with text, on the agent of the
 * message's session. In a broadcast group's member channel the turn carries the group's thread,
 * runs after the group's earlier turns, and its answer also reaches every other member; the
 * exchange joins the thread only once the origin was answered. The agent is never closed or
 * disposed here: it is the session's, owned by the chat session pool.
 */
export function createReplyHandler(options: ReplyHandlerOptions): GatewayHandler {
  const broadcast = options.broadcast === undefined ? undefined : createMaskedBroadcast({ secrets: options.secrets ?? [], ...options.broadcast })
  const registry = channelCommands(options, broadcast)
  return async (event, ctx) => {
    const text = event.text.trim()
    if (text === '') return
    const routed = await registry.dispatch(text, { event, ctx })
    if (routed.kind === 'command') return
    await answerTurn(options, broadcast, event, ctx)
  }
}
