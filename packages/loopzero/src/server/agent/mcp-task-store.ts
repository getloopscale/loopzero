/**
 * Where the tasks of the MCP server are kept. A task is a `tools/call` that answered before the tool
 * ended: the client polls it by id, and with a shared store any server instance can answer the poll.
 */

import { processSlot } from '../../core/process-singleton.js'

export type McpTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled'

/** One task as the store keeps it. Times are in milliseconds since the epoch. */
export interface StoredMcpTask {
  readonly taskId: string
  /** Who may read and change the task. Another caller is told it does not exist. */
  readonly owner: string
  readonly createdAt: number
  readonly lastUpdatedAt: number
  /** When the store may forget the task. */
  readonly expiresAt: number
  /** When the instance running the tool last said so. A silent one is taken as stopped. */
  readonly aliveAt: number
  readonly status: McpTaskStatus
  /** The `tools/call` result, once completed. */
  readonly result?: unknown
  /** The JSON-RPC error, once failed. */
  readonly error?: { readonly code: number; readonly message: string }
  /** What the tool is waiting for, by key, while the status is `input_required`. */
  readonly inputRequests?: Readonly<Record<string, unknown>>
  /** What the client answered so far, by the same keys. */
  readonly inputResponses: Readonly<Record<string, unknown>>
}

export type McpTaskChange = Partial<
  Pick<StoredMcpTask, 'lastUpdatedAt' | 'aliveAt' | 'status' | 'result' | 'error' | 'inputRequests'>
>

/** A store every server instance can reach. */
export interface McpTaskStore {
  /** Resolves once a `get` on any instance finds the task. */
  create(task: StoredMcpTask): Promise<void>
  /** The task, or `undefined` for one that is unknown or expired. */
  get(taskId: string): Promise<StoredMcpTask | undefined>
  /**
   * Apply `change` in one step, unless the task already completed, failed or was cancelled. Resolves
   * to the task as it is then, or to `undefined` when nothing was changed.
   */
  update(taskId: string, change: McpTaskChange): Promise<StoredMcpTask | undefined>
  /** Add the client's answers, keeping the first one given to each key. */
  respond(taskId: string, responses: Readonly<Record<string, unknown>>): Promise<void>
}

export function isOpenMcpTask(task: StoredMcpTask): boolean {
  return task.status === 'working' || task.status === 'input_required'
}

/** Tasks in this process's memory: lost on a restart, and unknown to another instance. */
export function createInMemoryMcpTaskStore(): McpTaskStore {
  const tasks = new Map<string, StoredMcpTask>()
  const get = (taskId: string): StoredMcpTask | undefined => {
    const task = tasks.get(taskId)
    if (task === undefined || task.expiresAt > Date.now()) return task
    tasks.delete(taskId)
    return undefined
  }
  return {
    create: (task) => {
      for (const taskId of tasks.keys()) get(taskId)
      tasks.set(task.taskId, task)
      return Promise.resolve()
    },
    get: (taskId) => Promise.resolve(get(taskId)),
    update: (taskId, change) => {
      const task = get(taskId)
      if (task === undefined || !isOpenMcpTask(task)) return Promise.resolve(undefined)
      const changed = { ...task, ...change }
      tasks.set(taskId, changed)
      return Promise.resolve(changed)
    },
    respond: (taskId, responses) => {
      const task = get(taskId)
      if (task !== undefined) {
        tasks.set(taskId, { ...task, inputResponses: { ...responses, ...task.inputResponses } })
      }
      return Promise.resolve()
    },
  }
}

// Per process, not per module instance: `loopzero start` reads it from another bundle chunk.
const serverStore = processSlot<McpTaskStore>('mcp-task-store')

/**
 * Keep the MCP tasks in `store`; `undefined` goes back to this process's memory. Set it at startup:
 * a task already started stays in the store it was created in.
 */
export function setMcpTaskStore(store: McpTaskStore | undefined): void {
  serverStore.set(store ?? createInMemoryMcpTaskStore())
}

export function getMcpTaskStore(): McpTaskStore {
  const store = serverStore.get()
  if (store !== undefined) return store
  const created = createInMemoryMcpTaskStore()
  serverStore.set(created)
  return created
}
