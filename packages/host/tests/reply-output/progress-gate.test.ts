import { describe, expect, it } from 'vitest'

import {
  createProgressGate,
  type DisplaySettings,
  type ProgressEvent,
  resolveDisplay,
} from '../../src/reply-output/index.js'

const tool = (name: string, input: unknown): ProgressEvent => ({ type: 'tool-call', name, input })
const reasoning = (text: string): ProgressEvent => ({ type: 'reasoning', text })
const status = (word: string, detail?: string): ProgressEvent =>
  detail === undefined ? { type: 'status', status: word } : { type: 'status', status: word, detail }

const HIGH: DisplaySettings = resolveDisplay('discord')

/** Every line one gate sends for `events`, the held-back ones included. */
function linesOf(
  display: DisplaySettings,
  events: readonly ProgressEvent[],
  redact = false,
): string[] {
  const gate = createProgressGate(display, redact)
  return [...events.flatMap((event) => gate.lines(event)), ...gate.flush()]
}

describe('createProgressGate', () => {
  it('sends a line per tool call with a preview of its input under tool_progress all', () => {
    expect(linesOf(HIGH, [tool('read', { path: '/a' }), tool('read', { path: '/b' })])).toEqual([
      'read {"path":"/a"}',
      'read {"path":"/b"}',
    ])
  })

  it('sends one verb-only line for repeated calls of one tool under tool_progress new', () => {
    const medium = resolveDisplay('matrix')
    expect(linesOf(medium, [tool('read', 1), tool('read', 2), tool('write', 3)])).toEqual([
      'read',
      'write',
    ])
  })

  it('cuts a long preview at tool_preview_length and flattens its whitespace', () => {
    const display = { ...HIGH, tool_preview_length: 5 }
    expect(linesOf(display, [tool('run', 'echo\n  hello world')])).toEqual(['run echo …'])
  })

  it('names the tool alone when its input has no JSON form', () => {
    expect(linesOf(HIGH, [tool('ping', undefined)])).toEqual(['ping'])
  })

  it('sends nothing at all where progress is off and reasoning hidden', () => {
    const quiet = resolveDisplay('whatsapp')
    expect(linesOf(quiet, [reasoning('hmm'), tool('read', 1), status('working', 'x')])).toEqual([])
  })

  it('holds reasoning back until the next line, then sends it first', () => {
    const display = { ...HIGH, show_reasoning: true, reasoning_style: 'plain' as const }
    const gate = createProgressGate(display)
    expect(gate.lines(reasoning('let me '))).toEqual([])
    expect(gate.lines(reasoning('look'))).toEqual([])
    expect(gate.lines(tool('read', 'a'))).toEqual(['let me look', 'read a'])
  })

  it('releases reasoning still held when the stream ends', () => {
    const display = { ...HIGH, show_reasoning: true, reasoning_style: 'plain' as const }
    const gate = createProgressGate(display)
    gate.lines(reasoning('17 times 23 is 391'))
    expect(gate.flush()).toEqual(['17 times 23 is 391'])
    expect(gate.flush()).toEqual([])
  })

  it('prints subtext reasoning on one line behind a -# marker', () => {
    const display = { ...HIGH, show_reasoning: true, reasoning_style: 'subtext' as const }
    expect(linesOf(display, [reasoning('two\nlines')])).toEqual(['-# two lines'])
  })

  it('adds a status detail only under live_status full', () => {
    expect(linesOf(HIGH, [status('working', 'step 2')])).toEqual(['working: step 2'])
    expect(linesOf({ ...HIGH, live_status: 'verb' }, [status('working', 'step 2')])).toEqual([
      'working',
    ])
    expect(linesOf({ ...HIGH, live_status: 'off' }, [status('working', 'step 2')])).toEqual([])
  })

  it('ignores the events that carry the answer or the end of the run', () => {
    const events: ProgressEvent[] = [{ type: 'text' }, { type: 'finish' }, { type: 'error' }]
    expect(linesOf(HIGH, events)).toEqual([])
  })

  it('redacting content keeps tool names and status words, and drops input, detail and reasoning', () => {
    const display = { ...HIGH, show_reasoning: true }
    const events = [
      reasoning('secret thoughts'),
      tool('read', '/secret'),
      status('working', 'secret'),
    ]
    expect(linesOf(display, events, false).join('\n')).toContain('secret')
    expect(linesOf(display, events, true)).toEqual(['read', 'working'])
  })
})
