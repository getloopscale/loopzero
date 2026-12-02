/** A transcript that began with a wake word: which one, and what was said after it. */
export interface WakeWordMatch {
  readonly wakeWord: string
  /** The words after the wake word, lowercased and stripped of punctuation; `''` when none. */
  readonly command: string
}

const words = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((word) => word !== '')

/**
 * Finds a wake word at the start of a transcript. Case, punctuation and the spaces inside the wake
 * word are ignored, because speech-to-text spells a made-up name several ways: "Hey LoopZero",
 * "hey, loop zero" and "Hey Loop-Zero" all match `hey loopzero`. The match must end on a word
 * boundary, so `hey loopzerology` does not match, and it must be at the start: "say hey loopzero"
 * does not wake the session. The first wake word that matches wins.
 */
export function matchWakeWord(
  transcript: string,
  wakeWords: readonly string[],
): WakeWordMatch | undefined {
  const spoken = words(transcript)
  for (const wakeWord of wakeWords) {
    const target = words(wakeWord).join('')
    if (target === '') continue
    let joined = ''
    for (let index = 0; index < spoken.length; index++) {
      joined += spoken[index]
      if (joined === target) return { wakeWord, command: spoken.slice(index + 1).join(' ') }
      if (!target.startsWith(joined)) break
    }
  }
  return undefined
}
