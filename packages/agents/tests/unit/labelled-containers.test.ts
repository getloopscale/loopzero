import type { DockerRunner, SandboxContainer } from 'loopzero-sdk/sandbox'
import { describe, expect, it } from 'vitest'

import {
  dockerLabelledEngine,
  listLabelledSandboxContainers,
  podmanLabelledEngine,
  recreateLabelledSandboxContainers,
} from '../../src/sandbox-backends-entry.js'
import type {
  LabelledContainerEngine,
  LabelledSandboxContainer,
} from '../../src/sandbox-backends-entry.js'

const KEYS = { sandbox: 'app.sandbox', session: 'app.session' } as const

function container(id: string, state: string, session?: string): SandboxContainer {
  return {
    id,
    name: `c-${id}`,
    state,
    image: 'alpine:3',
    labels: { 'app.sandbox': '1', ...(session === undefined ? {} : { 'app.session': session }) },
  }
}

/** An engine over a fixed list that records every removal's labels. */
function fakeEngine(containers: SandboxContainer[]): {
  readonly engine: LabelledContainerEngine
  readonly removals: Record<string, string>[]
  readonly listed: Record<string, string>[]
} {
  const removals: Record<string, string>[] = []
  const listed: Record<string, string>[] = []
  const engine: LabelledContainerEngine = {
    name: 'docker',
    list: (labels) => {
      listed.push(labels)
      return Promise.resolve(containers)
    },
    remove: (labels) => {
      removals.push(labels)
      return Promise.resolve(undefined)
    },
  }
  return { engine, removals, listed }
}

const neverAsked = (): Promise<boolean> => Promise.reject(new Error('confirm must not be called'))

describe('listLabelledSandboxContainers', () => {
  it('selects by the sandbox label and reads the session label, empty when absent', async () => {
    const { engine, listed } = fakeEngine([
      container('1', 'running', 'dm-1'),
      container('2', 'exited'),
    ])
    const found = await listLabelledSandboxContainers(engine, KEYS)
    expect(listed).toEqual([{ 'app.sandbox': '1' }])
    expect(found).toEqual([
      { id: '1', name: 'c-1', status: 'running', image: 'alpine:3', session: 'dm-1' },
      { id: '2', name: 'c-2', status: 'exited', image: 'alpine:3', session: '' },
    ])
  })
})

describe('recreateLabelledSandboxContainers', () => {
  it('removes nothing and asks nothing when no container matches the session', async () => {
    const { engine, removals } = fakeEngine([container('1', 'running', 'dm-1')])
    const result = await recreateLabelledSandboxContainers(engine, KEYS, {
      session: 'dm-2',
      force: false,
      confirm: neverAsked,
    })
    expect(result).toEqual({ removed: [], declined: false })
    expect(removals).toEqual([])
  })

  it('removes stopped containers without asking, selecting by the session label too', async () => {
    const { engine, removals } = fakeEngine([
      container('1', 'exited', 'dm-1'),
      container('2', 'exited', 'dm-2'),
    ])
    const result = await recreateLabelledSandboxContainers(engine, KEYS, {
      session: 'dm-1',
      force: false,
      confirm: neverAsked,
    })
    expect(result.removed.map((c) => c.id)).toEqual(['1'])
    expect(removals).toEqual([{ 'app.sandbox': '1', 'app.session': 'dm-1' }])
  })

  it('removes nothing when the person declines removing a running container', async () => {
    const { engine, removals } = fakeEngine([container('1', 'running', 'dm-1')])
    let asked: readonly LabelledSandboxContainer[] = []
    const result = await recreateLabelledSandboxContainers(engine, KEYS, {
      force: false,
      confirm: (running) => {
        asked = running
        return Promise.resolve(false)
      },
    })
    expect(asked.map((c) => c.id)).toEqual(['1'])
    expect(result).toEqual({ removed: [], declined: true })
    expect(removals).toEqual([])
  })

  it('removes running containers once the person agrees', async () => {
    const { engine, removals } = fakeEngine([container('1', 'running', 'dm-1')])
    const result = await recreateLabelledSandboxContainers(engine, KEYS, {
      force: false,
      confirm: () => Promise.resolve(true),
    })
    expect(result.declined).toBe(false)
    expect(removals).toEqual([{ 'app.sandbox': '1' }])
  })

  it('removes running containers with force without asking', async () => {
    const { engine, removals } = fakeEngine([container('1', 'running', 'dm-1')])
    const result = await recreateLabelledSandboxContainers(engine, KEYS, {
      force: true,
      confirm: neverAsked,
    })
    expect(result.removed.map((c) => c.id)).toEqual(['1'])
    expect(removals).toEqual([{ 'app.sandbox': '1' }])
  })
})

describe('docker and podman engines', () => {
  it('list through the given runner, filtered by label', async () => {
    const calls: string[][] = []
    const runner: DockerRunner = (args) => {
      calls.push([...args])
      return Promise.resolve({
        code: 0,
        stdout: args.includes('json') ? '[]' : '',
        stderr: '',
        timedOut: false,
      })
    }
    expect(dockerLabelledEngine(runner).name).toBe('docker')
    expect(podmanLabelledEngine(runner).name).toBe('podman')
    await dockerLabelledEngine(runner).list({ 'app.sandbox': '1' })
    await podmanLabelledEngine(runner).list({ 'app.sandbox': '1' })
    expect(calls.every((call) => call.join(' ').includes('label=app.sandbox=1'))).toBe(true)
  })
})
