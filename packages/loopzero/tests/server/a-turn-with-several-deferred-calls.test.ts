/**
 * getloopscale/loopzero#172 — a turn that deferred several calls resumes only with a decision for
 * each, since the SDK refuses a resume that leaves one out. Each approval keeps its answer until the
 * last arrives, and the turn resumes once, with all of them.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  discardSessionApprovals,
  settleApproval,
  settleExpiredApprovals,
  type ToolDecision,
} from '../../src/server/agent/approval-settle.js'
import {
  createFileApprovalStore,
  type StoredApproval,
} from '../../src/server/agent/approval-store.js'
import { parseApprovalBody } from '../../src/server/agent/approve-agent.js'

const dirs: string[] = []
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'turn-approvals-'))
  dirs.push(dir)
  return createFileApprovalStore(dir)
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const record = (id: string, over: Partial<StoredApproval> = {}): StoredApproval => ({
  schemaVersion: 1,
  approvalId: id,
  agentName: 'chat',
  sessionId: 's-1',
  toolUseId: `tu-${id}`,
  toolName: 'pick_date',
  expiresAt: Date.now() + 60_000,
  onTimeout: 'abort',
  suspension: { payload: { question: 'Which date?' } },
  ...over,
})

function recorder() {
  const turns: (readonly ToolDecision[])[] = []
  const resume = (_r: StoredApproval, _d: ToolDecision, turn: readonly ToolDecision[]) => {
    turns.push(turn)
    return new Response('stream')
  }
  return { turns, resume }
}

const date = (d: string) => ({ approved: true, payload: { date: d } })

describe('a turn with several deferred calls', () => {
  it('resumes_once_every_call_of_the_turn_is_answered', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    const { turns, resume } = recorder()

    const first = await settleApproval(s, 'a-1', date('2027-01-15'), resume)
    const second = await settleApproval(s, 'a-2', date('2027-02-01'), resume)

    expect(first).toMatchObject({ status: 'waiting', pending: ['a-2'] })
    expect(second.status).toBe('settled')
    expect(turns).toHaveLength(1)
    expect([...turns[0]!].sort((a, b) => a.toolUseId.localeCompare(b.toolUseId))).toEqual([
      { toolUseId: 'tu-a-1', behavior: 'allow', resumeData: { date: '2027-01-15' } },
      { toolUseId: 'tu-a-2', behavior: 'allow', resumeData: { date: '2027-02-01' } },
    ])
    expect(await s.list()).toEqual([])
  })

  it('leaves_another_session_out_of_the_turn', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('b-1', { sessionId: 's-2' }))
    const { turns, resume } = recorder()

    const outcome = await settleApproval(s, 'a-1', date('2027-01-15'), resume)

    expect(outcome.status).toBe('settled')
    expect(turns).toEqual([
      [{ toolUseId: 'tu-a-1', behavior: 'allow', resumeData: { date: '2027-01-15' } }],
    ])
    expect((await s.list()).map((r) => r.approvalId)).toEqual(['b-1'])
  })

  it('resumes_the_turn_exactly_once_when_the_last_two_answers_arrive_together', async () => {
    for (let round = 0; round < 50; round++) {
      const s = store()
      const turnToolUseIds = ['tu-a-1', 'tu-a-2', 'tu-a-3']
      for (const id of ['a-1', 'a-2', 'a-3']) await s.put(record(id, { turnToolUseIds }))
      const { turns, resume } = recorder()
      await settleApproval(s, 'a-1', date('2027-01-15'), resume)

      const outcomes = await Promise.all([
        settleApproval(s, 'a-2', date('2027-02-01'), resume),
        settleApproval(s, 'a-3', date('2027-03-01'), resume),
      ])

      expect(turns, `round ${String(round)}`).toHaveLength(1)
      expect(turns[0]).toHaveLength(3)
      expect(outcomes.filter((o) => o.status === 'settled')).toHaveLength(1)
      expect(await s.list()).toEqual([])
    }
  })

  it('answers_an_expired_call_of_the_turn_by_its_timeout', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2', { expiresAt: Date.now() - 1 }))
    const { turns, resume } = recorder()

    const outcome = await settleApproval(s, 'a-1', date('2027-01-15'), resume)

    expect(outcome.status).toBe('settled')
    const timedOut = turns[0]?.find((d) => d.toolUseId === 'tu-a-2')
    expect(timedOut).toMatchObject({ behavior: 'deny' })
    expect(timedOut?.message).toContain("onTimeout: 'abort'")
  })

  it('keeps_an_answer_when_its_call_expires_before_the_turn_completes', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    const { turns, resume } = recorder()
    await settleApproval(s, 'a-1', date('2027-01-15'), resume)
    const answered = await s.get('a-1')
    await s.put({ ...answered!, expiresAt: Date.now() - 1 })

    await settleExpiredApprovals(s, resume)
    await settleApproval(s, 'a-2', date('2027-02-01'), resume)

    expect(turns).toHaveLength(1)
    expect(turns[0]?.find((d) => d.toolUseId === 'tu-a-1')).toMatchObject({
      behavior: 'allow',
      resumeData: { date: '2027-01-15' },
    })
  })

  it('puts_every_call_back_unanswered_when_the_resume_is_refused', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    // The first answer is the bad one, and nothing can tell until the turn resumes.
    await settleApproval(s, 'a-1', { approved: true }, recorder().resume)

    const refused = await settleApproval(s, 'a-2', date('2027-02-01'), () =>
      Response.json({ error: { code: 'TOOL_RESUME_DATA_INVALID' } }, { status: 400 }),
    )

    expect(refused.status).toBe('settled')
    expect((await s.get('a-1'))?.answer).toBeUndefined()
    expect((await s.get('a-2'))?.answer).toBeUndefined()
  })

  it('resumes_a_refused_turn_once_it_is_answered_again', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    await settleApproval(s, 'a-1', { approved: true }, recorder().resume)
    await settleApproval(s, 'a-2', date('2027-02-01'), () =>
      Response.json({ error: { code: 'TOOL_RESUME_DATA_INVALID' } }, { status: 400 }),
    )
    const { turns, resume } = recorder()

    const first = await settleApproval(s, 'a-1', date('2027-01-15'), resume)
    const second = await settleApproval(s, 'a-2', date('2027-02-01'), resume)

    expect(first.status).toBe('waiting')
    expect(second.status).toBe('settled')
    expect(turns).toHaveLength(1)
    expect(await s.list()).toEqual([])
  })

  it('discards_the_approvals_of_a_turn_a_new_message_abandons', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    await s.put(record('b-1', { sessionId: 's-2' }))
    await s.put(record('c-1', { agentName: 'other' }))

    const discarded = await discardSessionApprovals(s, 'chat', 's-1')

    expect([...discarded].sort((a, b) => a.localeCompare(b))).toEqual(['a-1', 'a-2'])
    expect((await s.list()).map((r) => r.approvalId).sort((a, b) => a.localeCompare(b))).toEqual([
      'b-1',
      'c-1',
    ])
  })

  it('does_not_let_a_second_answer_replace_the_first', async () => {
    const s = store()
    await s.put(record('a-1'))
    await s.put(record('a-2'))
    const { resume } = recorder()
    await settleApproval(s, 'a-1', date('2027-01-15'), resume)

    const again = await settleApproval(s, 'a-1', date('2030-01-01'), resume)

    expect(again.status).toBe('not_pending')
    expect((await s.get('a-1'))?.answer).toEqual(date('2027-01-15'))
  })
})

describe('the approval body', () => {
  it('accepts_a_payload_that_is_not_an_object', () => {
    expect(parseApprovalBody({ approved: true, payload: '2027-01-15' })).toEqual({
      approved: true,
      payload: '2027-01-15',
    })
  })

  it('refuses_a_payload_over_the_size_cap', () => {
    expect(parseApprovalBody({ approved: true, payload: 'x'.repeat(1_000_000) })).toBeNull()
  })
})
