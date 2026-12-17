/**
 * The Tasks extension of MCP (`io.modelcontextprotocol/tasks`) on the server: a `tools/call` that
 * takes long answers with a task, which the client polls, answers and cancels by id.
 *
 * The tool runs in the instance that took the call. What the client sees goes through the
 * {@link McpTaskStore}, so with a shared store any instance answers the polls. An instance that stops
 * takes its tools with it, and their tasks end as failed: nothing runs a tool a second time.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

import { McpMethodError, type McpMethods, type ModernServer } from './mcp-modern-revision.js'
import { getMcpTaskStore, isOpenMcpTask, type StoredMcpTask } from './mcp-task-store.js'

const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks'

const DEFAULT_SYNC_WINDOW_MS = 2_000
const DEFAULT_TTL_MS = 24 * 60 * 60_000
const POLL_INTERVAL_MS = 1_000
/** How often a running tool looks for answers and for a cancellation made on another instance. */
const CHECK_INTERVAL_MS = 1_000
/** How long a running tool goes without telling the store it is alive. */
const ALIVE_INTERVAL_MS = 10_000
/** A task this long without a sign of life has no instance running it any more. */
const LOST_AFTER_MS = 45_000
/** Tools running as tasks in this process. Past it, a call is answered when its tool ends. */
const MAX_RUNNING = 100

/**
 * - `'auto'`: a call answers with a task when the tool is still running after `syncWindowMs`, or asks
 *   the client for something.
 * - `'always'`: every call answers with a task.
 * - `'off'`: a call answers when the tool ends.
 */
export type McpTaskMode = 'auto' | 'always' | 'off'

/** Which tools may answer a client that has the Tasks extension with a task. */
export interface McpTasksOptions {
  /** For the tools `tools` does not name. Default `'auto'`. */
  readonly mode?: McpTaskMode
  /** The mode of a tool, by its name. */
  readonly tools?: Readonly<Record<string, McpTaskMode>>
  /** For `'auto'`: how long a call waits for the tool before it answers with a task. Default 2000. */
  readonly syncWindowMs?: number
  /** How long a task is kept, counted from the call. A tool still running then is aborted. Default 24 hours. */
  readonly ttlMs?: number
}

/** A question for the person behind an MCP client, as a form. */
export interface McpClientQuestion {
  readonly message: string
  /** A JSON Schema object with string, number and boolean properties. */
  readonly requestedSchema: Readonly<Record<string, unknown>>
}

export interface McpClientAnswer {
  readonly action: 'accept' | 'decline' | 'cancel'
  /** The form, when accepted. It comes from the client unchecked: parse it. */
  readonly content?: Readonly<Record<string, unknown>>
}

/** `askMcpClient` was called where no MCP client can answer. */
export class McpClientInputUnavailableError extends Error {
  readonly code = 'MCP_CLIENT_INPUT_UNAVAILABLE'

  constructor() {
    super(
      'askMcpClient: no MCP client can answer here. It works in a tool that runs as an MCP task, called by a client that has the Tasks extension and elicitation.',
    )
    this.name = 'McpClientInputUnavailableError'
  }
}

type Ask = (question: McpClientQuestion) => Promise<McpClientAnswer>

const asking = new AsyncLocalStorage<Ask>()

/** Whether `askMcpClient` can get an answer here. */
export function canAskMcpClient(): boolean {
  return asking.getStore() !== undefined
}

/**
 * Ask the person behind the MCP client that called this tool, and wait for the answer. The tool's
 * task is `input_required` meanwhile. Rejects when the task is cancelled or expires.
 *
 * @throws McpClientInputUnavailableError outside a tool that runs as an MCP task.
 */
export function askMcpClient(question: McpClientQuestion): Promise<McpClientAnswer> {
  const ask = asking.getStore()
  if (ask === undefined) return Promise.reject(new McpClientInputUnavailableError())
  return ask(question)
}

function toAnswer(response: unknown): McpClientAnswer {
  const { action, content } = (response ?? {}) as { action?: unknown; content?: unknown }
  if (action === 'decline') return { action }
  if (action !== 'accept') return { action: 'cancel' }
  return {
    action,
    ...(typeof content === 'object' && content !== null
      ? { content: content as Record<string, unknown> }
      : {}),
  }
}

interface ClientCapabilities {
  readonly tasks: boolean
  readonly elicitation: boolean
}

/** What the client says of itself in the request's `_meta`. */
function clientCapabilities(body: unknown): ClientCapabilities {
  const meta = (body as { params?: { _meta?: Record<string, unknown> } }).params?._meta
  const declared = meta?.['io.modelcontextprotocol/clientCapabilities'] as
    | { extensions?: Record<string, unknown>; elicitation?: unknown }
    | undefined
  return {
    tasks: declared?.extensions?.[TASKS_EXTENSION] !== undefined,
    elicitation: declared?.elicitation !== undefined,
  }
}

interface Question {
  readonly request: unknown
  readonly resolve: (answer: McpClientAnswer) => void
  readonly reject: (reason: unknown) => void
}

/** A tool running in this instance, and its task once it has one. */
class RunningTask {
  static readonly byId = new Map<string, RunningTask>()

  readonly taskId: string = globalThis.crypto.randomUUID()
  private readonly store = getMcpTaskStore()
  private readonly controller = new AbortController()
  private readonly questions = new Map<string, Question>()
  private timer: NodeJS.Timeout | undefined
  private aliveAt = 0
  private announceQuestion: () => void = () => undefined
  /** Settles when the tool asks its first question. */
  readonly asked = new Promise<void>((resolve) => {
    this.announceQuestion = resolve
  })

  get signal(): AbortSignal {
    return this.controller.signal
  }

  readonly ask: Ask = (question) => {
    this.signal.throwIfAborted()
    return new Promise((resolve, reject) => {
      const params = { mode: 'form', ...question }
      const request = { method: 'elicitation/create', params }
      this.questions.set(globalThis.crypto.randomUUID(), { request, resolve, reject })
      this.announceQuestion()
      if (this.timer !== undefined) void this.check(true)
    })
  }

  /** Put the task in the store, and follow the tool until it ends. */
  async start(owner: string, ttlMs: number, ended: Promise<unknown>): Promise<StoredMcpTask> {
    const now = Date.now()
    const task: StoredMcpTask = {
      taskId: this.taskId,
      owner,
      createdAt: now,
      expiresAt: now + ttlMs,
      inputResponses: {},
      ...this.state(now),
    }
    try {
      await this.store.create(task)
    } catch (error) {
      this.abort('The MCP task could not be stored')
      throw error
    }
    this.aliveAt = now
    RunningTask.byId.set(this.taskId, this)
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS)
    this.timer.unref()
    // A question asked while the store was writing.
    if (this.questions.size > Object.keys(task.inputRequests ?? {}).length) void this.check(true)
    void ended.then(
      (result) => this.end({ status: 'completed', result }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        return this.end({ status: 'failed', error: { code: -32603, message } })
      },
    )
    return task
  }

  /** Tell the store how the tool is, and take in what the client did meanwhile. */
  async check(now = false): Promise<void> {
    const due = Date.now() - this.aliveAt >= ALIVE_INTERVAL_MS
    if (!now && !due && this.questions.size === 0) return
    try {
      this.aliveAt = Date.now()
      const task = await this.store.update(this.taskId, this.state(this.aliveAt))
      if (task === undefined) {
        this.abort('The MCP task was cancelled or expired')
      } else if (this.takeAnswers(task.inputResponses)) {
        await this.check(true)
      }
    } catch (error) {
      console.error(`[loopzero] MCP task ${this.taskId}: the task store failed:`, error)
    }
  }

  private state(now: number) {
    const inputRequests = Object.fromEntries(
      [...this.questions].map(([key, { request }]) => [key, request]),
    )
    const status = this.questions.size > 0 ? ('input_required' as const) : ('working' as const)
    return { status, inputRequests, aliveAt: now, lastUpdatedAt: now }
  }

  private takeAnswers(responses: Readonly<Record<string, unknown>>): boolean {
    const answered = [...this.questions].filter(([key]) => Object.hasOwn(responses, key))
    for (const [key, { resolve }] of answered) {
      this.questions.delete(key)
      resolve(toAnswer(responses[key]))
    }
    return answered.length > 0
  }

  private abort(message: string): void {
    this.stop()
    const reason = new DOMException(message, 'AbortError')
    this.controller.abort(reason)
    for (const { reject } of this.questions.values()) reject(reason)
    this.questions.clear()
  }

  private stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    RunningTask.byId.delete(this.taskId)
  }

  private async end(outcome: Pick<StoredMcpTask, 'status' | 'result' | 'error'>): Promise<void> {
    this.stop()
    try {
      await this.store.update(this.taskId, { ...outcome, lastUpdatedAt: Date.now() })
    } catch (error) {
      // With no sign of life, the task is reported as failed later on.
      console.error(`[loopzero] MCP task ${this.taskId}: its outcome was not stored:`, error)
    }
  }
}

/** The task as `tools/call` answers with it: what it waits for and its outcome come with a poll. */
function newTask(task: StoredMcpTask): Record<string, unknown> {
  return {
    taskId: task.taskId,
    status: task.status,
    createdAt: new Date(task.createdAt).toISOString(),
    lastUpdatedAt: new Date(task.lastUpdatedAt).toISOString(),
    ttlMs: task.expiresAt - task.createdAt,
    pollIntervalMs: POLL_INTERVAL_MS,
  }
}

/** The task as a poll answers with it. */
function wireTask(task: StoredMcpTask): Record<string, unknown> {
  return {
    ...newTask(task),
    ...(task.status === 'input_required' ? { inputRequests: task.inputRequests } : {}),
    ...(task.status === 'completed' ? { result: task.result } : {}),
    ...(task.status === 'failed' ? { error: task.error } : {}),
  }
}

/** What `tools/call` answers with: the result of `run`, or a task that will have it. */
async function callAsTask(
  options: McpTasksOptions,
  owner: string,
  call: { readonly toolName: string; readonly client: ClientCapabilities },
  run: (signal?: AbortSignal) => Promise<unknown>,
  requestSignal?: AbortSignal,
): Promise<unknown> {
  const { client, toolName } = call
  const named = options.tools ?? {}
  const mode = Object.hasOwn(named, toolName) ? named[toolName] : (options.mode ?? 'auto')
  if (!client.tasks || mode === 'off' || RunningTask.byId.size >= MAX_RUNNING) {
    // Run inline, the tool lives as long as the request that called it.
    return run(requestSignal)
  }
  const task = new RunningTask()
  const start = () => run(task.signal)
  const ended = client.elicitation ? asking.run(task.ask, start) : start()
  if (mode === 'auto') {
    const result = await firstOf(ended, task.asked, options.syncWindowMs ?? DEFAULT_SYNC_WINDOW_MS)
    if (result !== undefined) return result.value
  }
  const stored = await task.start(owner, options.ttlMs ?? DEFAULT_TTL_MS, ended)
  return { resultType: 'task', ...newTask(stored) }
}

/** The outcome of `ended`, or `undefined` once `asked` settles or `windowMs` passes before it. */
async function firstOf(
  ended: Promise<unknown>,
  asked: Promise<void>,
  windowMs: number,
): Promise<{ value: unknown } | undefined> {
  let timer: NodeJS.Timeout | undefined
  const window = new Promise<undefined>((resolve) => {
    timer = setTimeout(resolve, windowMs, undefined)
  })
  try {
    return await Promise.race([
      ended.then((value) => ({ value })),
      asked.then(() => undefined),
      window,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** `tasks/get`, `tasks/update` and `tasks/cancel`, for the tasks of `owner`. */
function taskMethods(owner: string): McpMethods {
  const store = getMcpTaskStore()
  const find = async (params: unknown): Promise<StoredMcpTask> => {
    const taskId = (params as { taskId?: unknown } | undefined)?.taskId
    const task = typeof taskId === 'string' ? await store.get(taskId) : undefined
    // Another caller's task is answered like one that does not exist.
    if (task?.owner !== owner) throw new McpMethodError(-32602, 'Task not found')
    return task
  }
  return {
    'tasks/get': async (params) => {
      const task = await find(params)
      if (!isOpenMcpTask(task) || Date.now() - task.aliveAt < LOST_AFTER_MS) return wireTask(task)
      const error = { code: -32603, message: 'The server instance that ran this task stopped' }
      const lost = { status: 'failed' as const, error, lastUpdatedAt: Date.now() }
      return wireTask((await store.update(task.taskId, lost)) ?? (await find(params)))
    },
    'tasks/update': async (params) => {
      const task = await find(params)
      const given = (params as { inputResponses?: unknown }).inputResponses ?? {}
      const waiting = task.status === 'input_required' ? (task.inputRequests ?? {}) : {}
      const responses = Object.entries(given).filter(([key]) => Object.hasOwn(waiting, key))
      if (responses.length > 0) {
        await store.respond(task.taskId, Object.fromEntries(responses))
        await RunningTask.byId.get(task.taskId)?.check(true)
      }
      return {}
    },
    'tasks/cancel': async (params) => {
      const { taskId } = await find(params)
      await store.update(taskId, { status: 'cancelled', lastUpdatedAt: Date.now() })
      await RunningTask.byId.get(taskId)?.check(true)
      return {}
    },
  }
}

/** What the agent module declares as `export const mcpTasks`. */
export function readMcpTasks(mod: unknown): McpTasksOptions | undefined {
  const declared = (mod as { mcpTasks?: unknown } | null | undefined)?.mcpTasks
  if (declared === undefined) return undefined
  if (declared === null || typeof declared !== 'object') {
    throw new Error('mcpTasks must be an object, such as `export const mcpTasks = {}`')
  }
  return declared
}

/** `server` with the Tasks extension, when `options.tasks` asks for it. */
export function withTasks(
  server: ModernServer,
  options: { readonly tasks?: McpTasksOptions; readonly subject?: string } | undefined,
  request: { readonly name: string; readonly body: unknown },
): ModernServer {
  const { methods, capabilities } = server
  const tasks = options?.tasks
  if (tasks === undefined) return server
  const client = clientCapabilities(request.body)
  const owner = JSON.stringify([request.name, options?.subject ?? null])
  return {
    ...server,
    capabilities: { ...capabilities, extensions: { [TASKS_EXTENSION]: {} } },
    methods: {
      ...methods,
      ...taskMethods(owner),
      'tools/call': (params, requestSignal) => {
        const toolName = String((params as { name?: unknown }).name)
        return callAsTask(
          tasks,
          owner,
          { toolName, client },
          (signal) => Promise.resolve(methods['tools/call'](params, signal)),
          requestSignal,
        )
      },
    },
  }
}
