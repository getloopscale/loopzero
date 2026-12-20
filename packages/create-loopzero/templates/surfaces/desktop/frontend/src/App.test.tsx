// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * getloopscale/loopzero#164: the streaming indicator named the fixed label in `shared/agent.ts`, so it
 * read `gpt-4o-mini` while `LLM_MODEL` had the sidecar run another model. This drives the real App
 * through a fake Tauri core that answers the first turn with the wire chunks the sidecar writes,
 * then holds the second turn open so the indicator is on screen.
 */
const REPORTED = 'meta-llama/llama-3.3-70b-instruct:free'
const FIRST_TURN = [
  { type: 'start', messageId: 'm-1' },
  { type: 'text-start', id: 't-1' },
  { type: 'text-delta', id: 't-1', delta: 'Hello.' },
  { type: 'text-end', id: 't-1' },
  { type: 'finish', messageMetadata: { model: REPORTED } },
]

let turns = 0
class FakeChannel {
  onmessage: (line: string) => void = () => undefined
}
;(globalThis as { __TAURI__?: unknown }).__TAURI__ = {
  core: {
    Channel: FakeChannel,
    invoke: (command: string, args?: { onChunk?: FakeChannel }) => {
      if (command !== 'run_turn') return Promise.resolve()
      turns += 1
      if (turns > 1) return new Promise(() => undefined)
      const channel = args?.onChunk
      return Promise.resolve().then(() => {
        channel?.onmessage(FIRST_TURN.map((chunk) => JSON.stringify(chunk)).join('\n'))
      })
    },
  },
}

const { App } = await import('./App.js')

afterEach(cleanup)

describe('desktop App', () => {
  it('names the model the sidecar reported while the next reply starts', async () => {
    render(<App />)
    const send = async (text: string) => {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
      fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' })
    }
    await act(() => send('hi'))
    await screen.findByText('Hello.')
    await act(() => send('again'))
    expect(await screen.findByText(REPORTED)).toBeDefined()
    expect(screen.queryByText('gpt-4o-mini')).toBeNull()
  })
})
