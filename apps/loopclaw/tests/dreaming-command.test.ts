/**
 * `/dreaming` on a channel (OC-153): the reply handler answers it from a real `createDreaming` over
 * files on disk, with no chat model turn; `status` is anyone's, every change is an owner's, and the
 * switch is stored. The dream's model is a scripted double typed against `DreamingModel`.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createDreaming, DREAMING_OWNER_ONLY, type DreamingMemory, type DreamingModel, jsonlTurnSource } from 'loopzero-agents/dreaming'
import type { GatewayContext, MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it } from 'vitest'

import { HELP_COMMANDS } from '../src/channels/help-hook.js'
import type { OwnerInspection } from '../src/channels/owner-commands.js'
import { createReplyHandler } from '../src/channels/reply-handler.js'
import type { SessionLease } from '../src/sessions/session-agents.js'
import { assistant, FakeAgent, finished, messageEvent, noStream } from './fakes.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const INSPECT: OwnerInspection = {
  isOwner: (event) => event.sender.id === 'owner',
  skills: async () => [],
  plugins: () => [],
  mcpServers: () => [],
  settings: () => [],
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-dreaming-command-'))
  dirs.push(dir)
  const turns = join(dir, 'turns.jsonl')
  const at = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()
  writeFileSync(
    turns,
    ['Climbing gym tonight, trains hard', 'The climbing gym was full', 'Booked the climbing gym again, trains Tuesday']
      .map((user, index) => JSON.stringify({ surface: 'telegram', sessionKey: `s${String(index)}`, user, assistant: 'ok', at: at(10 - index), scope: 'owner' }))
      .join('\n') + '\n',
  )
  const saved = new Map<string, string>()
  const memory: DreamingMemory = {
    list: async () => [...saved].map(([id, text]) => ({ id, text })),
    add: async (text) => {
      const id = `m${String(saved.size + 1)}`
      saved.set(id, text)
      return id
    },
    remove: async (id) => saved.delete(id),
  }
  const model: DreamingModel = async (prompt) => {
    const json = /```json\n([\s\S]*?)\n```/.exec(prompt)?.[1] ?? '{"excerpts":[]}'
    const ids = (JSON.parse(json) as { excerpts: { id: string }[] }).excerpts.map((excerpt) => excerpt.id)
    return { text: JSON.stringify({ memories: [{ text: 'The owner trains at a climbing gym.', evidence: ids, importance: 7 }], diary: 'Gym nights.' }) }
  }
  const dreaming = createDreaming({ dir: join(dir, 'dreaming'), sources: [jsonlTurnSource({ file: turns, classify: (row) => ({ origin: 'interactive', trusted: row.scope === 'owner' }) })], memory, model })
  const agent = new FakeAgent({ frames: [assistant('from the model'), finished()] })
  const handler = createReplyHandler({
    reset: async () => undefined,
    withAgent: async <R>(_e: MessageEvent, work: (lease: SessionLease) => R | Promise<R>): Promise<R> => work({ agent: agent as never, release: () => undefined }),
    inspect: INSPECT,
    dreaming,
  })
  const replies: string[] = []
  const call = async (text: string, sender = 'owner'): Promise<void> => {
    const event = messageEvent('telegram', text, sender)
    const ctx: GatewayContext = { stream: noStream, event, reply: async (reply) => (replies.push(String(reply)), { ok: true, messageId: 'm' }) }
    await handler(event, ctx)
  }
  return { call, replies, agent, saved, dir }
}

describe('/dreaming on a channel', () => {
  it('answers status to anyone and refuses a stranger’s change, with no chat model turn', async () => {
    const t = setup()
    await t.call('/dreaming status', 'stranger')
    await t.call('/dreaming run', 'stranger')
    expect(t.replies[0]).toMatch(/^Dreaming is on: 0 3 \* \* \*\./)
    expect(t.replies[1]).toBe(DREAMING_OWNER_ONLY)
    expect(t.saved.size).toBe(0)
    expect(t.agent.sent).toEqual([])
  })

  it('lets the owner run, read the diary, undo, and switch dreaming off for good', async () => {
    const t = setup()
    await t.call('/dreaming run')
    expect(t.replies[0]).toContain('saved 1')
    expect([...t.saved.values()]).toEqual(['The owner trains at a climbing gym.'])
    await t.call('/dreaming diary')
    expect(t.replies[1]).toContain('Gym nights.')
    await t.call('/dreaming undo')
    expect(t.replies[2]).toMatch(/^Undid run d-\d{8}-[0-9a-f]{8}: removed 1 memories\.$/)
    expect(t.saved.size).toBe(0)
    await t.call('/dreaming off')
    expect(t.replies[3]).toContain('Dreaming disabled.')
    expect(JSON.parse(readFileSync(join(t.dir, 'dreaming', 'dreaming-state.json'), 'utf8'))).toMatchObject({ enabled: false })
    expect(t.agent.sent).toEqual([])
  })

  it('is listed by /help', () => {
    expect(HELP_COMMANDS).toContain('/dreaming')
  })
})
