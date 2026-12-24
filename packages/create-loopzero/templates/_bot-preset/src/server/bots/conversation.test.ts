import { describe, expect, it } from 'vitest'

import { toEntries } from './conversation.js'
import { markOrigin, type Origin } from './origin.js'

const AT = '2026-01-05T08:00:00.000Z'
type Block = Record<string, unknown>

const user = (id: string, content: string | Block[]) => ({
  type: 'user',
  uuid: id,
  timestamp: AT,
  message: { role: 'user', content },
})
const bot = (id: string, content: Block[]) => ({
  type: 'assistant',
  uuid: id,
  timestamp: AT,
  message: { id, role: 'assistant', content },
})
const text = (value: string) => ({ type: 'text', text: value })
const call = (id: string, name: string, input: Block) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: string) => ({ type: 'tool_result', tool_use_id: id, content })

const routine: Origin = { kind: 'routine', name: 'Morning news' }
const teammate: Origin = { kind: 'bot', name: 'Quill' }

describe('toEntries', () => {
  it('shows what the owner and the bot said, in order', () => {
    const entries = toEntries([user('1', 'Hello'), bot('2', [text('Hi there')])])
    expect(entries.map((one) => [one.from, 'text' in one && one.text])).toEqual([
      ['person', 'Hello'],
      ['bot', 'Hi there'],
    ])
  })

  it('names the routine on the answer and hides its prompt', () => {
    const entries = toEntries([
      user('1', markOrigin(routine, 'Say what is new')),
      bot('2', [text('Two launches.')]),
    ])
    expect(entries).toMatchObject([{ from: 'bot', text: 'Two launches.', routine: 'Morning news' }])
  })

  it('says nothing for a routine that had nothing to report', () => {
    const rows = [user('1', markOrigin(routine, 'Any news?')), bot('2', [text('[SILENT]')])]
    expect(toEntries(rows)).toEqual([])
  })

  it('shows the question of a teammate as theirs', () => {
    const entries = toEntries([user('1', markOrigin(teammate, 'What launched?'))])
    expect(entries).toMatchObject([{ from: 'teammate', name: 'Quill', text: 'What launched?' }])
  })

  it('sums up the work of a turn, with a link to the post', () => {
    const entries = toEntries([
      user('1', 'Read both and publish'),
      bot('2', [
        call('a', 'web_fetch', { url: 'https://a.example' }),
        call('b', 'web_fetch', { url: 'https://b.example' }),
        call('c', 'publish_post', { title: 'News', body: 'Text' }),
      ]),
      user('3', [result('a', 'A'), result('b', 'B'), result('c', 'Published at posts/news-1')]),
    ])
    expect(entries.at(-1)).toMatchObject({
      from: 'work',
      summary: 'Read 2 pages, published a post',
      items: [{}, {}, { label: 'News', href: '/api/posts/news-1' }],
    })
  })

  it('counts what was done in a connected app', () => {
    const entries = toEntries([
      user('1', 'File it'),
      bot('2', [call('a', 'mcp_tracker_create_issue', { title: 'Broken' })]),
      user('3', [result('a', 'filed')]),
      bot('4', [text('Filed.')]),
    ])
    expect(entries.find((one) => one.from === 'work')).toMatchObject({
      summary: 'Used an app',
      items: [{ label: 'create_issue', detail: 'tracker' }],
    })
  })

  it('leaves out what was said in the team room', () => {
    const asked = markOrigin({ kind: 'room', name: 'Team room' }, 'What do you think?')
    expect(toEntries([user('1', asked), bot('2', [text('Ship it.')])])).toEqual([])
  })
})
