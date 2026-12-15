/** Plays the answers of a talk session; `stop` cuts them off (barge-in). */
export interface SpeechPlayer {
  /**
   * Plays a clip in place of the one playing, or with `continues` right after it, for an answer
   * that arrives in pieces. Rejects when the audio cannot be decoded.
   */
  play(audio: Uint8Array<ArrayBuffer>, continues?: boolean): Promise<void>
  stop(): void
}

/** The part of `AudioContext` the player uses. */
export type PlayerContext = Pick<
  AudioContext,
  'currentTime' | 'destination' | 'decodeAudioData' | 'createBufferSource'
>

export function createPlayer(context: PlayerContext): SpeechPlayer {
  const playing = new Set<AudioBufferSourceNode>()
  let endsAt = 0
  // Bumped by every stop, so a piece still decoding then is not played after it.
  let answer = 0
  let queue: Promise<void> = Promise.resolve()

  const stop = (): void => {
    answer++
    for (const node of playing) node.stop()
    playing.clear()
    endsAt = 0
  }

  const schedule = async (audio: Uint8Array<ArrayBuffer>, of: number): Promise<void> => {
    if (of !== answer) return
    const decoded = await context.decodeAudioData(audio.buffer)
    if (of !== answer) return
    const node = context.createBufferSource()
    node.buffer = decoded
    node.connect(context.destination)
    node.onended = () => playing.delete(node)
    playing.add(node)
    const startsAt = Math.max(context.currentTime, endsAt)
    endsAt = startsAt + decoded.duration
    node.start(startsAt)
  }

  return {
    play(audio, continues = false) {
      if (!continues) stop()
      const of = answer
      const played = queue.then(() => schedule(audio, of))
      // The queue only keeps the pieces in order; each caller receives its own rejection.
      queue = played.catch(() => undefined)
      return played
    },
    stop,
  }
}
