import { describe, expect, it } from 'vitest'

import { createModeNotes } from '../src/tools/chat-permissions.js'

/**
 * The agent is told when the owner changes a chat's permission mode. On 2026-12-10, with loopclaw
 * 0.6.0, a chat moved from read-only to auto review "corrected" an answer that had been right,
 * because nothing told the agent the mode had changed.
 */
describe('createModeNotes', () => {
  it('names the old mode, the new one and what the new one allows', () => {
    const noteFor = createModeNotes()
    noteFor('webchat:c1', 'read-only')

    const note = noteFor('webchat:c1', 'auto-review')

    expect(note).toContain('from read-only to auto-review')
    expect(note).toContain('a reviewer model allows or denies each shell command')
    expect(note).toContain('were not mistakes')
  })

  it('says nothing while the mode stays the same', () => {
    const noteFor = createModeNotes()
    noteFor('webchat:c1', 'ask')

    expect(noteFor('webchat:c1', 'ask')).toBeUndefined()
  })

  it('says nothing for a message that picks no mode', () => {
    expect(createModeNotes()('webchat:c1', undefined)).toBeUndefined()
  })

  it('tells a chat whose first message comes in a mode other than the default', () => {
    expect(createModeNotes()('webchat:c1', 'read-only')).toContain('from default to read-only')
  })

  it('says nothing for a first message in the default mode', () => {
    expect(createModeNotes()('webchat:c1', 'default')).toBeUndefined()
  })

  it('keeps each chat apart', () => {
    const noteFor = createModeNotes()
    noteFor('webchat:c1', 'full')

    expect(noteFor('webchat:c2', 'full')).toContain('from default to full')
  })
})
