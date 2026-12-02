import { describe, expect, it } from 'vitest'

import { TalkError } from '../../src/talk/talk-error.js'
import {
  encodeWakePhrase,
  readSentencePieceModel,
  wakeKeywords,
} from '../../src/talk/wake-keywords.js'

/** Protobuf varint. */
function varint(value: number): number[] {
  const out: number[] = []
  let rest = value
  while (rest > 0x7f) {
    out.push((rest & 0x7f) | 0x80)
    rest >>>= 7
  }
  out.push(rest)
  return out
}

/**
 * A SentencePiece `ModelProto` as the trainer writes it: field 1 repeated, each a piece (1, string),
 * a score (2, float) and a type (3, enum; 1 normal, 2 unknown, 3 control). Field 2 is the trainer
 * spec, whose `model_type` is 1 for unigram and 2 for BPE.
 */
function modelProto(
  pieces: ReadonlyArray<readonly [string, number, number?]>,
  modelType: 1 | 2,
): Uint8Array {
  // Field 2, the trainer spec: `input_format` (field 7, skipped), a negative int32 as the trainer
  // writes `pad_id: -1` (ten bytes, skipped) and `model_type` (field 3).
  const negativeOne = [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01]
  const spec = [0x3a, 0x01, 0x78, 0xa0, 0x02, ...negativeOne, 0x18, modelType]
  const bytes: number[] = [0x12, spec.length, ...spec]
  for (const [piece, score, type] of pieces) {
    const text = [...new TextEncoder().encode(piece)]
    const float = new Uint8Array(new Float32Array([score]).buffer)
    const body = [
      0x0a,
      ...varint(text.length),
      ...text,
      0x15,
      ...float,
      ...(type === undefined ? [] : [0x18, type]),
    ]
    bytes.push(0x0a, ...varint(body.length), ...body)
  }
  return Uint8Array.from(bytes)
}

// A vocabulary where the merge order matters: `▁H`+`E` outranks `E`+`Y`, so `HEY` is `▁HE Y`.
const MODEL = readSentencePieceModel(
  modelProto(
    [
      ['<blk>', 0, 3],
      ['<unk>', 0, 2],
      ['▁', -5],
      ['H', -4],
      ['E', -4],
      ['Y', -4],
      ['L', -4],
      ['O', -4],
      ['P', -4],
      ['▁H', -2],
      ['▁HE', -1],
      ['EY', -3],
      ['OO', -2.5],
      ['▁L', -6],
      ['▁LOO', -2],
    ],
    2,
  ),
)

/**
 * A unigram vocabulary taken from the real model's scores, where merging the best pair first would
 * give `▁LI G H T` but the best-scoring segmentation is `▁ L IGHT`, as SentencePiece spells it.
 */
const UNIGRAM = readSentencePieceModel(
  modelProto(
    [
      ['<unk>', 0, 2],
      ['▁', -4.62],
      ['L', -5.05],
      ['I', -5.3],
      ['G', -6.2],
      ['H', -6.1],
      ['T', -5.2],
      ['U', -5.9],
      ['P', -5.4],
      ['LI', -6.09],
      ['IG', -6.69],
      ['IGHT', -6.59],
      ['▁LI', -6.61],
      ['▁UP', -7.1],
    ],
    1,
  ),
)

describe('encodeWakePhrase with a unigram model', () => {
  it('takes the segmentation whose scores sum highest', () => {
    expect(UNIGRAM.algorithm).toBe('unigram')
    expect(encodeWakePhrase(UNIGRAM, 'light up')).toEqual(['▁', 'L', 'IGHT', '▁UP'])
  })
})

describe('encodeWakePhrase with a BPE model', () => {
  it('merges the highest-scoring adjacent pair first, as SentencePiece BPE does', () => {
    expect(MODEL.algorithm).toBe('bpe')
    expect(encodeWakePhrase(MODEL, 'hey')).toEqual(['▁HE', 'Y'])
  })

  it('upper-cases, drops punctuation and puts a word-start mark before each word', () => {
    expect(encodeWakePhrase(MODEL, 'Hey, loop!')).toEqual(['▁HE', 'Y', '▁LOO', 'P'])
  })

  it('refuses a phrase with a character the model cannot spell, naming it', () => {
    expect(() => encodeWakePhrase(MODEL, 'hey zed')).toThrow(TalkError)
    expect(() => encodeWakePhrase(MODEL, 'hey zed')).toThrow(/"Z"/)
  })

  it('refuses a phrase with no letters or digits', () => {
    expect(() => encodeWakePhrase(MODEL, ' ?! ')).toThrow(/no word/)
  })
})

describe('wakeKeywords', () => {
  it('writes one keyword line per wake word, labelled by its index', () => {
    expect(wakeKeywords(MODEL, ['hey', 'hey loop'])).toEqual({
      text: '▁HE Y @wake0\n▁HE Y ▁LOO P @wake1',
      labels: ['hey', 'hey loop'],
    })
  })

  it('adds the boost and threshold when given', () => {
    expect(wakeKeywords(MODEL, ['hey'], { boost: 1.5, threshold: 0.2 }).text).toBe(
      '▁HE Y :1.5 #0.2 @wake0',
    )
  })

  it('refuses an empty list', () => {
    expect(() => wakeKeywords(MODEL, [])).toThrow(/at least one wake word/)
  })
})

describe('readSentencePieceModel', () => {
  it('refuses bytes that hold no pieces', () => {
    expect(() => readSentencePieceModel(Uint8Array.of(0x12, 0x02, 0x18, 0x01))).toThrow(/no pieces/)
  })

  it('refuses a truncated model', () => {
    expect(() => readSentencePieceModel(Uint8Array.of(0x0a, 0x40, 0x0a))).toThrow(/truncated/)
  })
})
