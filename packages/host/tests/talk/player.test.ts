import { describe, expect, it, vi } from 'vitest'

import { createPlayer, type PlayerContext } from '../../src/talk-capture/player.js'

/** A context whose clips last one second per byte. */
function fakeContext() {
  const nodes: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = []
  const context = {
    currentTime: 10,
    destination: {} as AudioDestinationNode,
    decodeAudioData: vi.fn(
      async (data: ArrayBuffer) => ({ duration: data.byteLength }) as AudioBuffer,
    ),
    createBufferSource: () => {
      const node = { start: vi.fn(), stop: vi.fn(), connect: vi.fn(), buffer: null, onended: null }
      nodes.push(node)
      return node as unknown as AudioBufferSourceNode
    },
  }
  return { context: context satisfies PlayerContext, nodes }
}

describe('createPlayer', () => {
  it('plays the pieces of one answer back to back', async () => {
    const { context, nodes } = fakeContext()
    const player = createPlayer(context)

    await Promise.all([
      player.play(new Uint8Array(2)),
      player.play(new Uint8Array(3), true),
      player.play(new Uint8Array(1), true),
    ])

    expect(nodes.map((node) => node.start.mock.calls[0]![0])).toEqual([10, 12, 15])
  })

  it('replaces the clip playing with one that does not continue it', async () => {
    const { context, nodes } = fakeContext()
    const player = createPlayer(context)
    await player.play(new Uint8Array(5))
    await player.play(new Uint8Array(1))

    expect(nodes[0]!.stop).toHaveBeenCalledTimes(1)
    expect(nodes[1]!.start).toHaveBeenCalledWith(10)
  })

  it('does not play a piece that was still decoding when it was stopped', async () => {
    const { context, nodes } = fakeContext()
    const player = createPlayer(context)
    const played = player.play(new Uint8Array(1))
    player.stop()
    await played

    expect(nodes).toHaveLength(0)
  })
})
