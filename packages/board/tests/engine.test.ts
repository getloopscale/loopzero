import {
  createJobRunner,
  defineJob,
  InMemoryJobBackend,
  type JobDefinition,
} from 'loopzero/server/jobs'
import { Agent } from 'loopzero-agents'
import { describe, expect, it, vi } from 'vitest'

import {
  type BoardEngine,
  type BoardEngineOptions,
  type CardWork,
  createBoardEngine,
  createInMemoryBoardStore,
  defineBoard,
  MoveRejectedError,
  type PhaseRunner,
  type PhaseWork,
  workKey,
} from '../src/index.js'
import { judgeOptions, startModelServer } from './judge.js'

// The judge finds the goal reached in an answer that says so, and impossible in one that says that.
startModelServer((request) => {
  if (request.includes('I am stuck')) return 'BLOCKED: needs a person'
  return request.includes('all done') ? 'DONE: all done' : 'CONTINUE: not yet'
})

/** An agent that gives these answers, one each turn, and then the last one again. */
const answering =
  (answers: string[], seen: { work: PhaseWork; prompts: string[] }[] = []) =>
  (work: PhaseWork) => {
    const prompts: string[] = []
    seen.push({ work, prompts })
    return {
      send: (prompt: string) => {
        const result = answers[prompts.length] ?? answers.at(-1)
        prompts.push(prompt)
        return Promise.resolve({ wait: () => Promise.resolve({ result }) })
      },
    }
  }
const runner = (agent: PhaseRunner['agent']) => ({
  agent,
  instructions: 'Fix the bug.',
  goal: 'The tests pass.',
  options: judgeOptions,
})

function delivery(
  build: PhaseRunner['agent'] = answering(['all done']),
  options: Partial<BoardEngineOptions<'triage' | 'build' | 'review' | 'shipped'>> = {},
) {
  const board = defineBoard({
    phases: [
      { key: 'triage', nextPhases: ['build'] },
      {
        key: 'build',
        runner: runner(build),
        tools: ['edit_file'],
        nextPhases: ['review', 'triage'],
        outcomes: { completed: 'review', blocked: 'triage' },
        autoStart: true,
      },
      { key: 'review', nextPhases: ['shipped', 'build'] },
      { key: 'shipped' },
    ],
  })
  return createBoardEngine({ board, store: createInMemoryBoardStore(), ...options })
}

const settled = (engine: BoardEngine, id: string) =>
  vi.waitFor(
    async () => {
      const card = await engine.getCard(id)
      expect(card?.state).not.toMatch(/queued|running/)
      return card
    },
    { timeout: 15_000 },
  )
const by = 'ana'

describe('moving a card', () => {
  it('moving a card to a phase outside nextPhases is rejected and the card stays', async () => {
    const engine = delivery()
    const { card } = await engine.addCard({ title: 'Login fails', phase: 'triage' })

    const move = engine.requestMove({ cardId: card.id, to: 'shipped', requestId: 'r1', by })
    await expect(move).rejects.toBeInstanceOf(MoveRejectedError)
    await expect(move).rejects.toMatchObject({ from: 'triage', to: 'shipped', allowed: ['build'] })
    expect(await engine.getCard(card.id)).toEqual(card)
  })

  it('moves once for one request, however often it is sent', async () => {
    const started: CardWork[] = []
    const engine = delivery(undefined, {
      schedule: (work) => {
        started.push(work)
      },
    })
    const { card } = await engine.addCard({ title: 'Login fails', phase: 'triage' })

    const request = { cardId: card.id, to: 'build', requestId: 'r1', by } as const
    const [first, second] = await Promise.all([
      engine.requestMove(request),
      engine.requestMove(request),
    ])
    expect(second).toEqual(first)
    expect(first).toMatchObject({ phase: 'build', state: 'queued', attempt: 2 })
    expect(first.moves).toMatchObject([{ requestId: 'r1', from: 'triage', to: 'build', by }])
    expect(new Set(started.map(workKey))).toEqual(new Set([`${card.id}:2`]))
  })

  it('lets one of two people who move the same card at once win', async () => {
    const engine = delivery(undefined, { schedule: () => undefined })
    const { card } = await engine.addCard({ title: 'Login fails', phase: 'build' })

    const results = await Promise.allSettled([
      engine.requestMove({ cardId: card.id, to: 'review', requestId: 'r1', by }),
      engine.requestMove({ cardId: card.id, to: 'triage', requestId: 'r2', by: 'bia' }),
    ])
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1)
    expect((await engine.getCard(card.id))?.moves).toHaveLength(1)
  })
})

describe('working on a card', () => {
  it('goes on until the goal is reached, with the tools of the phase, and follows the outcome', async () => {
    const seen: { work: PhaseWork; prompts: string[] }[] = []
    const engine = delivery(answering(['working on it', 'all done'], seen))
    const { card } = await engine.addCard({ title: 'Login fails', body: 'On iOS', phase: 'build' })

    const after = await settled(engine, card.id)
    expect(after).toMatchObject({ phase: 'review', state: 'waiting' })
    expect(after?.results).toEqual([
      { phase: 'build', status: 'completed', reason: 'all done', response: 'all done' },
    ])
    expect(seen).toHaveLength(1)
    expect(seen[0]?.work).toMatchObject({ instructions: 'Fix the bug.', tools: ['edit_file'] })
    expect(seen[0]?.prompts).toHaveLength(2)
    expect(seen[0]?.prompts[0]).toContain('The tests pass.')
    expect(seen[0]?.prompts[0]).toContain('On iOS')
  })

  it('does the work of a phase in code, again after it failed', async () => {
    const calls: string[] = []
    const board = defineBoard({
      phases: [
        {
          key: 'tell',
          handler: ({ card, sessionId }) => {
            calls.push(sessionId)
            if (calls.length === 1) throw new Error('nobody home')
            return `Told about ${card.title}`
          },
          nextPhases: ['told'],
          outcomes: { completed: 'told' },
          autoStart: true,
        },
        { key: 'told' },
      ],
    })
    const engine = createBoardEngine({ board, store: createInMemoryBoardStore() })
    const { card } = await engine.addCard({ title: 'x', phase: 'tell' })
    const failed = await settled(engine, card.id)
    expect(failed).toMatchObject({
      phase: 'tell',
      state: 'stopped',
      results: [{ status: 'failed', reason: 'nobody home' }],
    })

    await engine.start(card.id)

    const told = await settled(engine, card.id)
    expect(told?.phase).toBe('told')
    expect(told?.results.at(-1)).toMatchObject({ status: 'completed', response: 'Told about x' })
    expect(calls).toEqual([`board-${card.id}-1`, `board-${card.id}-2`])
  })

  it('asks for the options of the work when it starts', async () => {
    let maxTurns = 1
    const board = defineBoard({
      phases: [
        {
          key: 'build',
          runner: {
            ...runner(answering(['not yet', 'all done'])),
            options: ({ card }) =>
              Promise.resolve({ ...judgeOptions, maxTurns, subgoals: [card.title] }),
          },
        },
      ],
    })
    const engine = createBoardEngine({ board, store: createInMemoryBoardStore() })
    const { card } = await engine.addCard({ title: 'x', phase: 'build' })

    await engine.start(card.id)
    expect((await settled(engine, card.id))?.state).toBe('stopped')
    maxTurns = 2
    await engine.start(card.id)
    expect((await settled(engine, card.id))?.state).toBe('done')
  })

  it('sends a blocked card where the phase says, and keeps one that failed for a person', async () => {
    const blocked = delivery(answering(['I am stuck']))
    const first = await blocked.addCard({ title: 'x', phase: 'build' })
    expect(await settled(blocked, first.card.id)).toMatchObject({
      phase: 'triage',
      results: [{ status: 'blocked', reason: 'needs a person' }],
    })

    let goes = 0
    const failing = delivery((work) => answering([goes++ === 0 ? 'no luck' : 'all done'])(work))
    const second = await failing.addCard({ title: 'x', phase: 'build' })
    const stopped = await settled(failing, second.card.id)
    expect(stopped).toMatchObject({ phase: 'build', state: 'stopped', attempt: 1 })
    expect(stopped?.results).toMatchObject([{ status: 'failed' }])

    await failing.start(second.card.id)
    expect(await settled(failing, second.card.id)).toMatchObject({ phase: 'review', attempt: 3 })
  })

  it('keeps what went wrong when the agent cannot be made', async () => {
    const engine = delivery(() => {
      throw new Error('no model key')
    })
    const { card } = await engine.addCard({ title: 'x', phase: 'build' })

    expect(await settled(engine, card.id)).toMatchObject({
      state: 'stopped',
      results: [{ phase: 'build', status: 'failed', reason: 'no model key' }],
    })
  })

  it('discards the work on a card that a person moved away', async () => {
    let release = (_answer: { result: string }): void => undefined
    const answer = new Promise<{ result: string }>((resolve) => (release = resolve))
    const engine = delivery(() => ({ send: () => Promise.resolve({ wait: () => answer }) }), {
      schedule: () => undefined,
    })
    const { card } = await engine.addCard({ title: 'x', phase: 'build' })
    const working = engine.run({ cardId: card.id, attempt: 1 })
    await vi.waitFor(async () => {
      expect((await engine.getCard(card.id))?.state).toBe('running')
    })

    const moved = await engine.requestMove({ cardId: card.id, to: 'triage', requestId: 'r', by })
    release({ result: 'all done' })
    await working
    expect(await engine.getCard(card.id)).toEqual(moved)
  })

  it('continues what a stopped process left, in the same conversation, and finishes it once', async () => {
    const store = createInMemoryBoardStore()
    const never = new Promise<{ result: string }>(() => undefined)
    const stopped = delivery(() => ({ send: () => Promise.resolve({ wait: () => never }) }), {
      store,
    })
    const half = await stopped.addCard({ title: 'half done', phase: 'build' })
    await vi.waitFor(async () => {
      expect((await store.getCard(half.card.id))?.state).toBe('running')
    })
    const idle = delivery(undefined, { store, schedule: () => undefined })
    const queued = await idle.addCard({ title: 'queued', phase: 'build', details: { to: 'bia' } })
    await idle.addCard({ title: 'for a person', phase: 'triage' })

    const seen: { work: PhaseWork; prompts: string[] }[] = []
    const next = delivery(answering(['all done'], seen), { store })
    const resumed = await next.resume()
    await next.resume()

    expect(resumed.map(({ title }) => title)).toEqual(['half done', 'queued'])
    for (const { card } of [half, queued]) {
      const after = await settled(next, card.id)
      expect(after).toMatchObject({ phase: 'review', attempt: 2 })
      expect(after?.results).toHaveLength(1)
    }
    expect(seen).toHaveLength(2)
    expect(new Set(seen.map(({ work }) => work.sessionId))).toEqual(
      new Set([half, queued].map(({ card }) => `board-${card.id}-1`)),
    )
    expect(seen.find(({ work }) => work.card.title === 'queued')?.work.card.details).toEqual({
      to: 'bia',
    })
  })

  it('stops cards that send each other around, until a person moves one', async () => {
    const looping = runner(answering(['all done']))
    const board = defineBoard({
      maxAutomaticMoves: 4,
      phases: [
        {
          key: 'a',
          runner: looping,
          nextPhases: ['b'],
          outcomes: { completed: 'b' },
          autoStart: true,
        },
        {
          key: 'b',
          runner: looping,
          nextPhases: ['a'],
          outcomes: { completed: 'a' },
          autoStart: true,
        },
      ],
    })
    const engine = createBoardEngine({ board, store: createInMemoryBoardStore() })
    const { card } = await engine.addCard({ title: 'x', phase: 'a' })

    const stopped = await settled(engine, card.id)
    expect(stopped).toMatchObject({ phase: 'a', state: 'stopped' })
    expect(stopped?.moves).toHaveLength(4)
    expect(stopped?.results.at(-1)?.reason).toContain('waits for a person')

    await engine.requestMove({ cardId: card.id, to: 'b', requestId: 'r', by })
    expect((await settled(engine, card.id))?.moves).toHaveLength(9)
  })

  it('is picked up by another worker after a restart, in the same conversation', async () => {
    const stopping = new AbortController()
    const sessions: string[] = []
    const interrupted = {
      send: () => {
        setTimeout(() => stopping.abort(new Error('deploy')), 5)
        const wait = () => new Promise<object>((resolve) => setTimeout(resolve, 20, {}))
        return Promise.resolve({ wait })
      },
    }
    const engine = delivery(
      (work) => {
        sessions.push(work.sessionId)
        return sessions.length === 1 ? interrupted : answering(['all done'])(work)
      },
      { schedule: () => undefined },
    )
    const { card } = await engine.addCard({ title: 'x', phase: 'build' })
    const work = { cardId: card.id, attempt: 1 }

    await expect(engine.run(work, { signal: stopping.signal })).rejects.toThrow('deploy')
    expect(await engine.getCard(card.id)).toMatchObject({ state: 'running', results: [] })
    await engine.run(work)
    expect(await engine.getCard(card.id)).toMatchObject({ phase: 'review' })
    expect(sessions).toEqual([sessions[0], sessions[0]])
  })

  it('runs as a LoopZero job', async () => {
    const backend = new InMemoryJobBackend()
    const engine = delivery(undefined, {
      schedule: async (work) => {
        await backend.enqueue({ name: 'board', input: work, idempotencyKey: workKey(work) })
      },
    })
    const job = defineJob<CardWork>('board', {
      maxRunSeconds: 3600,
      handOffOnShutdown: true,
      handler: ({ input, signal }) => engine.run(input, { signal }),
    })
    const jobs = createJobRunner(backend, [job as JobDefinition])
    const { card } = await engine.addCard({ title: 'x', phase: 'build' })
    expect((await engine.getCard(card.id))?.state).toBe('queued')

    expect(await jobs.tick()).toBe(1)
    expect(await engine.getCard(card.id)).toMatchObject({ phase: 'review' })
  })

  it('takes an agent of the SDK', async () => {
    const board = defineBoard({
      phases: [
        {
          key: 'answer',
          runner: {
            ...runner(answering([])),
            agent: ({ instructions }) =>
              Agent.create({
                model: { id: 'openai/gpt-5.2-mini' },
                apiKey: judgeOptions.judgeApiKey,
                systemPrompt: `${instructions} all done`,
              }),
          },
          autoStart: true,
        },
      ],
    })
    const engine = createBoardEngine({ board, store: createInMemoryBoardStore() })
    const { card } = await engine.addCard({ title: 'x', phase: 'answer' })

    expect(await settled(engine, card.id)).toMatchObject({
      state: 'done',
      results: [{ status: 'completed', response: 'DONE: all done' }],
    })
  })
})

describe('defineBoard', () => {
  it('refuses a board whose phases do not fit together', () => {
    const define =
      (...phases: object[]) =>
      () =>
        defineBoard({ phases: phases as never })

    expect(define({ key: 'a', nextPhases: ['b'] })).toThrow('no phase "b"')
    expect(define({ key: 'a' }, { key: 'a' })).toThrow('two phases "a"')
    expect(define({ key: 'a', autoStart: true })).toThrow('no runner')
    expect(define({ key: 'a', outcomes: { completed: 'b' } }, { key: 'b' })).toThrow('nextPhases')
  })
})
