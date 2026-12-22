/**
 * A store an application sets at startup must be the store `loopzero start` serves with.
 *
 * The published bundle places each store module in more than one chunk: `loopzero start` takes
 * `mountAgent` from one chunk, and `loopzero/server/agent` exports the setters from another. With
 * the configured store held in a module-level `let`, each chunk had its own, so a store set through
 * the public entry never reached the server: measured on `loopzero` 0.20.1 from npm, the start
 * chunk's `getTraceStore()` stayed `undefined` after `setTraceStore(...)`, and the same held for
 * the run event and thread run stores.
 *
 * `vi.resetModules()` and a second import give a second instance of the same source, which is
 * what two chunks look like from the inside (see process-singleton-survives-chunk-duplication).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const AGENT = '../../packages/loopzero/src/server/agent/'

/** The module at `path`, loaded as a fresh instance, as a second chunk would hold it. */
async function secondCopy<T>(path: string): Promise<T> {
  vi.resetModules()
  return (await import(/* @vite-ignore */ AGENT + path)) as T
}

afterEach(async () => {
  const trace = await import(AGENT + 'trace-store.js')
  trace.setTraceStore(undefined)
  ;(await import(AGENT + 'feedback-store.js')).setFeedbackStore(undefined)
  ;(await import(AGENT + 'run-event-store.js')).setRunEventStore(undefined)
  ;(await import(AGENT + 'thread-run-store.js')).setThreadRunStore(undefined)
  ;(await import(AGENT + 'mcp-task-store.js')).setMcpTaskStore(undefined)
  ;(await import(AGENT + 'a2a-route.js')).configureA2A({})
  // The first cold import of the A2A route takes seconds.
}, 60_000)

describe('a store set at startup reaches every copy of the module in the bundle', () => {
  it('the pause span of an approval, which the run opens and the approve route closes', async () => {
    const first = await import(AGENT + 'hitl-pause-spans.js')
    const ended: boolean[] = []
    const span = {
      setAttribute: () => undefined,
      setStatus: () => undefined,
      addEvent: () => undefined,
      end: () => ended.push(true),
    }
    first.registerPauseSpan('approval-1', span as never)

    const second = await secondCopy<typeof first>('hitl-pause-spans.js')
    second.closePauseSpan('approval-1', { resumeObserved: true })

    expect(ended).toEqual([true])
  })

  it('the trace store', async () => {
    const first = await import(AGENT + 'trace-store.js')
    const store = first.createInMemoryTraceStore()
    first.setTraceStore(store)

    const second = await secondCopy<typeof first>('trace-store.js')

    expect(second.getTraceStore()).toBe(store)
  })

  it('the feedback store', async () => {
    const first = await import(AGENT + 'feedback-store.js')
    const store = first.createInMemoryFeedbackStore()
    first.setFeedbackStore(store)

    const second = await secondCopy<typeof first>('feedback-store.js')

    expect(second.getFeedbackStore()).toBe(store)
  })

  it('the run event store, which the recovery of served turns reads', async () => {
    const first = await import(AGENT + 'run-event-store.js')
    const store = first.createInMemoryRunEventStore()
    first.setRunEventStore(store)

    const second = await secondCopy<typeof first>('run-event-store.js')

    expect(second.getRunEventStore()).toBe(store)
  })

  it('the thread run store', async () => {
    const first = await import(AGENT + 'thread-run-store.js')
    const store = first.createInMemoryThreadRunStore()
    first.setThreadRunStore(store)

    const second = await secondCopy<typeof first>('thread-run-store.js')

    expect(second.getThreadRunStore()).toBe(store)
  })

  it('the MCP task store', async () => {
    const first = await import(AGENT + 'mcp-task-store.js')
    const store = first.createInMemoryMcpTaskStore()
    first.setMcpTaskStore(store)

    const second = await secondCopy<typeof first>('mcp-task-store.js')

    expect(second.getMcpTaskStore()).toBe(store)
  })

  it('the A2A configuration', async () => {
    const first = await import(AGENT + 'a2a-route.js')
    const config = { allowPrivateWebhooks: true }
    first.configureA2A(config)

    const second = await secondCopy<typeof first>('a2a-route.js')

    expect(second.a2aConfig()).toBe(config)
  })

  it('a setter given undefined goes back to the default in every copy', async () => {
    const first = await import(AGENT + 'trace-store.js')
    first.setTraceStore(first.createInMemoryTraceStore())
    const second = await secondCopy<typeof first>('trace-store.js')

    second.setTraceStore(undefined)

    expect(first.getTraceStore()).toBeUndefined()
  })
})
