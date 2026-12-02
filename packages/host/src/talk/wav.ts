import { requirePositive, TalkError } from './talk-error.js'

/** Mono 16-bit linear PCM: the samples and their rate. */
export interface PcmAudio {
  readonly samples: Int16Array
  readonly sampleRate: number
}

const HEADER_BYTES = 44

/** Wraps mono 16-bit PCM in a canonical 44-byte RIFF/WAVE header. */
export function encodeWav(audio: PcmAudio): Uint8Array {
  const rate = requirePositive('sampleRate', audio.sampleRate)
  const dataBytes = audio.samples.length * 2
  const out = new Uint8Array(HEADER_BYTES + dataBytes)
  const view = new DataView(out.buffer)
  const ascii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) out[offset + i] = text.charCodeAt(i)
  }
  ascii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  ascii(8, 'WAVE')
  ascii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, rate, true)
  view.setUint32(28, rate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, dataBytes, true)
  audio.samples.forEach((sample, i) => {
    view.setInt16(HEADER_BYTES + i * 2, sample, true)
  })
  return out
}

/**
 * Reads a RIFF/WAVE file holding mono 16-bit PCM, walking its chunks (a `LIST` chunk before `data`
 * is skipped). Anything else is refused by name: `invalid_wav` for a broken file,
 * `unsupported_wav` for another encoding or channel count.
 */
export function decodeWav(bytes: Uint8Array): PcmAudio {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (offset: number): string => String.fromCharCode(...bytes.subarray(offset, offset + 4))
  if (bytes.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    throw new TalkError('invalid_wav', 'the audio is not a RIFF/WAVE file')
  }
  let offset = 12
  let sampleRate: number | undefined
  while (offset + 8 <= bytes.byteLength) {
    const id = tag(offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      const format = view.getUint16(body, true)
      const channels = view.getUint16(body + 2, true)
      const bits = view.getUint16(body + 14, true)
      if (format !== 1 || channels !== 1 || bits !== 16) {
        throw new TalkError(
          'unsupported_wav',
          `expected mono 16-bit PCM, got format ${format}, ${channels} channel(s), ${bits} bits`,
        )
      }
      sampleRate = view.getUint32(body + 4, true)
    } else if (id === 'data') {
      if (sampleRate === undefined) {
        throw new TalkError('invalid_wav', 'the WAVE data chunk comes before its fmt chunk')
      }
      const length = Math.min(size, bytes.byteLength - body) >> 1
      const samples = new Int16Array(length)
      for (let i = 0; i < length; i++) samples[i] = view.getInt16(body + i * 2, true)
      return { samples, sampleRate }
    }
    offset = body + size + (size % 2)
  }
  throw new TalkError('invalid_wav', 'the WAVE file has no data chunk')
}
