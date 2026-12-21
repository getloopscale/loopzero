/**
 * A2A tasks and push notification configurations kept on disk, so a task survives a restart.
 *
 * Scoped exactly as the SDK's in-memory stores scope them, by tenant and by owner (the caller's
 * user name, `resolveUserScope`): one directory per scope, one file per task. Records are written
 * with the SDK's ProtoJSON codecs, so a file part's bytes survive the round trip. Listing reads the
 * scope's files into the SDK's own `InMemoryTaskStore` and asks it, so filtering, ordering and page
 * tokens behave exactly as the SDK defines them.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import {
  Task,
  TaskPushNotificationConfig,
  type ListTasksRequest,
  type ListTasksResponse,
} from '@a2a-js/sdk'
import {
  InMemoryPushNotificationStore,
  InMemoryTaskStore,
  resolveUserScope,
  type PushNotificationStore,
  type ServerCallContext,
  type StoredPushNotificationConfig,
  type TaskStore,
} from '@a2a-js/sdk/server'
import { atomicWriteJson } from 'loopzero-sdk/persistence'

const FILE_MODE = 0o600
const DIR_MODE = 0o700
const SAFE_ID = /^[A-Za-z0-9._-]{1,200}$/

function scopeDir(root: string, context: ServerCallContext): string {
  const tenant = context.tenant ?? ''
  const owner = resolveUserScope(context)
  // Hashed: a user name or tenant is caller-influenced text, never a path segment.
  const scope = createHash('sha256').update(`${tenant}\u0000${owner}`).digest('hex').slice(0, 32)
  return join(root, scope)
}

/** A task id becomes a file name only when it is plainly one; anything else is hashed. */
function fileName(id: string): string {
  const safe = SAFE_ID.test(id) && id !== '.' && id !== '..'
  return `${safe ? id : createHash('sha256').update(id).digest('hex')}.json`
}

async function readJson(path: string): Promise<unknown> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a store file under the app's own directory
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`A2A store: cannot read ${path}`, { cause: error })
  }
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- a scope directory under the app's own directory
    return (await readdir(dir)).filter((n) => n.endsWith('.json')).map((n) => join(dir, n))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** A `TaskStore` with one file per task under `dir`. */
export function createFileA2ATaskStore(dir: string): TaskStore {
  return {
    async save(task: Task, context: ServerCallContext): Promise<void> {
      const scope = scopeDir(dir, context)
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the scope name is a safe id or its hash
      await mkdir(scope, { recursive: true, mode: DIR_MODE })
      await atomicWriteJson(join(scope, fileName(task.id)), Task.toJSON(task), { mode: FILE_MODE })
    },
    async load(taskId: string, context: ServerCallContext): Promise<Task | undefined> {
      const raw = await readJson(join(scopeDir(dir, context), fileName(taskId)))
      if (raw === undefined) return undefined
      const task = Task.fromJSON(raw)
      return task.id === taskId ? task : undefined
    },
    async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
      const index = new InMemoryTaskStore()
      for (const path of await listFiles(scopeDir(dir, context))) {
        const raw = await readJson(path)
        if (raw !== undefined) await index.save(Task.fromJSON(raw), context)
      }
      return index.list(params, context)
    },
  }
}

interface PushFile {
  readonly taskId: string
  readonly entries: readonly { readonly config: unknown; readonly wireVersion: string }[]
}

/** A `PushNotificationStore` with one file per task under `dir`. */
export function createFilePushNotificationStore(dir: string): PushNotificationStore {
  const pathOf = (taskId: string, context: ServerCallContext): string =>
    join(scopeDir(dir, context), fileName(taskId))

  async function read(
    taskId: string,
    context: ServerCallContext,
  ): Promise<InMemoryPushNotificationStore> {
    const store = new InMemoryPushNotificationStore()
    const file = (await readJson(pathOf(taskId, context))) as PushFile | undefined
    const entries = file?.taskId === taskId ? file.entries : []
    for (const entry of entries) {
      // The context's fields are getters on its class, so a spread would drop them: derive it,
      // overriding only the wire version the entry was registered over.
      const registeredOver = Object.create(context, {
        requestedVersion: { value: entry.wireVersion },
      }) as ServerCallContext
      await store.save(taskId, registeredOver, TaskPushNotificationConfig.fromJSON(entry.config))
    }
    return store
  }

  async function write(
    taskId: string,
    context: ServerCallContext,
    store: InMemoryPushNotificationStore,
  ): Promise<void> {
    const entries = await store.loadWithMetadata(taskId, context)
    const path = pathOf(taskId, context)
    if (entries.length === 0) {
      await rm(path, { force: true })
      return
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the scope name is a safe id or its hash
    await mkdir(scopeDir(dir, context), { recursive: true, mode: DIR_MODE })
    const file: PushFile = {
      taskId,
      entries: entries.map((e) => ({
        config: TaskPushNotificationConfig.toJSON(e.config),
        wireVersion: e.wireVersion,
      })),
    }
    await atomicWriteJson(path, file, { mode: FILE_MODE })
  }

  return {
    async save(taskId, context, config): Promise<void> {
      const store = await read(taskId, context)
      await store.save(taskId, context, config)
      await write(taskId, context, store)
    },
    async load(taskId, context): Promise<TaskPushNotificationConfig[]> {
      return (await read(taskId, context)).load(taskId, context)
    },
    async loadWithMetadata(taskId, context): Promise<StoredPushNotificationConfig[]> {
      return (await read(taskId, context)).loadWithMetadata(taskId, context)
    },
    async delete(taskId, context, configId): Promise<void> {
      const store = await read(taskId, context)
      await store.delete(taskId, context, configId)
      await write(taskId, context, store)
    },
  }
}
