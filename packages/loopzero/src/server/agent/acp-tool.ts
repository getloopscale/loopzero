/**
 * M17 (loopzero-ai-first) — createACPTool: wrap a coding agent (Claude Code, Amp, Codex) as a tool.
 *
 * Spawns the agent as a subprocess (Node `child_process` — an adapter concern per G8), drives it
 * with the transport-agnostic {@link AcpClient} over newline-delimited JSON-RPC, and returns a
 * `CustomTool`. Each call runs the ACP handshake: `initialize`, then `session/new`, then
 * `session/prompt` naming the session it got back. The agent streams its reply as `session/update`
 * notifications, so the call returns the text of the `agent_message_chunk` updates for its session.
 * `onPermissionRequest` is REQUIRED — security by default (no default-allow for file/shell
 * operations); its decision is answered as an ACP permission outcome. The transport is injectable
 * for tests.
 *
 * Each call owns its transport: it is closed when the call ends, on a reply, a refusal or an
 * error, and the call waits for the process to exit, so no agent process outlives the call that
 * spawned it. Closing asks with SIGTERM and, past a grace period, ends the process with SIGKILL. On
 * Linux and macOS the agent runs in its own process group and closing signals the whole group, so
 * an agent started through a launcher (`npx`, a shell script) ends with the launcher. A
 * process that cannot start or exits mid-turn rejects the call with {@link AcpTransportClosedError};
 * a stdout line that is not a JSON-RPC message rejects it with the client's `AcpProtocolError`,
 * naming the line; a request the agent does not answer within `timeoutMs` rejects it with
 * {@link AcpRequestTimeoutError}. A turn the agent ends with a `stopReason` other than `end_turn`
 * (`max_tokens`, `max_turn_requests`, `refusal`, `cancelled`, or one this client does not know)
 * rejects it with {@link AcpTurnStoppedError}, keeping the partial reply; a `session/prompt` result
 * with no string `stopReason` rejects it as a refusal of `session/prompt`. A cancelled run (the `signal` the SDK
 * passes as the handler's context) rejects the call with the signal's abort reason and closes the
 * agent the same way; a run already cancelled starts no agent.
 *
 * With `persistSession: true` the tool keeps one agent process and one ACP session across calls,
 * so the agent remembers earlier turns: the first call runs the handshake and every call after it
 * sends only `session/prompt`. Calls are queued, never interleaved on the session. A turn that
 * stops early keeps the session; any other failure, a cancelled run included, closes the agent and
 * the next call starts a new one. `close()` ends the kept agent.
 */
import { resolve } from 'node:path'

import { AcpClient, AcpConnectionClosedError, AcpProtocolError } from 'loopzero-agents'
import type { CustomTool, ToolContext } from 'loopzero-sdk'

import {
  AcpTransportClosedError,
  type AcpToolTransport,
  NodeAcpTransport,
} from './node-acp-transport.js'

// The process transport lives in its own module; its public names stay reachable from here.
export { AcpTransportClosedError, NodeAcpTransport }
export type { AcpToolTransport }

/** The agent did not answer one request of the turn within the configured timeout. */
export class AcpRequestTimeoutError extends Error {
  override readonly name = 'AcpRequestTimeoutError'

  constructor(
    /** The agent executable, as configured. */
    readonly command: string,
    /** The ACP method left unanswered, e.g. `session/prompt`. */
    readonly method: string,
    /** The timeout that elapsed, in milliseconds. */
    readonly timeoutMs: number,
  ) {
    super(
      `[loopzero] createACPTool: the agent "${command}" did not answer ${method} within ${String(timeoutMs)}ms`,
    )
  }
}

/** What each ACP v1 `stopReason` other than `end_turn` says about the turn. */
const STOP_REASON_MEANING: Readonly<Record<string, string>> = {
  max_tokens: 'it reached its token limit',
  max_turn_requests: 'it reached its limit of model requests in one turn',
  refusal: 'it refused to continue',
  cancelled: 'it cancelled the turn',
}

/**
 * The agent ended the turn with a `stopReason` other than `end_turn`: it stopped before finishing,
 * so the text it streamed is not its answer. That text is kept as `partialText`.
 */
export class AcpTurnStoppedError extends Error {
  override readonly name = 'AcpTurnStoppedError'

  constructor(
    /** The agent executable, as configured. */
    readonly command: string,
    /** The `stopReason` of the `session/prompt` result, e.g. `max_tokens`. */
    readonly stopReason: string,
    /** The text the agent streamed for the session before it stopped. */
    readonly partialText: string,
  ) {
    const meaning = STOP_REASON_MEANING[stopReason] ?? 'a stop reason this client does not know'
    super(
      `[loopzero] createACPTool: the agent "${command}" stopped the turn before finishing it, with stopReason "${stopReason}" (${meaning}); the ${String(partialText.length)} characters it streamed are on the error's partialText`,
    )
  }
}

export interface AcpToolConfig {
  /**
   * Executable for the coding agent (e.g. `claude`, `amp`, `codex`): an absolute path, or a bare name
   * found on an absolute `PATH` entry (`env.PATH` when `env` is given). A relative path (`./agent`)
   * or one that is not found closes the transport before anything is spawned.
   */
  command: string
  /** Command-line arguments. */
  args?: string[]
  /** Working directory for the spawned agent. */
  cwd?: string
  /**
   * The spawned agent's whole environment: when given, the agent sees exactly these variables and
   * none of the parent's (so channel tokens stay out of it). Omitted, it inherits `process.env`. Either
   * way the agent's `PATH` keeps only its absolute entries.
   */
  env?: Record<string, string | undefined>
  /**
   * Receives what the agent writes to its stderr. Omitted, the agent's stderr is the parent's.
   */
  onStderr?: (chunk: string) => void
  /** Tool name the model calls. */
  name: string
  /** Tool description surfaced to the model. */
  description: string
  /**
   * REQUIRED — decide file/shell permission requests from the coding agent. Security by default:
   * there is NO default-allow. Return `{ granted: boolean }` (may be async).
   */
  onPermissionRequest: (params: unknown) => { granted: boolean } | Promise<{ granted: boolean }>
  /**
   * Hears each `session/update` of the turn as it arrives, such as a `tool_call` with its `title`,
   * so an app can show what the agent is doing. What it throws ends the call.
   */
  onUpdate?: (update: Readonly<Record<string, unknown>>) => void
  /**
   * How long one request of the turn (`initialize`, `session/new`, `session/prompt`) may wait for
   * the agent's answer, in milliseconds. Defaults to {@link DEFAULT_ACP_TIMEOUT_MS}. A request
   * past it rejects the call with {@link AcpRequestTimeoutError} and the agent process is closed.
   */
  timeoutMs?: number
  /**
   * Keep one agent process and one ACP session for every call of this tool, so the agent remembers
   * earlier turns. Defaults to `false`: each call spawns its agent and closes it. With `true`, call
   * the returned tool's `close()` when done, or the agent keeps running.
   */
  persistSession?: boolean
  /** Injected transport factory (defaults to spawning via {@link NodeAcpTransport}) — for tests. */
  transportFactory?: (config: AcpToolConfig) => AcpToolTransport
}

/** The tool {@link createACPTool} returns: a `CustomTool` that can end the agent it keeps. */
export interface AcpTool extends CustomTool {
  /** End the agent a `persistSession` tool keeps; does nothing for a tool that keeps none. */
  close(): Promise<void>
}

/** Default per-request timeout: ten minutes, room for a long coding turn without hanging forever. */
export const DEFAULT_ACP_TIMEOUT_MS = 600_000

function defaultTransport(config: AcpToolConfig): AcpToolTransport {
  return new NodeAcpTransport(config.command, config.args, config.cwd, config.env, config.onStderr)
}

/** The ACP protocol version this client speaks. */
const ACP_PROTOCOL_VERSION = 1

type AcpPermissionResponse =
  | { outcome: { outcome: 'selected'; optionId: string } }
  | { outcome: { outcome: 'cancelled' } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Translate the callback's decision into an ACP `RequestPermissionResponse`. The option is chosen
 * by `kind`: a grant selects `allow_once` (never `allow_always`, which grants more than was
 * approved); a denial selects `reject_once`, else `reject_always`. No option of the needed kind
 * answers `cancelled`, which an agent treats as a veto.
 */
function toAcpPermissionResponse(
  params: unknown,
  decision: { granted: boolean },
): AcpPermissionResponse {
  const options = isRecord(params) && Array.isArray(params.options) ? params.options : []
  const wanted = decision.granted ? ['allow_once'] : ['reject_once', 'reject_always']
  for (const kind of wanted) {
    const option: unknown = options.find((o) => isRecord(o) && o.kind === kind)
    if (isRecord(option) && typeof option.optionId === 'string') {
      return { outcome: { outcome: 'selected', optionId: option.optionId } }
    }
  }
  return { outcome: { outcome: 'cancelled' } }
}

/** The text of an `agent_message_chunk` update for `sessionId`, or `undefined` for anything else. */
function agentTextChunk(params: unknown, sessionId: string): string | undefined {
  if (!isRecord(params) || params.sessionId !== sessionId) return undefined
  return chunkText(params.update)
}

function chunkText(update: unknown): string | undefined {
  if (!isRecord(update) || update.sessionUpdate !== 'agent_message_chunk') return undefined
  const { content } = update
  if (!isRecord(content) || content.type !== 'text') return undefined
  return typeof content.text === 'string' ? content.text : undefined
}

/** What one turn needs besides the client: who to name in errors, and how long to wait. */
interface Turn {
  client: AcpClient
  command: string
  onUpdate?: AcpToolConfig['onUpdate']
  timeoutMs: number
  /** The run's signal; once it aborts, no further step is sent. */
  signal?: AbortSignal
  /** Rejects the step in flight, so a run that is cancelled ends it. */
  abort?: (reason: unknown) => void
}

/**
 * What a rejection of `AcpClient.request` means for the call. A channel that closed rejects with
 * the error its transport reported, and a protocol break with the client's `AcpProtocolError`,
 * whatever the transport: neither is the agent's answer. Only a JSON-RPC error answer is a refusal,
 * which rejects with an error naming the method and keeping the agent's error as `cause`.
 */
function stepFailure(method: string, cause: unknown): Error {
  if (cause instanceof AcpConnectionClosedError) {
    return cause.cause instanceof Error ? cause.cause : cause
  }
  if (cause instanceof AcpProtocolError) return cause
  const reason = cause instanceof Error ? cause.message : String(cause)
  return new Error(`[loopzero] createACPTool: the agent refused ${method}: ${reason}`, { cause })
}

/**
 * Send one step of the turn. A refusal rejects with an error naming the method (see
 * {@link stepFailure}), so the caller learns which step failed and nothing later is sent. A closed
 * transport, a protocol break, an elapsed timeout or a cancelled run rejects with its own error.
 */
async function step(turn: Turn, method: string, params: unknown): Promise<unknown> {
  turn.signal?.throwIfAborted()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<unknown>((resolve, reject) => {
      turn.abort = reject
      timer = setTimeout(() => {
        reject(new AcpRequestTimeoutError(turn.command, method, turn.timeoutMs))
      }, turn.timeoutMs)
      turn.client
        .request(method, params)
        .then(resolve)
        .catch((cause: unknown) => {
          reject(stepFailure(method, cause))
        })
    })
  } finally {
    clearTimeout(timer)
    turn.abort = undefined
  }
}

/** The `sessionId` a `session/new` result carries; a result without one is a refusal. */
function sessionIdOf(created: unknown): string {
  if (isRecord(created) && typeof created.sessionId === 'string') return created.sessionId
  throw new Error(
    `[loopzero] createACPTool: the agent refused session/new: returned no sessionId (got ${JSON.stringify(created)})`,
  )
}

/** The `stopReason` a `session/prompt` result carries; a result without one is a refusal. */
function stopReasonOf(result: unknown): string {
  if (isRecord(result) && typeof result.stopReason === 'string') return result.stopReason
  throw new Error(
    `[loopzero] createACPTool: the agent refused session/prompt: returned no stopReason (got ${JSON.stringify(result)})`,
  )
}

/** An opened ACP session, and the `session/update` notifications buffered for its current turn. */
interface AcpSession {
  readonly sessionId: string
  readonly updates: unknown[]
}

/** Run the handshake: `initialize`, then `session/new`; updates are buffered from here on. */
async function openSession(turn: Turn, cwd: string): Promise<AcpSession> {
  const updates: unknown[] = []
  turn.client.onNotification('session/update', (params) => {
    updates.push(params)
    if (isRecord(params) && isRecord(params.update)) turn.onUpdate?.(params.update)
  })
  await step(turn, 'initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {},
  })
  const sessionId = sessionIdOf(await step(turn, 'session/new', { cwd, mcpServers: [] }))
  return { sessionId, updates }
}

/**
 * Prompt an opened session and return the reply text streamed for it. Updates are buffered as they
 * arrive (before `session/prompt` resolves) and filtered by the session after. Only a turn that
 * ends with `end_turn` returns its text; any other `stopReason` rejects with
 * {@link AcpTurnStoppedError}, which keeps the text.
 */
async function promptSession(turn: Turn, session: AcpSession, message: string): Promise<string> {
  session.updates.length = 0
  const result = await step(turn, 'session/prompt', {
    sessionId: session.sessionId,
    prompt: [{ type: 'text', text: message }],
  })
  const stopReason = stopReasonOf(result)
  const texts = session.updates.map((params) => agentTextChunk(params, session.sessionId))
  const reply = texts.filter((text): text is string => text !== undefined).join('')
  if (stopReason !== 'end_turn') throw new AcpTurnStoppedError(turn.command, stopReason, reply)
  return reply
}

/** Run one ACP turn on a fresh session: handshake, then prompt. */
async function runTurn(turn: Turn, cwd: string, message: string): Promise<string> {
  return promptSession(turn, await openSession(turn, cwd), message)
}

function resolveTimeoutMs(config: AcpToolConfig): number {
  const timeoutMs = config.timeoutMs ?? DEFAULT_ACP_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError(
      `[loopzero] createACPTool: timeoutMs must be a positive finite number of milliseconds (got ${String(timeoutMs)})`,
    )
  }
  return timeoutMs
}

/** Forward the run's abort to the step in flight; returns the unlink. */
function linkAbort(turn: Turn, signal: AbortSignal | undefined): () => void {
  const onAbort = () => turn.abort?.(signal?.reason)
  signal?.addEventListener('abort', onAbort, { once: true })
  return () => signal?.removeEventListener('abort', onAbort)
}

/** A transport, its client and the permission bridge, ready for a turn of `config`'s agent. */
function connect(
  config: AcpToolConfig,
  makeTransport: NonNullable<AcpToolConfig['transportFactory']>,
  timeoutMs: number,
): { transport: AcpToolTransport; turn: Turn } {
  const transport = makeTransport(config)
  const turn: Turn = {
    client: new AcpClient(transport),
    command: config.command,
    onUpdate: config.onUpdate,
    timeoutMs,
  }
  turn.client.onRequest('session/request_permission', async (params) =>
    toAcpPermissionResponse(params, await config.onPermissionRequest(params)),
  )
  return { transport, turn }
}

/** The message a call carries; anything else prompts with an empty message. */
function messageOf(input: Record<string, unknown>): string {
  return typeof input.message === 'string' ? input.message : ''
}

/**
 * The agent and session a `persistSession` tool keeps between calls. Calls run one at a time on a
 * queue. A failure other than an early stop closes the agent, and the next call opens a new one.
 */
class KeptAcpSession {
  private kept: { transport: AcpToolTransport; turn: Turn; session: AcpSession } | undefined
  private queue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly config: AcpToolConfig,
    private readonly makeTransport: NonNullable<AcpToolConfig['transportFactory']>,
    private readonly timeoutMs: number,
  ) {}

  call(input: Record<string, unknown>, ctx?: ToolContext): Promise<string> {
    const run = this.queue.then(() => this.callNow(messageOf(input), ctx?.signal))
    // The queue only orders calls; each caller still sees its own rejection.
    this.queue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  async close(): Promise<void> {
    const kept = this.kept
    this.kept = undefined
    await kept?.transport.close?.()
  }

  private async callNow(message: string, signal: AbortSignal | undefined): Promise<string> {
    signal?.throwIfAborted()
    const kept = this.kept ?? (await this.open(signal))
    kept.turn.signal = signal
    const unlink = linkAbort(kept.turn, signal)
    try {
      return await promptSession(kept.turn, kept.session, message)
    } catch (err) {
      if (!(err instanceof AcpTurnStoppedError)) await this.close()
      throw err
    } finally {
      unlink()
    }
  }

  private async open(signal: AbortSignal | undefined) {
    const { transport, turn } = connect(this.config, this.makeTransport, this.timeoutMs)
    turn.signal = signal
    const unlink = linkAbort(turn, signal)
    try {
      const session = await openSession(turn, resolve(this.config.cwd ?? process.cwd()))
      const kept = { transport, turn, session }
      this.kept = kept
      // An agent that exits between calls is forgotten, so the next call starts a new one.
      transport.onClose?.(() => {
        if (this.kept === kept) this.kept = undefined
      })
      return kept
    } catch (err) {
      await transport.close?.()
      throw err
    } finally {
      unlink()
    }
  }
}

/** One tool call: open the transport, run the turn, and always close the agent. */
async function callAcpAgent(
  config: AcpToolConfig,
  makeTransport: NonNullable<AcpToolConfig['transportFactory']>,
  timeoutMs: number,
  input: Record<string, unknown>,
  ctx?: ToolContext,
): Promise<string> {
  const message = messageOf(input)
  const signal = ctx?.signal
  // A run cancelled before the call starts gets no agent at all.
  signal?.throwIfAborted()
  const { transport, turn } = connect(config, makeTransport, timeoutMs)
  turn.signal = signal
  let unlink: (() => void) | undefined
  try {
    // A cancelled run rejects the step in flight with the abort reason; the finally below then
    // closes the agent, so a cancellation does not wait for the request timeout.
    unlink = linkAbort(turn, signal)
    return await runTurn(turn, resolve(config.cwd ?? process.cwd()), message)
  } finally {
    unlink?.()
    // The agent is a long-lived stdio server: left open, every call would leave one running.
    // Awaited, so the call does not return while its agent is still running.
    await transport.close?.()
  }
}

/** Wrap a coding agent as a `CustomTool`. Fails fast if `onPermissionRequest` is missing. */
export function createACPTool(config: AcpToolConfig): AcpTool {
  if (typeof config.onPermissionRequest !== 'function') {
    throw new Error(
      '[loopzero] createACPTool requires onPermissionRequest (security by default — no default-allow)',
    )
  }
  const timeoutMs = resolveTimeoutMs(config)
  const makeTransport = config.transportFactory ?? defaultTransport
  const kept =
    config.persistSession === true
      ? new KeptAcpSession(config, makeTransport, timeoutMs)
      : undefined
  return {
    name: config.name,
    description: config.description,
    inputSchema: {
      type: 'object',
      properties: {
        message: { type: 'string', description: 'The task/prompt for the coding agent.' },
      },
      required: ['message'],
    },
    handler: (input: Record<string, unknown>, ctx?: ToolContext): Promise<string> =>
      kept === undefined
        ? callAcpAgent(config, makeTransport, timeoutMs, input, ctx)
        : kept.call(input, ctx),
    close: async () => {
      await kept?.close()
    },
  }
}

// M56: the `encodeAcpMessage` re-export had no consumer — callers building custom transports
// import it from `loopzero-agents` directly, which is where it is defined.
