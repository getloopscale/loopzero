import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { TaskState, type Task } from '@a2a-js/sdk'
import { defaultServerCallContextBuilder, type ServerCallContext } from '@a2a-js/sdk/server'
import { afterEach, describe, expect, it } from 'vitest'

import {
  createFileA2ATaskStore,
  createFilePushNotificationStore,
} from '../../src/a2a/a2a-file-stores.js'

const dirs: string[] = []
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'a2a-store-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function contextFor(userName?: string, requestedVersion = '1.0'): ServerCallContext {
  return defaultServerCallContextBuilder({
    extensions: undefined,
    user: userName === undefined ? undefined : { isAuthenticated: true, userName },
    headers: {},
    requestedVersion,
  })
}

function task(id: string): Task {
  return {
    id,
    contextId: 'ctx-1',
    status: {
      state: TaskState.TASK_STATE_COMPLETED,
      timestamp: '2026-12-21T00:00:00Z',
      message: undefined,
    },
    artifacts: [
      {
        artifactId: 'a1',
        name: 'file',
        description: '',
        parts: [
          {
            content: { $case: 'raw', value: Buffer.from('tck') },
            metadata: undefined,
            filename: 'out.txt',
            mediaType: 'text/plain',
          },
        ],
        metadata: undefined,
        extensions: [],
      },
    ],
    history: [],
    metadata: {},
  }
}

describe('the file task store', () => {
  it('reads back a task, file bytes included, from a new store over the same directory', async () => {
    const dir = tmp()
    await createFileA2ATaskStore(dir).save(task('t-1'), contextFor('alice'))

    const loaded = await createFileA2ATaskStore(dir).load('t-1', contextFor('alice'))

    const part = loaded?.artifacts[0]?.parts[0]?.content
    expect(part?.$case === 'raw' ? Buffer.from(part.value).toString() : undefined).toBe('tck')
  })

  it('does not show one caller the task of another', async () => {
    const dir = tmp()
    await createFileA2ATaskStore(dir).save(task('t-1'), contextFor('alice'))

    const loaded = await createFileA2ATaskStore(dir).load('t-1', contextFor('bob'))

    expect(loaded).toBeUndefined()
  })

  it('lists only the caller own tasks', async () => {
    const dir = tmp()
    const store = createFileA2ATaskStore(dir)
    await store.save(task('t-1'), contextFor('alice'))
    await store.save(task('t-2'), contextFor('bob'))

    const listed = await store.list(
      { tenant: '', contextId: '', pageSize: 10, pageToken: '', historyLength: 0 } as never,
      contextFor('alice'),
    )

    expect(listed.tasks.map((t) => t.id)).toEqual(['t-1'])
  })

  it('keeps a task whose id is not a plain file name inside its directory', async () => {
    const dir = tmp()
    const store = createFileA2ATaskStore(dir)
    await store.save(task('../../escape'), contextFor('alice'))

    expect((await store.load('../../escape', contextFor('alice')))?.id).toBe('../../escape')
  })
})

describe('the file push notification store', () => {
  it('keeps the wire version a webhook was registered over, across a new store', async () => {
    const dir = tmp()
    const config = {
      tenant: '',
      id: 'p1',
      taskId: 't-1',
      url: 'https://example.com/hook',
      token: '',
      authentication: undefined,
    }
    await createFilePushNotificationStore(dir).save('t-1', contextFor('alice', '0.3'), config)

    const stored = await createFilePushNotificationStore(dir).loadWithMetadata?.(
      't-1',
      contextFor('alice'),
    )

    expect(stored?.map((s) => [s.config.url, s.wireVersion])).toEqual([
      ['https://example.com/hook', '0.3'],
    ])
  })

  it('forgets a deleted configuration', async () => {
    const dir = tmp()
    const store = createFilePushNotificationStore(dir)
    const config = {
      tenant: '',
      id: 'p1',
      taskId: 't-1',
      url: 'https://example.com/hook',
      token: '',
      authentication: undefined,
    }
    await store.save('t-1', contextFor('alice'), config)

    await store.delete('t-1', contextFor('alice'), 'p1')

    expect(await store.load('t-1', contextFor('alice'))).toEqual([])
  })
})
