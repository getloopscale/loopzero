import { TalkError } from './talk-error.js'

/** The pieces of a SentencePiece model a phrase can be spelled with, their scores, and how it segments. */
export interface SentencePieceModel {
  /**
   * `unigram`: the segmentation whose pieces' scores (log probabilities) sum highest. `bpe`: merges
   * of the best-scoring adjacent pair. sherpa-onnx's KWS models ship a `bpe.model` that is unigram.
   */
  readonly algorithm: 'unigram' | 'bpe'
  readonly scores: ReadonlyMap<string, number>
}

/** The keyword list the in-browser spotter is configured with, and the wake word of each label. */
export interface WakeKeywords {
  /** One line per wake word, `<pieces> [:boost] [#threshold] @wake<i>`, as sherpa-onnx reads it. */
  readonly text: string
  /** `labels[i]` is the wake word the spotter reports as `wake<i>`. */
  readonly labels: readonly string[]
}

export interface WakeKeywordTuning {
  /** Above 1 makes a keyword easier to trigger. The engine's default is 1. */
  readonly boost?: number
  /** 0 to 1; lower makes a keyword easier to trigger. The engine's default is 0.25. */
  readonly threshold?: number
}

const WORD_START = '▁'
/** `SentencePiece.Type`: pieces of these types never take part in spelling a phrase. */
const UNKNOWN = 2
const CONTROL = 3
const UNUSED = 5
/** `TrainerSpec.ModelType`; a model that does not say is unigram, the protobuf default. */
const MODEL_TYPE_BPE = 2

const malformed = (detail: string): TalkError =>
  new TalkError('invalid_option', `the wake-word tokenizer model is unreadable: ${detail}`)

/** A minimal protobuf reader: just enough to walk `ModelProto.pieces`. */
class ProtoReader {
  offset = 0
  constructor(readonly bytes: Uint8Array) {}
  get done(): boolean {
    return this.offset >= this.bytes.length
  }
  varint(): number {
    let value = 0
    let shift = 0
    for (;;) {
      if (this.offset >= this.bytes.length) throw malformed('truncated varint')
      const byte = this.bytes[this.offset++]
      value += (byte & 0x7f) * 2 ** shift
      if ((byte & 0x80) === 0) return value
      shift += 7
      // A negative int32 takes ten bytes, as `pad_id: -1` does in a trainer spec.
      if (shift > 63) throw malformed('varint too long')
    }
  }
  take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw malformed('truncated field')
    const out = this.bytes.subarray(this.offset, this.offset + length)
    this.offset += length
    return out
  }
  skip(wireType: number): void {
    if (wireType === 0) this.varint()
    else if (wireType === 1) this.take(8)
    else if (wireType === 2) this.take(this.varint())
    else if (wireType === 5) this.take(4)
    else throw malformed(`unsupported wire type ${wireType}`)
  }
}

function readPiece(bytes: Uint8Array): { piece: string; score: number; type: number } {
  const reader = new ProtoReader(bytes)
  let piece = ''
  let score = 0
  let type = 1
  while (!reader.done) {
    const key = reader.varint()
    const field = Math.floor(key / 8)
    const wireType = key & 7
    if (field === 1 && wireType === 2)
      piece = new TextDecoder().decode(reader.take(reader.varint()))
    else if (field === 2 && wireType === 5) {
      const raw = reader.take(4)
      score = new DataView(raw.buffer, raw.byteOffset, 4).getFloat32(0, true)
    } else if (field === 3 && wireType === 0) type = reader.varint()
    else reader.skip(wireType)
  }
  return { piece, score, type }
}

/** `TrainerSpec.model_type` (field 3). */
function readModelType(bytes: Uint8Array): number {
  const reader = new ProtoReader(bytes)
  let modelType = 1
  while (!reader.done) {
    const key = reader.varint()
    if (Math.floor(key / 8) === 3 && (key & 7) === 0) modelType = reader.varint()
    else reader.skip(key & 7)
  }
  return modelType
}

/**
 * Reads a SentencePiece model file (a serialized `ModelProto`): the spellable pieces from field 1
 * and the segmentation algorithm from the trainer spec, field 2.
 */
export function readSentencePieceModel(bytes: Uint8Array): SentencePieceModel {
  const reader = new ProtoReader(bytes)
  const scores = new Map<string, number>()
  let modelType = 1
  while (!reader.done) {
    const key = reader.varint()
    const field = Math.floor(key / 8)
    const wireType = key & 7
    if (field === 1 && wireType === 2) {
      const { piece, score, type } = readPiece(reader.take(reader.varint()))
      if (type !== UNKNOWN && type !== CONTROL && type !== UNUSED && piece !== '') {
        scores.set(piece, score)
      }
    } else if (field === 2 && wireType === 2)
      modelType = readModelType(reader.take(reader.varint()))
    else reader.skip(wireType)
  }
  if (scores.size === 0) throw malformed('the model holds no pieces')
  return { algorithm: modelType === MODEL_TYPE_BPE ? 'bpe' : 'unigram', scores }
}

/** The unigram segmentation: the split of `symbols` into pieces whose scores sum highest (Viterbi). */
function bestSegmentation(
  scores: ReadonlyMap<string, number>,
  symbols: readonly string[],
): string[] {
  const best: number[] = [0]
  const from: number[] = [0]
  for (let end = 1; end <= symbols.length; end++) {
    best[end] = -Infinity
    for (let start = 0; start < end; start++) {
      const score = scores.get(symbols.slice(start, end).join(''))
      if (score === undefined || best[start] === -Infinity) continue
      if (best[start] + score > best[end]) {
        best[end] = best[start] + score
        from[end] = start
      }
    }
  }
  const pieces: string[] = []
  for (let end = symbols.length; end > 0; end = from[end]!) {
    pieces.unshift(symbols.slice(from[end], end).join(''))
  }
  return pieces
}

/** The BPE segmentation: merge the adjacent pair whose join scores best, leftmost on a tie, until none is a piece. */
function mergedPairs(scores: ReadonlyMap<string, number>, symbols: readonly string[]): string[] {
  const merged = [...symbols]
  for (;;) {
    let best = -1
    let bestScore = -Infinity
    for (let i = 0; i + 1 < merged.length; i++) {
      const score = scores.get(merged[i] + merged[i + 1])
      if (score !== undefined && score > bestScore) {
        best = i
        bestScore = score
      }
    }
    if (best === -1) return merged
    merged.splice(best, 2, merged[best] + merged[best + 1])
  }
}

const wordsOf = (phrase: string): string[] =>
  phrase
    .toUpperCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((word) => word !== '')

/**
 * Spells a wake phrase in the model's pieces as SentencePiece does, word by word, each word
 * starting with `▁`: the highest-scoring segmentation for a unigram model, pair merges for a BPE
 * one. The phrase is upper-cased and stripped of punctuation, as `matchWakeWord` reads a
 * transcript. A character the model has no piece for is refused, because the spotter could never
 * hear it.
 */
export function encodeWakePhrase(model: SentencePieceModel, phrase: string): string[] {
  const words = wordsOf(phrase)
  if (words.length === 0) {
    throw new TalkError('invalid_option', `the wake word "${phrase}" has no word in it`)
  }
  const pieces: string[] = []
  for (const word of words) {
    // Code points are the model's symbols, and the phrase holds only letters and digits.
    // eslint-disable-next-line @typescript-eslint/no-misused-spread
    const symbols = [WORD_START, ...word]
    for (const symbol of symbols) {
      if (!model.scores.has(symbol)) {
        throw new TalkError(
          'invalid_option',
          `the wake word "${phrase}" has "${symbol}", which the wake-word model cannot spell`,
        )
      }
    }
    pieces.push(
      ...(model.algorithm === 'bpe'
        ? mergedPairs(model.scores, symbols)
        : bestSegmentation(model.scores, symbols)),
    )
  }
  return pieces
}

/** The spotter's keyword list for `wakeWords`, each labelled `wake<index>`. */
export function wakeKeywords(
  model: SentencePieceModel,
  wakeWords: readonly string[],
  tuning: WakeKeywordTuning = {},
): WakeKeywords {
  if (wakeWords.length === 0) {
    throw new TalkError('invalid_option', 'on-device wake detection needs at least one wake word')
  }
  const suffix = [
    tuning.boost === undefined ? '' : ` :${tuning.boost}`,
    tuning.threshold === undefined ? '' : ` #${tuning.threshold}`,
  ].join('')
  const lines = wakeWords.map(
    (word, index) => `${encodeWakePhrase(model, word).join(' ')}${suffix} @wake${index}`,
  )
  return { text: lines.join('\n'), labels: [...wakeWords] }
}
