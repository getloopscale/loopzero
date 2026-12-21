/**
 * An A2A `AgentExecutor` over an agent turn that answers as a UI message stream, the wire every
 * LoopZero agent route speaks.
 *
 * The turn's text becomes one artifact, streamed as appended chunks. A turn that pauses for a
 * decision (a gated tool, or a tool that suspended its own call) ends the task `input-required`,
 * and the status message carries the pending calls in a data part. The client answers with a
 * message on the same task holding a data part `{ toolDecisions: [...] }`, one decision per pending
 * call, in the shape the approval route takes, and the turn resumes.
 */
import { Role, TaskState, type Message, type Part, type Task, type TaskStatus } from '@a2a-js/sdk'
import { RequestMalformedError } from '@a2a-js/sdk/errors'
import {
  AgentEvent,
  type AgentExecutor,
  type ExecutionEventBus,
  type RequestContext,
  type ServerCallContext,
} from '@a2a-js/sdk/server'
import { parseWireStream, type WireChunk } from 'loopzero-presenter/wire'

/** The data part key a paused task lists its pending calls under. */
export const A2A_PENDING_APPROVALS_KEY = 'pendingApprovals'
/** The data part key a client answers a paused task with. */
export const A2A_TOOL_DECISIONS_KEY = 'toolDecisions'

/** One call a paused turn waits on. */
export interface A2APendingApproval {
  readonly approvalId: string
  readonly toolCallId: string
  readonly toolName?: string
  readonly input?: unknown
  readonly question?: string
  /** What a tool that paused its own call asked for; answer it with `payload`. */
  readonly suspendedPayload?: unknown
}

/** A client's answer to one pending call. The approval route's body, plus which call it answers. */
export interface A2AToolDecision {
  readonly approvalId: string
  readonly approved: boolean
  readonly reason?: string
  readonly payload?: unknown
}

interface TurnInput {
  readonly taskId: string
  readonly contextId: string
  readonly context: ServerCallContext
  readonly signal: AbortSignal
}

/** Where turns come from. The executor owns the protocol; this owns the agent. */
export interface A2ATurnSource {
  /** Run a turn on `text`. Resolves to the agent route's response. */
  start(input: TurnInput & { readonly text: string }): Promise<Response>
  /**
   * Settle every pending call of a paused turn. Resolves to the stream of the turn that continues,
   * or `undefined` when the paused turn goes on over the stream it was already answering on.
   */
  answer(
    input: TurnInput & { readonly decisions: readonly A2AToolDecision[] },
  ): Promise<Response | undefined>
  /**
   * True when a paused turn waits in this process, its stream open, for the decision; false when
   * the turn ends and records what it waits on, to be resumed by a new turn.
   */
  pausesInProcess(): boolean
}

const now = (): string => new Date().toISOString()

function textPart(value: string): Part {
  return {
    content: { $case: 'text', value },
    metadata: undefined,
    filename: '',
    mediaType: 'text/plain',
  }
}

function dataPart(value: unknown): Part {
  return {
    content: { $case: 'data', value },
    metadata: undefined,
    filename: '',
    mediaType: 'application/json',
  }
}

function agentMessage(taskId: string, contextId: string, parts: Part[]): Message {
  return {
    messageId: crypto.randomUUID(),
    contextId,
    taskId,
    role: Role.ROLE_AGENT,
    parts,
    metadata: {},
    extensions: [],
    referenceTaskIds: [],
  }
}

function textOf(message: Message): string {
  return message.parts
    .map((p) => (p.content?.$case === 'text' ? p.content.value : ''))
    .filter((t) => t.length > 0)
    .join('\n')
}

function dataOf(message: Message | undefined, key: string): unknown {
  for (const part of message?.parts ?? []) {
    if (part.content?.$case !== 'data') continue
    const value = part.content.value as Record<string, unknown> | null
    if (typeof value === 'object' && value !== null && key in value) return value[key]
  }
  return undefined
}

function readDecision(raw: unknown, index: number): A2AToolDecision {
  const d = raw as Record<string, unknown> | null
  if (typeof d !== 'object' || d === null) {
    throw new RequestMalformedError(`toolDecisions[${String(index)}] must be an object`)
  }
  if (typeof d.approvalId !== 'string' || typeof d.approved !== 'boolean') {
    throw new RequestMalformedError(
      `toolDecisions[${String(index)}] needs a string approvalId and a boolean approved`,
    )
  }
  if (d.reason !== undefined && typeof d.reason !== 'string') {
    throw new RequestMalformedError(`toolDecisions[${String(index)}].reason must be a string`)
  }
  return {
    approvalId: d.approvalId,
    approved: d.approved,
    ...(d.reason === undefined ? {} : { reason: d.reason }),
    ...(d.payload === undefined ? {} : { payload: d.payload }),
  }
}

/** The decisions in `message`, checked against the calls the task waits on: one for each. */
function decisionsFor(message: Message, pending: readonly A2APendingApproval[]): A2AToolDecision[] {
  const raw = dataOf(message, A2A_TOOL_DECISIONS_KEY)
  const waiting = pending.map((p) => p.approvalId).join(', ')
  if (!Array.isArray(raw)) {
    throw new RequestMalformedError(
      `This task is waiting on a decision. Answer with a data part { "${A2A_TOOL_DECISIONS_KEY}": ` +
        `[{ "approvalId", "approved", "reason"?, "payload"? }] } covering: ${waiting}`,
    )
  }
  const decisions = raw.map(readDecision)
  const ids = new Set(decisions.map((d) => d.approvalId))
  const known = new Set(pending.map((p) => p.approvalId))
  const unknown = decisions.find((d) => !known.has(d.approvalId))
  if (unknown !== undefined) {
    throw new RequestMalformedError(`approvalId ${unknown.approvalId} is not pending on this task`)
  }
  if (ids.size !== decisions.length) throw new RequestMalformedError('one decision per approvalId')
  const missing = pending.find((p) => !ids.has(p.approvalId))
  if (missing !== undefined) {
    throw new RequestMalformedError(`no decision for pending approvalId ${missing.approvalId}`)
  }
  return decisions
}

function pendingOf(task: Task | undefined): readonly A2APendingApproval[] {
  if (task?.status?.state !== TaskState.TASK_STATE_INPUT_REQUIRED) return []
  const raw = dataOf(task.status.message, A2A_PENDING_APPROVALS_KEY)
  return Array.isArray(raw) ? (raw as A2APendingApproval[]) : []
}

/** What one stream read left behind. */
interface TurnState {
  readonly pending: A2APendingApproval[]
  text: string
  failure: string | undefined
}

/** Publishes one turn's chunks to the bus as A2A events. */
class TurnPublisher {
  private readonly artifactId = crypto.randomUUID()
  private sentText = false
  private readonly tools = new Map<string, { name: string; input: unknown }>()
  private readonly details = new Map<string, Record<string, unknown>>()
  private errorCode: string | undefined

  constructor(
    private readonly events: ExecutionEventBus,
    private readonly taskId: string,
    readonly contextId: string,
    readonly state: TurnState,
    private readonly signal: AbortSignal,
  ) {}

  /** Nothing is published once the task was canceled: the cancel owns its final state. */
  private readonly bus = {
    publish: (event: Parameters<ExecutionEventBus['publish']>[0]): void => {
      if (!this.signal.aborted) this.events.publish(event)
    },
  }

  status(state: TaskState, message?: Message): void {
    const status: TaskStatus = { state, timestamp: now(), message }
    this.bus.publish(
      AgentEvent.statusUpdate({
        taskId: this.taskId,
        contextId: this.contextId,
        status,
        metadata: {},
      }),
    )
  }

  chunk(chunk: WireChunk): void {
    switch (chunk.type) {
      case 'text-delta':
        this.text(chunk.delta)
        return
      case 'tool-input-available':
        this.tools.set(chunk.toolCallId, { name: chunk.toolName, input: chunk.input })
        return
      case 'tool-approval-request':
        this.approval(chunk.approvalId, chunk.toolCallId)
        return
      case 'error':
        this.state.failure = [this.errorCode, chunk.errorText ?? 'the agent turn failed']
          .filter((s) => s !== undefined)
          .join(': ')
        return
      default:
        this.data(chunk)
    }
  }

  private text(delta: string): void {
    if (delta.length === 0) return
    this.state.text += delta
    this.bus.publish(
      AgentEvent.artifactUpdate({
        taskId: this.taskId,
        contextId: this.contextId,
        artifact: {
          artifactId: this.artifactId,
          name: 'response',
          description: '',
          parts: [textPart(delta)],
          metadata: undefined,
          extensions: [],
        },
        append: this.sentText,
        lastChunk: false,
        metadata: undefined,
      }),
    )
    this.sentText = true
  }

  private data(chunk: WireChunk): void {
    const part = chunk as { type: string; data?: unknown }
    const data = part.data as Record<string, unknown> | undefined
    if (part.type === 'data-approval' && typeof data?.approvalId === 'string') {
      this.details.set(data.approvalId, data)
    } else if (part.type === 'data-error-code' && typeof data?.code === 'string') {
      this.errorCode = data.code
    }
  }

  private approval(approvalId: string, toolCallId: string): void {
    const tool = this.tools.get(toolCallId)
    const detail = this.details.get(approvalId)
    this.state.pending.push({
      approvalId,
      toolCallId,
      ...(tool === undefined ? {} : { toolName: tool.name, input: tool.input }),
      ...(typeof detail?.question === 'string' ? { question: detail.question } : {}),
      ...(detail?.suspendedPayload === undefined
        ? {}
        : { suspendedPayload: detail.suspendedPayload }),
    })
  }

  /** Close the artifact, then end the task in the state the turn reached. */
  finish(): void {
    if (this.sentText) {
      this.bus.publish(
        AgentEvent.artifactUpdate({
          taskId: this.taskId,
          contextId: this.contextId,
          artifact: {
            artifactId: this.artifactId,
            name: 'response',
            description: '',
            parts: [textPart('')],
            metadata: undefined,
            extensions: [],
          },
          append: true,
          lastChunk: true,
          metadata: undefined,
        }),
      )
    }
    const message = (parts: Part[]): Message => agentMessage(this.taskId, this.contextId, parts)
    if (this.state.failure !== undefined) {
      this.status(TaskState.TASK_STATE_FAILED, message([textPart(this.state.failure)]))
    } else if (this.state.pending.length > 0) {
      const questions = this.state.pending
        .map((p) => p.question ?? `Approve ${p.toolName ?? 'the tool call'}?`)
        .join('\n')
      this.status(
        TaskState.TASK_STATE_INPUT_REQUIRED,
        message([
          textPart(questions),
          dataPart({ [A2A_PENDING_APPROVALS_KEY]: this.state.pending }),
        ]),
      )
    } else {
      this.status(
        TaskState.TASK_STATE_COMPLETED,
        this.state.text.length > 0 ? message([textPart(this.state.text)]) : undefined,
      )
    }
  }
}

/** A turn still answering on its stream, kept while it waits on a decision. */
interface HeldTurn {
  readonly reader: ReadableStreamDefaultReader<WireChunk>
  readonly abort: AbortController
  readonly contextId: string
}

/**
 * Read `reader` until the turn ends, or, for a turn that waits in this process, until it asks for a
 * decision: its stream stays open and the answer arrives in a later request. Returns true when it
 * stopped at a request. A turn with several gated calls stops at each in turn.
 */
async function readTurn(
  reader: ReadableStreamDefaultReader<WireChunk>,
  publisher: TurnPublisher,
  stopAtApproval: boolean,
): Promise<boolean> {
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return false
    publisher.chunk(value)
    if (stopAtApproval && value.type === 'tool-approval-request') return true
  }
}

/** Read the refusal a non-stream answer carries, for the failed status. */
async function refusalOf(response: Response): Promise<string> {
  const body = await response.text()
  try {
    const parsed = JSON.parse(body) as { error?: { code?: unknown; message?: unknown } }
    const code = typeof parsed.error?.code === 'string' ? `${parsed.error.code}: ` : ''
    const message = typeof parsed.error?.message === 'string' ? parsed.error.message : body
    return `${code}${message}`
  } catch {
    return `the agent answered ${String(response.status)}: ${body.slice(0, 500)}`
  }
}

/** An `AgentExecutor` running each task's turns through `source`. */
export function createTurnStreamExecutor(source: A2ATurnSource): AgentExecutor {
  const held = new Map<string, HeldTurn>()
  const running = new Map<string, { abort: AbortController; contextId: string }>()

  async function drive(
    publisher: TurnPublisher,
    taskId: string,
    reader: ReadableStreamDefaultReader<WireChunk>,
    abort: AbortController,
  ): Promise<void> {
    const paused = await readTurn(reader, publisher, source.pausesInProcess())
    if (paused && publisher.state.failure === undefined)
      held.set(taskId, { reader, abort, contextId: publisher.contextId })
    publisher.finish()
  }

  async function streamOf(
    response: Response,
    publisher: TurnPublisher,
  ): Promise<ReadableStreamDefaultReader<WireChunk> | undefined> {
    if (!response.ok || response.body === null) {
      publisher.state.failure = await refusalOf(response)
      return undefined
    }
    return parseWireStream(response.body).getReader()
  }

  return {
    async execute(requestContext: RequestContext, bus: ExecutionEventBus): Promise<void> {
      const { taskId, contextId, context } = requestContext
      const message = requestContext.userMessage
      const existing = requestContext.task
      const pending = pendingOf(existing)
      // A follow-up to a paused task must answer it. One that does not leaves the task waiting, and
      // is told what it must send: failing the task would lose the paused turn.
      let decisions: A2AToolDecision[] | undefined
      try {
        decisions = pending.length > 0 ? decisionsFor(message, pending) : undefined
      } catch (error) {
        if (!(error instanceof RequestMalformedError) || existing === undefined) throw error
        bus.publish(AgentEvent.task(existing))
        const status: TaskStatus = {
          state: TaskState.TASK_STATE_INPUT_REQUIRED,
          timestamp: now(),
          message: agentMessage(taskId, contextId, [
            textPart(error.message),
            dataPart({ [A2A_PENDING_APPROVALS_KEY]: pending }),
          ]),
        }
        bus.publish(AgentEvent.statusUpdate({ taskId, contextId, status, metadata: {} }))
        return
      }

      const snapshot: Task = existing ?? {
        id: taskId,
        contextId,
        status: { state: TaskState.TASK_STATE_SUBMITTED, timestamp: now(), message: undefined },
        artifacts: [],
        history: [message],
        metadata: message.metadata,
      }
      bus.publish(AgentEvent.task(snapshot))
      const prior = held.get(taskId)
      held.delete(taskId)
      const abort = prior?.abort ?? new AbortController()
      const run = { abort, contextId }
      running.set(taskId, run)
      const publisher = new TurnPublisher(
        bus,
        taskId,
        contextId,
        { pending: [], text: '', failure: undefined },
        abort.signal,
      )
      publisher.status(TaskState.TASK_STATE_WORKING)

      try {
        const turn = { taskId, contextId, context, signal: abort.signal }
        if (decisions === undefined) {
          const reader = await streamOf(
            await source.start({ ...turn, text: textOf(message) }),
            publisher,
          )
          if (reader !== undefined) await drive(publisher, taskId, reader, abort)
          else publisher.finish()
          return
        }
        const continued = await source.answer({ ...turn, decisions })
        if (continued !== undefined) {
          await prior?.reader.cancel()
          const reader = await streamOf(continued, publisher)
          if (reader !== undefined) await drive(publisher, taskId, reader, abort)
          else publisher.finish()
          return
        }
        if (prior === undefined) {
          publisher.state.failure =
            'The paused turn is no longer held by this server (it restarted), and the agent has no durable approval store to resume it from.'
          publisher.finish()
          return
        }
        await drive(publisher, taskId, prior.reader, abort)
      } finally {
        if (running.get(taskId) === run) running.delete(taskId)
      }
    },

    async cancelTask(taskId: string, bus: ExecutionEventBus): Promise<void> {
      const turn = held.get(taskId)
      held.delete(taskId)
      const run = running.get(taskId)
      ;(run?.abort ?? turn?.abort)?.abort(new Error('the A2A task was canceled'))
      await turn?.reader.cancel()
      bus.publish(
        AgentEvent.statusUpdate({
          taskId,
          contextId: run?.contextId ?? turn?.contextId ?? '',
          status: { state: TaskState.TASK_STATE_CANCELED, timestamp: now(), message: undefined },
          metadata: {},
        }),
      )
    },
  }
}
