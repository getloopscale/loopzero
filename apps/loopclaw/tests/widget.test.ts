import { describe, expect, it } from 'vitest'

import { CANVAS_TOOL_NAME, parseWidget, widgetTool } from '../src/canvas/widget.js'

const run = async (input: Record<string, unknown>): Promise<unknown> => widgetTool().handler(input)

describe('show_widget', () => {
  it('returns a table widget the page can parse back', async () => {
    const output = await run({ kind: 'table', title: 'T', columns: ['a', 'b'], rows: [['1', '2']] })
    expect(parseWidget(output)).toEqual({ kind: 'table', title: 'T', columns: ['a', 'b'], rows: [['1', '2']] })
  })
  it('returns an html widget with its script intact', async () => {
    const html = '<button onclick="n.textContent=+n.textContent+1">+1</button><b id="n">0</b>'
    expect(parseWidget(await run({ kind: 'html', title: 'Counter', html }))).toEqual({ kind: 'html', title: 'Counter', html })
  })
  it('refuses a row whose cells do not match the columns', async () => {
    await expect(run({ kind: 'table', columns: ['a'], rows: [['1', '2']] })).rejects.toThrow()
  })
  it('refuses a widget missing its kind\'s field', async () => {
    await expect(run({ kind: 'list' })).rejects.toThrow()
  })
  it('answers under the name canvas with the same widget and names itself in a refusal', async () => {
    const canvas = widgetTool(CANVAS_TOOL_NAME)
    expect(canvas.name).toBe('canvas')
    expect(parseWidget(await canvas.handler({ kind: 'metric', label: 'Open', value: '3' }))).toEqual({ kind: 'metric', label: 'Open', value: '3' })
    await expect(canvas.handler({ kind: 'list' })).rejects.toThrow(/^canvas: invalid list widget/)
  })
  it('does not parse prose, other JSON or an unknown kind as a widget', () => {
    expect(parseWidget('hello')).toBeUndefined()
    expect(parseWidget('{"widget":{"kind":"html","body":"<script>"}}')).toBeUndefined()
    expect(parseWidget(undefined)).toBeUndefined()
  })
})
